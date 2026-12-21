import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { ChatEvent, ChatMessage, ChatProvider, ChatRequest } from '@main/ai/chat';
import { AiError, type AiErrorKind } from '@main/ai/errors';
import {
  streamWithFallback,
  describeFallback,
  type FallbackOptions,
  type RunEvent,
} from '@main/ai/fallback';
import { propertyAsync } from '../../support/property';

function info(id: string, overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id,
    label: id.toUpperCase(),
    kind: 'openai-compatible',
    model: `${id}-model`,
    local: false,
    tier: 'balanced',
    capabilities: ['tools'],
    price: { inputPerMillion: 1, outputPerMillion: 4 },
    endpoint: `https://${id}.example/v1`,
    ...overrides,
  };
}

const A = info('a');
const B = info('b');
const C = info('c');
const D = info('d');

const REQUEST: ChatRequest = { messages: [{ role: 'user', content: 'hello' }] };

const text = (delta: string): ChatEvent => ({ type: 'text', delta });
const done: ChatEvent = { type: 'done', reason: 'stop' };
const failure = (kind: AiErrorKind): AiError => new AiError(kind, `${kind} happened`);

type Step = ChatEvent | Error;

/** A provider that plays a script: events in order, an Error is thrown where it stands. */
function scripted(provider: ProviderInfo, script: readonly Step[]) {
  const calls = { count: 0, signals: [] as AbortSignal[], requests: [] as ChatRequest[] };
  const chat: ChatProvider = {
    info: provider,
    async *stream(request, signal) {
      calls.count += 1;
      calls.signals.push(signal);
      calls.requests.push(request);
      for (const step of script) {
        if (step instanceof Error) throw step;
        yield step;
        await Promise.resolve();
      }
    },
  };
  return { chat, calls };
}

type Fake = ReturnType<typeof scripted>;

function setup(fakes: Record<string, Fake>, extra: Partial<FallbackOptions> = {}) {
  const open = vi.fn((candidate: ProviderInfo): ChatProvider => {
    const fake = fakes[candidate.id];
    if (fake === undefined) throw new AiError('unconfigured', `${candidate.id} has no key`);
    return fake.chat;
  });
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const options: FallbackOptions = { open, logger, ...extra };
  return { open, logger, options };
}

async function drain(
  generator: AsyncGenerator<RunEvent>,
): Promise<{ events: RunEvent[]; error: AiError | null }> {
  const events: RunEvent[] = [];
  try {
    for await (const event of generator) events.push(event);
    return { events, error: null };
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    return { events, error };
  }
}

function run(
  candidates: readonly ProviderInfo[],
  options: FallbackOptions,
  signal: AbortSignal = new AbortController().signal,
) {
  return drain(streamWithFallback(candidates, REQUEST, signal, options));
}

const kinds = (events: readonly RunEvent[]): string[] => events.map((event) => event.type);

describe('a provider that answers', () => {
  it('is used alone, and its events reach the caller in order, after the name of the provider', async () => {
    const a = scripted(A, [
      text('Hel'),
      text('lo'),
      { type: 'usage', inputTokens: 12, outputTokens: 2 },
      done,
    ]);
    const { options } = setup({ a });
    const { events, error } = await run([A, B], options);
    expect(error).toBeNull();
    expect(kinds(events)).toEqual(['provider', 'text', 'text', 'usage', 'done']);
    expect(events[0]).toEqual({ type: 'provider', info: A });
    expect(a.calls.count).toBe(1);
  });

  it('gets the request and the signal it was given', async () => {
    const a = scripted(A, [text('x'), done]);
    const controller = new AbortController();
    const { options } = setup({ a });
    await run([A], options, controller.signal);
    expect(a.calls.requests[0]).toBe(REQUEST);
    expect(a.calls.signals[0]).toBe(controller.signal);
  });

  it('carries tool calls through', async () => {
    const call = { id: 'call_1', name: 'open_app', arguments: '{"name":"notepad"}' };
    const a = scripted(A, [
      { type: 'tool-call', call },
      { type: 'done', reason: 'tool-calls' },
    ]);
    const { options } = setup({ a });
    const { events } = await run([A], options);
    expect(events).toContainEqual({ type: 'tool-call', call });
  });
});

describe('a provider that fails before it says anything', () => {
  it.each(['rate-limit', 'server', 'network', 'timeout', 'auth', 'not-found'] as const)(
    'hands over to the next one on %s, and says so',
    async (kind) => {
      const a = scripted(A, [failure(kind)]);
      const b = scripted(B, [text('From B'), done]);
      const { options } = setup({ a, b });
      const { events, error } = await run([A, B], options);
      expect(error).toBeNull();
      expect(kinds(events)).toEqual([
        'provider',
        'attempt-failed',
        'fallback',
        'provider',
        'text',
        'done',
      ]);
      expect(events[1]).toEqual({ type: 'attempt-failed', info: A });
      expect(events[2]).toEqual({ type: 'fallback', from: A, to: B, reason: kind });
      expect(events[3]).toEqual({ type: 'provider', info: B });
      expect(a.calls.count).toBe(1);
      expect(b.calls.count).toBe(1);
    },
  );

  it('hands over when the provider cannot even be opened, such as a missing key', async () => {
    const b = scripted(B, [text('From B'), done]);
    const { options, open } = setup({ b });
    const { events, error } = await run([A, B], options);
    expect(error).toBeNull();
    expect(open).toHaveBeenCalledTimes(2);
    expect(kinds(events)).toEqual(['fallback', 'provider', 'text', 'done']);
    expect(events[0]).toEqual({ type: 'fallback', from: A, to: B, reason: 'unconfigured' });
  });

  it('hands over when the stream ends without having said it was done and without any output', async () => {
    const a = scripted(A, []);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ a, b });
    const { events, error } = await run([A, B], options);
    expect(error).toBeNull();
    expect(events.find((event) => event.type === 'fallback')).toMatchObject({ reason: 'network' });
  });

  it('keeps going down the list, and names each switch', async () => {
    const a = scripted(A, [failure('rate-limit')]);
    const b = scripted(B, [failure('server')]);
    const c = scripted(C, [text('From C'), done]);
    const { options } = setup({ a, b, c });
    const { events } = await run([A, B, C], options);
    expect(events.filter((event) => event.type === 'fallback')).toEqual([
      { type: 'fallback', from: A, to: B, reason: 'rate-limit' },
      { type: 'fallback', from: B, to: C, reason: 'server' },
    ]);
  });

  it('turns something that is not an AiError into a server failure, and says in the log what it was', async () => {
    const a = scripted(A, [new TypeError('x is undefined')]);
    const b = scripted(B, [text('From B'), done]);
    const { options, logger } = setup({ a, b });
    const { events, error } = await run([A, B], options);
    expect(error).toBeNull();
    expect(events.find((event) => event.type === 'fallback')).toMatchObject({ reason: 'server' });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('"a"'),
      expect.stringMatching(/^TypeError/),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('x is undefined');
  });
});

describe('a provider that is not the one the route was made for', () => {
  // The route, the local-only rule and the spending check were decided for the entry as it was listed. A provider
  // that is made later, from settings that were edited meanwhile, may be another one.
  const LOCAL_ONE = info('l', { local: true, price: null });

  it('is not used: a local one that became a cloud one is skipped, and the next one is taken', async () => {
    const nowCloud = scripted(info('l', { local: false }), [text('a private question left'), done]);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ l: nowCloud, b });
    const { events, error } = await run([LOCAL_ONE, B], options);
    expect(error).toBeNull();
    expect(nowCloud.calls.count).toBe(0);
    expect(events.find((event) => event.type === 'fallback')).toMatchObject({
      from: { id: 'l' },
      to: { id: 'b' },
      reason: 'unconfigured',
    });
    expect(events).toContainEqual({ type: 'text', delta: 'From B' });
  });

  it('ends the run when it was the last one, and still asks nothing of it', async () => {
    const nowCloud = scripted(info('l', { local: false }), [text('a private question left'), done]);
    const { options } = setup({ l: nowCloud });
    const { events, error } = await run([LOCAL_ONE], options);
    expect(error?.kind).toBe('unconfigured');
    expect(nowCloud.calls.count).toBe(0);
    expect(kinds(events)).toEqual([]);
  });

  it.each([
    ['a price that is another', { price: { inputPerMillion: 0, outputPerMillion: 0 } }],
    ['a model that is another', { model: 'another-model' }],
    ['capabilities that are fewer', { capabilities: [] }],
    ['an address that is another', { endpoint: 'https://elsewhere.example/v1' }],
    ['a path that is another on the same server', { endpoint: 'https://b.example/another' }],
    ['no address to say where its requests go', { endpoint: undefined }],
  ] as const)('is not used either with %s', async (_label, changed) => {
    const edited = scripted({ ...B, ...changed }, [text('x'), done]);
    const { options } = setup({ b: edited });
    const { error } = await run([B], options);
    expect(error?.kind).toBe('unconfigured');
    expect(edited.calls.count).toBe(0);
  });

  it('is used when only its name or its tier changed: that decides nothing', async () => {
    const renamed = scripted({ ...B, label: 'Renamed', tier: 'fast' }, [text('From B'), done]);
    const { options } = setup({ b: renamed });
    const { events, error } = await run([B], options);
    expect(error).toBeNull();
    expect(events).toContainEqual({ type: 'text', delta: 'From B' });
  });
});

describe('a failure that another provider must not paper over', () => {
  it.each(['content-filter', 'bad-request'] as const)(
    'ends the run on %s, asking no one else',
    async (kind) => {
      const a = scripted(A, [failure(kind)]);
      const b = scripted(B, [text('From B'), done]);
      const { options } = setup({ a, b });
      const { events, error } = await run([A, B], options);
      expect(error?.kind).toBe(kind);
      expect(kinds(events)).toEqual(['provider']);
      expect(b.calls.count).toBe(0);
    },
  );

  it('ends the run after the user has seen part of an answer, whatever the failure', async () => {
    const a = scripted(A, [text('Par'), failure('network')]);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ a, b });
    const { events, error } = await run([A, B], options);
    expect(error?.kind).toBe('network');
    expect(kinds(events)).toEqual(['provider', 'text']);
    expect(b.calls.count).toBe(0);
  });

  it('counts a tool call as something the user has seen too', async () => {
    const call = { id: 'c1', name: 'x', arguments: '{}' };
    const a = scripted(A, [{ type: 'tool-call', call }, failure('server')]);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ a, b });
    const { error } = await run([A, B], options);
    expect(error?.kind).toBe('server');
    expect(b.calls.count).toBe(0);
  });

  it('ends the run when the answer was cut off after some output, rather than starting another', async () => {
    const a = scripted(A, [text('Par')]);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ a, b });
    const { error } = await run([A, B], options);
    expect(error?.kind).toBe('network');
    expect(b.calls.count).toBe(0);
  });

  it('says of an answer that was cut off that a model on this PC is not running, and a cloud one was not reached', async () => {
    const local = info('local', { local: true, label: 'Ollama', price: null });
    const cloud = info('cloud', { label: 'OpenAI' });
    const cutOff = async (provider: ProviderInfo) => {
      const { options } = setup({ [provider.id]: scripted(provider, [text('Par')]) });
      return (await run([provider], options)).error;
    };
    expect((await cutOff(local))?.message).toMatch(/Ollama.*running on this PC/);
    expect((await cutOff(cloud))?.message).toMatch(/OpenAI.*internet connection/);
  });

  it('does not mind usage events that came before the failure: nothing was shown yet', async () => {
    const a = scripted(A, [{ type: 'usage', inputTokens: 5, outputTokens: 0 }, failure('server')]);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ a, b });
    const { error, events } = await run([A, B], options);
    expect(error).toBeNull();
    expect(events.some((event) => event.type === 'fallback')).toBe(true);
  });
});

describe('when every provider fails', () => {
  it('tells the user about the last provider that was tried', async () => {
    const a = scripted(A, [failure('rate-limit')]);
    const b = scripted(B, [failure('network')]);
    const { options } = setup({ a, b });
    const { error } = await run([A, B], options);
    expect(error?.kind).toBe('network');
    expect(a.calls.count).toBe(1);
    expect(b.calls.count).toBe(1);
  });

  it('stops after three providers, and says what the third one said', async () => {
    const fakes = {
      a: scripted(A, [failure('server')]),
      b: scripted(B, [failure('rate-limit')]),
      c: scripted(C, [failure('timeout')]),
      d: scripted(D, [text('From D'), done]),
    };
    const { options } = setup(fakes);
    const { error } = await run([A, B, C, D], options);
    expect(error?.kind).toBe('timeout');
    expect(fakes.d.calls.count).toBe(0);
  });

  it('can be told to try more, or fewer', async () => {
    const fakes = {
      a: scripted(A, [failure('server')]),
      b: scripted(B, [failure('server')]),
      c: scripted(C, [failure('server')]),
      d: scripted(D, [text('From D'), done]),
    };
    const more = await run([A, B, C, D], setup(fakes, { maxAttempts: 4 }).options);
    expect(more.error).toBeNull();
    const single = scripted(A, [failure('server')]);
    const fewer = setup({ a: single, b: scripted(B, [text('x'), done]) }, { maxAttempts: 1 });
    expect((await run([A, B], fewer.options)).error?.kind).toBe('server');
  });

  it('says that nothing is set up when there was nothing to try', async () => {
    const { options } = setup({});
    const { error } = await run([], options);
    expect(error?.kind).toBe('no-provider');
  });
});

describe('the spending limit', () => {
  const overLimit = (blocked: readonly string[]) => (candidate: ProviderInfo) => {
    if (blocked.includes(candidate.id)) throw new AiError('budget', 'limit reached');
  };

  it('keeps a cloud model out and lets one on this PC answer, saying why', async () => {
    const local = info('local', { local: true, price: null });
    const cloud = scripted(A, [text('From the cloud'), done]);
    const onPc = scripted(local, [text('From this PC'), done]);
    const { options, open } = setup({ a: cloud, local: onPc }, { allow: overLimit(['a']) });
    const { events, error } = await run([A, local], options);
    expect(error).toBeNull();
    expect(open).not.toHaveBeenCalledWith(A);
    expect(cloud.calls.count).toBe(0);
    expect(events[0]).toEqual({ type: 'fallback', from: A, to: local, reason: 'budget' });
    expect(events).toContainEqual({ type: 'text', delta: 'From this PC' });
  });

  it('does not count a model that was kept out as one of the attempts', async () => {
    const fakes = {
      a: scripted(A, [text('no'), done]),
      b: scripted(B, [text('no'), done]),
      c: scripted(C, [failure('server')]),
      d: scripted(D, [failure('server')]),
      e: scripted(info('e'), [text('From E'), done]),
    };
    const { options } = setup(fakes, { allow: overLimit(['a', 'b']), maxAttempts: 3 });
    const { error, events } = await run([A, B, C, D, info('e')], options);
    expect(error).toBeNull();
    expect(events).toContainEqual({ type: 'text', delta: 'From E' });
  });

  it('says the limit is reached when every model was kept out by it', async () => {
    const { options } = setup(
      { a: scripted(A, []), b: scripted(B, []) },
      { allow: overLimit(['a', 'b']) },
    );
    const { error } = await run([A, B], options);
    expect(error?.kind).toBe('budget');
  });

  it('tells the user about a model that failed rather than about the limit that kept another out', async () => {
    const local = info('local', { local: true, price: null });
    const onPc = scripted(local, [failure('network')]);
    const { options } = setup({ a: scripted(A, []), local: onPc }, { allow: overLimit(['a']) });
    const { error } = await run([A, local], options);
    expect(error?.kind).toBe('network');
  });

  it('is not hidden when the check itself fails in some other way: that ends the run', async () => {
    const { options } = setup(
      { a: scripted(A, []) },
      {
        allow: () => {
          throw new AiError('server', 'meter broke');
        },
      },
    );
    const { error } = await run([A], options);
    expect(error?.kind).toBe('server');
  });
});

describe('a model with no price, while there is a spending limit', () => {
  // The meter cannot count what it cannot price, so it keeps such a model out: another cause than the limit being reached.
  const noPrice = (blocked: readonly string[]) => (candidate: ProviderInfo) => {
    if (blocked.includes(candidate.id)) throw new AiError('unpriced', 'no price');
  };
  const local = info('local', { local: true, price: null });

  it('is kept out like a model over the limit, and the switch says that it has no price', async () => {
    const cloud = scripted(A, [text('From the cloud'), done]);
    const onPc = scripted(local, [text('From this PC'), done]);
    const { options, open } = setup({ a: cloud, local: onPc }, { allow: noPrice(['a']) });
    const { events, error } = await run([A, local], options);
    expect(error).toBeNull();
    expect(open).not.toHaveBeenCalledWith(A);
    expect(cloud.calls.count).toBe(0);
    expect(events[0]).toEqual({ type: 'fallback', from: A, to: local, reason: 'unpriced' });
    expect(events).toContainEqual({ type: 'text', delta: 'From this PC' });
  });

  it('does not count as one of the attempts', async () => {
    const fakes = {
      a: scripted(A, [text('no'), done]),
      b: scripted(B, [text('no'), done]),
      c: scripted(C, [failure('server')]),
      d: scripted(D, [failure('server')]),
      e: scripted(info('e'), [text('From E'), done]),
    };
    const { options } = setup(fakes, { allow: noPrice(['a', 'b']), maxAttempts: 3 });
    const { error, events } = await run([A, B, C, D, info('e')], options);
    expect(error).toBeNull();
    expect(events).toContainEqual({ type: 'text', delta: 'From E' });
  });

  it('is what the user hears when every model was kept out by it', async () => {
    const { options } = setup(
      { a: scripted(A, []), b: scripted(B, []) },
      { allow: noPrice(['a', 'b']) },
    );
    const { error } = await run([A, B], options);
    expect(error?.kind).toBe('unpriced');
  });

  it('is not what the user hears when a model that was asked failed: that is the news', async () => {
    const onPc = scripted(local, [failure('network')]);
    const { options } = setup({ a: scripted(A, []), local: onPc }, { allow: noPrice(['a']) });
    const { error } = await run([A, local], options);
    expect(error?.kind).toBe('network');
  });
});

describe('a setting that keeps every model off this PC out', () => {
  const stayHere = (candidate: ProviderInfo): void => {
    if (!candidate.local) throw new AiError('local-only', 'stays here');
  };
  const onPc = info('local', { local: true, price: null });

  it('skips a cloud model, never opens it, and says why when a model on this PC takes over', async () => {
    const cloud = scripted(A, [text('From the cloud'), done]);
    const here = scripted(onPc, [text('From this PC'), done]);
    const { options, open } = setup({ a: cloud, local: here }, { allow: stayHere });
    const { events, error } = await run([A, onPc], options);
    expect(error).toBeNull();
    expect(open).not.toHaveBeenCalledWith(A);
    expect(cloud.calls.count).toBe(0);
    expect(events[0]).toEqual({ type: 'fallback', from: A, to: onPc, reason: 'local-only' });
    expect(events).toContainEqual({ type: 'text', delta: 'From this PC' });
  });

  it('does not count a model that was kept out as one of the attempts', async () => {
    const fakes = {
      a: scripted(A, [text('no'), done]),
      b: scripted(B, [text('no'), done]),
      c: scripted(C, [text('no'), done]),
      local: scripted(onPc, [failure('server')]),
      other: scripted(info('other', { local: true }), [text('From this PC'), done]),
    };
    const { options } = setup(fakes, { allow: stayHere, maxAttempts: 2 });
    const { error, events } = await run([A, B, C, onPc, info('other', { local: true })], options);
    expect(error).toBeNull();
    expect(events).toContainEqual({ type: 'text', delta: 'From this PC' });
    expect(fakes.a.calls.count + fakes.b.calls.count + fakes.c.calls.count).toBe(0);
  });

  it('tells the user about the model on this PC that failed, not about the cloud model it kept out', async () => {
    const here = scripted(onPc, [failure('server')]);
    const cloud = scripted(A, [text('Never asked'), done]);
    const { options } = setup({ local: here, a: cloud }, { allow: stayHere });
    const { error } = await run([onPc, A], options);
    expect(error?.kind).toBe('server');
    expect(cloud.calls.count).toBe(0);
  });

  it('says that questions have to stay here when every model was kept out by it', async () => {
    const { options } = setup({ a: scripted(A, []), b: scripted(B, []) }, { allow: stayHere });
    const { error } = await run([A, B], options);
    expect(error?.kind).toBe('local-only');
  });
});

describe('an attempt that failed, before the next one is let in', () => {
  it('is announced before the next provider is checked, so that what it used can be counted first', async () => {
    const seen: string[] = [];
    const a = scripted(A, [failure('network')]);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup(
      { a, b },
      {
        allow: (candidate) => {
          seen.push(`allow ${candidate.id}`);
        },
      },
    );
    for await (const event of streamWithFallback(
      [A, B],
      REQUEST,
      new AbortController().signal,
      options,
    )) {
      if (event.type === 'attempt-failed') seen.push(`failed ${event.info.id}`);
    }
    expect(seen).toEqual(['allow a', 'failed a', 'allow b']);
  });

  it('is not announced for a provider that was kept out', async () => {
    const local = info('local', { local: true, price: null });
    const { options } = setup(
      { local: scripted(local, [text('From this PC'), done]) },
      {
        allow: (candidate) => {
          if (!candidate.local) throw new AiError('budget', 'limit reached');
        },
      },
    );
    const { events } = await run([A, local], options);
    expect(events.some((event) => event.type === 'attempt-failed')).toBe(false);
  });

  it('is not announced when the first provider answers', async () => {
    const { options } = setup({ a: scripted(A, [text('Hi'), done]) });
    const { events } = await run([A], options);
    expect(events.some((event) => event.type === 'attempt-failed')).toBe(false);
  });
});

describe('an attempt that failed after its request was sent', () => {
  const sent = (kind: AiErrorKind): AiError => Object.assign(failure(kind), { billable: true });

  it('is announced as one that may be billed, and an attempt that was not sent is announced as it was before', async () => {
    const a = scripted(A, [sent('network')]);
    const b = scripted(B, [failure('server')]);
    const c = scripted(C, [text('From C'), done]);
    const { options } = setup({ a, b, c });
    const { events, error } = await run([A, B, C], options);
    expect(error).toBeNull();
    expect(events.filter((event) => event.type === 'attempt-failed')).toEqual([
      { type: 'attempt-failed', info: A, billable: true },
      { type: 'attempt-failed', info: B },
    ]);
  });

  it('is one that may be billed when the stream of a provider that answered ended without saying that it was done', async () => {
    const a = scripted(A, []);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ a, b });
    const { events } = await run([A, B], options);
    expect(events).toContainEqual({ type: 'attempt-failed', info: A, billable: true });
  });

  it('ends the run with the very error that the provider threw when nobody else is asked, and it says that it may be billed', async () => {
    const failing = sent('aborted');
    const a = scripted(A, [failing]);
    const { options } = setup({ a });
    const { error } = await run([A], options);
    expect(error).toBe(failing);
    expect(error?.billable).toBe(true);
  });

  it('says that an answer that was cut off after some output may be billed, as one that was cut off before any', async () => {
    const a = scripted(A, [text('Par')]);
    const { options } = setup({ a });
    const { error } = await run([A], options);
    expect(error).toMatchObject({ kind: 'network', billable: true });
  });
});

describe('the sentence about a switch', () => {
  const from = info('a', { label: 'OpenAI' });
  const to = info('b', { label: 'Ollama llama3.2', local: true });
  const sentence = (reason: AiErrorKind): string =>
    describeFallback({ type: 'fallback', from, to, reason });

  it.each([
    ['rate-limit', 'Switched from OpenAI to Ollama llama3.2: it is rate limiting requests.'],
    ['server', 'Switched from OpenAI to Ollama llama3.2: it had a problem.'],
    ['network', 'Switched from OpenAI to Ollama llama3.2: it could not be reached.'],
    ['timeout', 'Switched from OpenAI to Ollama llama3.2: it took too long.'],
    ['auth', 'Switched from OpenAI to Ollama llama3.2: it rejected the key.'],
    ['not-found', 'Switched from OpenAI to Ollama llama3.2: it could not find the model.'],
    ['unconfigured', 'Switched from OpenAI to Ollama llama3.2: it is not set up.'],
    ['budget', 'Switched from OpenAI to Ollama llama3.2: the monthly spending limit is reached.'],
    [
      'unpriced',
      'Switched from OpenAI to Ollama llama3.2: it has no price, so it cannot be counted against the spending limit.',
    ],
    ['local-only', 'Switched from OpenAI to Ollama llama3.2: questions have to stay on this PC.'],
    [
      'memory',
      'Switched from OpenAI to Ollama llama3.2: the memories that this task used may not go to a model in the cloud.',
    ],
  ] as const)('says why for %s', (reason, expected) => {
    expect(sentence(reason)).toBe(expected);
  });

  it('has words for every kind, because the reason is a kind and it must never read "undefined"', () => {
    for (const kind of [
      'unconfigured',
      'auth',
      'not-found',
      'rate-limit',
      'content-filter',
      'bad-request',
      'server',
      'network',
      'timeout',
      'aborted',
      'budget',
      'unpriced',
      'no-provider',
      'local-only',
      'memory',
    ] as const) {
      expect(sentence(kind), kind).not.toContain('undefined');
      expect(sentence(kind), kind).toMatch(/^Switched from OpenAI to Ollama llama3\.2: .+\.$/);
    }
  });
});

describe('a cancel', () => {
  it('is never held against the provider: nobody else is asked', async () => {
    const controller = new AbortController();
    const a: ChatProvider = {
      info: A,
      async *stream(_request, signal) {
        yield await Promise.resolve(text('Par'));
        controller.abort();
        if (signal.aborted) throw new AiError('aborted', 'Cancelled.');
      },
    };
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ b });
    const withA: FallbackOptions = {
      ...options,
      open: (candidate) => (candidate.id === 'a' ? a : b.chat),
    };
    const { error } = await run([A, B], withA, controller.signal);
    expect(error?.kind).toBe('aborted');
    expect(b.calls.count).toBe(0);
  });

  it('ends the run before any provider when it was cancelled already', async () => {
    const controller = new AbortController();
    controller.abort();
    const a = scripted(A, [text('x'), done]);
    const { options, open } = setup({ a });
    const { error } = await run([A], options, controller.signal);
    expect(error?.kind).toBe('aborted');
    expect(open).not.toHaveBeenCalled();
  });

  it('is told apart from a failure when a provider reports it in its own way', async () => {
    const controller = new AbortController();
    const a: ChatProvider = {
      info: A,
      // eslint-disable-next-line require-yield
      async *stream() {
        controller.abort();
        await Promise.resolve();
        throw new DOMException('The operation was aborted', 'AbortError');
      },
    };
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ b });
    const { error } = await run(
      [A, B],
      { ...options, open: (candidate) => (candidate.id === 'a' ? a : b.chat) },
      controller.signal,
    );
    expect(error?.kind).toBe('aborted');
    expect(b.calls.count).toBe(0);
  });
});

describe('the memories of a request', () => {
  const MARK = 'zq7-remember-blue-heron';
  // Spaces at both ends, a line break and a letter outside ASCII: the block must reach a provider exactly as it was given.
  const BLOCK = `  <memory-7f3a>\n1. likes ${MARK} é\n</memory-7f3a>  `;
  const LOCAL = info('local', { local: true, price: null });
  const CLOUD = info('cloud');
  const TOOL = { name: 'look_up', description: 'Looks a word up.', parameters: { type: 'object' } };

  const system = (content: string): ChatMessage => ({ role: 'system', content });
  const user = (content: string): ChatMessage => ({ role: 'user', content });
  const assistant = (content: string): ChatMessage => ({ role: 'assistant', content });

  const asking = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
    messages: [system('You are Beekeeper.'), user('hello')],
    temperature: 0.3,
    memory: BLOCK,
    ...overrides,
  });
  /** What a provider that is not given the memories is sent: the request as it is, without the field. */
  const without = (original: ChatRequest): ChatRequest => {
    const copy = { ...original };
    delete copy.memory;
    return copy;
  };
  const onThisPc = (candidate: ProviderInfo): boolean => candidate.local;
  const memoryEvents = (events: readonly RunEvent[]): RunEvent[] =>
    events.filter((event) => event.type === 'memory');

  function runRequest(
    candidates: readonly ProviderInfo[],
    asked: ChatRequest,
    options: FallbackOptions,
  ) {
    return drain(streamWithFallback(candidates, asked, new AbortController().signal, options));
  }

  function sentTo(fake: Fake): ChatRequest {
    const sent = fake.calls.requests[0];
    if (sent === undefined) throw new Error('That provider was not asked.');
    return sent;
  }

  function deepFreeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null) {
      for (const inner of Object.values(value)) deepFreeze(inner);
      Object.freeze(value);
    }
    return value;
  }

  it('gives the block to a provider that the filter says yes to: a system message right after the first one, exactly as it was given, and no field', async () => {
    const local = scripted(LOCAL, [text('x'), done]);
    const { options } = setup({ local }, { memory: onThisPc });
    const { events, error } = await runRequest([LOCAL], asking(), options);
    expect(error).toBeNull();
    expect(sentTo(local)).toStrictEqual({
      messages: [system('You are Beekeeper.'), system(BLOCK), user('hello')],
      temperature: 0.3,
    });
    expect(events[1]).toEqual({ type: 'memory', included: true, info: LOCAL });
  });

  it('keeps every trace of it out of the request of a provider that the filter says no to, and logs nothing for a plain no', async () => {
    const cloud = scripted(CLOUD, [text('x'), done]);
    const { options, logger } = setup({ cloud }, { memory: onThisPc });
    const { events } = await runRequest([CLOUD], asking(), options);
    expect(JSON.stringify(sentTo(cloud))).not.toContain(MARK);
    expect(sentTo(cloud)).toStrictEqual(without(asking()));
    expect(events[1]).toEqual({ type: 'memory', included: false, info: CLOUD });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('asks the filter for each attempt on its own: the cloud model that takes over from a local one that failed is not given what the local one had', async () => {
    const local = scripted(LOCAL, [failure('server')]);
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const { options } = setup({ local, cloud }, { memory: onThisPc });
    const { events, error } = await runRequest([LOCAL, CLOUD], asking(), options);
    expect(error).toBeNull();
    expect(sentTo(local).messages).toContainEqual(system(BLOCK));
    expect(JSON.stringify(sentTo(cloud))).not.toContain(MARK);
    expect(sentTo(cloud)).toStrictEqual(without(asking()));
    expect(kinds(events)).toEqual([
      'provider',
      'memory',
      'attempt-failed',
      'fallback',
      'provider',
      'memory',
      'text',
      'done',
    ]);
    expect(memoryEvents(events)).toEqual([
      { type: 'memory', included: true, info: LOCAL },
      { type: 'memory', included: false, info: CLOUD },
    ]);
  });

  it('does not hold a refusal against the next provider either: a local model after a cloud one that failed is given the memories', async () => {
    const cloud = scripted(CLOUD, [failure('server')]);
    const local = scripted(LOCAL, [text('From this PC'), done]);
    const { options } = setup({ cloud, local }, { memory: onThisPc });
    const { events } = await runRequest([CLOUD, LOCAL], asking(), options);
    expect(JSON.stringify(sentTo(cloud))).not.toContain(MARK);
    expect(sentTo(local).messages).toEqual([
      system('You are Beekeeper.'),
      system(BLOCK),
      user('hello'),
    ]);
    expect(memoryEvents(events)).toEqual([
      { type: 'memory', included: false, info: CLOUD },
      { type: 'memory', included: true, info: LOCAL },
    ]);
  });

  it('gives it to every provider that the filter says yes to, each at the same place', async () => {
    const a = scripted(A, [failure('server')]);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ a, b }, { memory: () => true });
    await runRequest([A, B], asking(), options);
    const given = [system('You are Beekeeper.'), system(BLOCK), user('hello')];
    expect(sentTo(a).messages).toEqual(given);
    expect(sentTo(b).messages).toEqual(given);
    expect(sentTo(a)).not.toHaveProperty('memory');
    expect(sentTo(b)).not.toHaveProperty('memory');
  });

  it('asks the filter once for every provider that is sent the request, with that provider and before the request goes out, and not for one that is kept out or not set up', async () => {
    const order: string[] = [];
    const watched = (fake: Fake): Fake => ({
      calls: fake.calls,
      chat: {
        info: fake.chat.info,
        stream: (asked, signal) => {
          order.push(`send ${fake.chat.info.id}`);
          return fake.chat.stream(asked, signal);
        },
      },
    });
    const filter = vi.fn((candidate: ProviderInfo): boolean => {
      order.push(`filter ${candidate.id}`);
      return true;
    });
    const a = watched(scripted(A, [failure('server')]));
    const d = watched(scripted(D, [text('From D'), done]));
    // B is kept out by a rule of the user, and C has no provider behind it.
    const { options } = setup(
      { a, d },
      {
        memory: filter,
        allow: (candidate) => {
          if (candidate.id === 'b') throw new AiError('local-only', 'kept out');
        },
      },
    );
    const { error } = await runRequest([A, B, C, D], asking(), options);
    expect(error).toBeNull();
    expect(order).toEqual(['filter a', 'send a', 'filter d', 'send d']);
    expect(filter.mock.calls.map(([candidate]) => candidate)).toEqual([A, D]);
  });

  it('sends the very request it was given, and no memory event, when the request carries no memory, and does not ask the filter', async () => {
    const filter = vi.fn(() => true);
    const a = scripted(A, [text('x'), done]);
    const { options } = setup({ a }, { memory: filter });
    const { events } = await run([A], options);
    expect(sentTo(a)).toBe(REQUEST);
    expect(kinds(events)).toEqual(['provider', 'text', 'done']);
    expect(filter).not.toHaveBeenCalled();
  });

  const nothing: ReadonlyArray<readonly [string, string | undefined]> = [
    ['an empty block', ''],
    ['a field with nothing in it', undefined],
    ['something that is not text', 42 as unknown as string],
  ];

  it.each(nothing)(
    'counts %s as no memory: no extra message, no event, no question for the filter, and the field is not passed on',
    async (_name, block) => {
      const filter = vi.fn(() => true);
      const a = scripted(A, [text('x'), done]);
      const { options } = setup({ a }, { memory: filter });
      const { events } = await runRequest([A], asking({ memory: block }), options);
      expect(sentTo(a)).toStrictEqual(without(asking()));
      expect(kinds(events)).toEqual(['provider', 'text', 'done']);
      expect(filter).not.toHaveBeenCalled();
    },
  );

  it('never changes the request it was given', async () => {
    const original = deepFreeze(asking({ tools: [TOOL], toolChoice: 'auto', maxOutputTokens: 64 }));
    const before = structuredClone(original);
    const local = scripted(LOCAL, [failure('server')]);
    const cloud = scripted(CLOUD, [text('x'), done]);
    const { options } = setup({ local, cloud }, { memory: onThisPc });
    const { error } = await runRequest([LOCAL, CLOUD], original, options);
    expect(error).toBeNull();
    expect(original).toStrictEqual(before);
    // Both providers were really sent theirs, made from the one that was given.
    expect(sentTo(local).messages).toContainEqual(system(BLOCK));
    expect(sentTo(cloud)).toStrictEqual(without(before));
  });

  const where: ReadonlyArray<readonly [string, readonly ChatMessage[], readonly ChatMessage[]]> = [
    [
      'right after the system message, before the first user message',
      [system('S'), user('u')],
      [system('S'), system(BLOCK), user('u')],
    ],
    [
      'right after the first of several system messages, not after the last',
      [system('S1'), system('S2'), user('u')],
      [system('S1'), system(BLOCK), system('S2'), user('u')],
    ],
    [
      'first of all when there is no system message',
      [user('u1'), assistant('a'), user('u2')],
      [system(BLOCK), user('u1'), assistant('a'), user('u2')],
    ],
    [
      'right after the system message of a conversation that has gone on',
      [system('S'), user('u1'), assistant('a'), user('u2')],
      [system('S'), system(BLOCK), user('u1'), assistant('a'), user('u2')],
    ],
    [
      'right after the first system message even when another message comes before it',
      [user('u0'), system('S'), user('u1')],
      [user('u0'), system('S'), system(BLOCK), user('u1')],
    ],
    ['alone when there is no message', [], [system(BLOCK)]],
  ];

  it.each(where)(
    'puts the block %s, and leaves the rest of the request as it is',
    async (_name, messages, expected) => {
      const a = scripted(A, [text('x'), done]);
      const { options } = setup({ a }, { memory: () => true });
      const asked = asking({
        messages,
        tools: [TOOL],
        toolChoice: 'required',
        maxOutputTokens: 64,
      });
      await runRequest([A], asked, options);
      expect(sentTo(a)).toStrictEqual({ ...without(asked), messages: expected });
    },
  );

  const failures: ReadonlyArray<readonly [string, () => unknown]> = [
    [
      'throws',
      () => {
        throw new Error(`Failed on ${MARK}`);
      },
    ],
    ['answers nothing', () => undefined],
    ['answers with a word', () => 'yes'],
    ['answers with a number', () => 1],
    ['answers null', () => null],
    ['answers with an object', () => ({})],
  ];

  it.each(failures)(
    'counts a filter that %s as a no, goes on with the run, and logs the failure without a word of the memories',
    async (_name, answer) => {
      const a = scripted(A, [text('From A'), done]);
      const { options, logger } = setup({ a }, { memory: answer as FallbackOptions['memory'] });
      const { events, error } = await runRequest([A], asking(), options);
      expect(error).toBeNull();
      expect(kinds(events)).toEqual(['provider', 'memory', 'text', 'done']);
      expect(events[1]).toEqual({ type: 'memory', included: false, info: A });
      expect(sentTo(a)).toStrictEqual(without(asking()));
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(MARK);
    },
  );

  it('asks the next provider as if nothing had happened after a filter that failed for one', async () => {
    const filter = vi.fn((candidate: ProviderInfo): boolean => {
      if (candidate.id === 'a') throw new Error('Broken for A');
      return true;
    });
    const a = scripted(A, [failure('server')]);
    const b = scripted(B, [text('From B'), done]);
    const { options } = setup({ a, b }, { memory: filter });
    const { error } = await runRequest([A, B], asking(), options);
    expect(error).toBeNull();
    expect(JSON.stringify(sentTo(a))).not.toContain(MARK);
    expect(sentTo(b).messages).toContainEqual(system(BLOCK));
  });

  it('gives the memories to no provider when there is no filter, and says so in the event', async () => {
    const a = scripted(A, [text('x'), done]);
    const { options } = setup({ a });
    const { events } = await runRequest([A], asking(), options);
    expect(sentTo(a)).toStrictEqual(without(asking()));
    expect(events[1]).toEqual({ type: 'memory', included: false, info: A });
  });

  it('writes the memories in no error, no log line and no event: only the request of the provider that was given them holds them', async () => {
    const local = scripted(LOCAL, [failure('server')]);
    const cloud = scripted(CLOUD, [failure('network')]);
    const { options, logger } = setup(
      { local, cloud },
      {
        memory: (candidate) => {
          if (candidate.local) return true;
          throw new Error(`The filter broke on ${MARK}`);
        },
      },
    );
    const { events, error } = await runRequest([LOCAL, CLOUD], asking(), options);
    expect(error?.kind).toBe('network');
    const elsewhere = JSON.stringify([
      events,
      error?.message,
      logger.debug.mock.calls,
      logger.info.mock.calls,
      logger.warn.mock.calls,
      logger.error.mock.calls,
    ]);
    expect(elsewhere).not.toContain(MARK);
    expect(JSON.stringify(sentTo(local))).toContain(MARK);
  });

  propertyAsync(
    'gives a provider the memories if and only if the filter said yes for it, whatever the providers, the answers and the messages',
    async (random) => {
      const providers = random.list(1, 5, (index) => info(`p${index}`));
      const says = new Map(providers.map((candidate) => [candidate.id, random.chance()]));
      const messages: ChatMessage[] = [
        ...random.list(0, 4, (index) =>
          random.chance() ? system(`s${index}`) : user(`u${index}`),
        ),
        user('last'),
      ];
      const carrying = random.chance(0.85);
      const fakes: Record<string, Fake> = {};
      providers.forEach((candidate, index) => {
        const last = index === providers.length - 1;
        fakes[candidate.id] = scripted(candidate, last ? [text('x'), done] : [failure('server')]);
      });
      const filter = vi.fn((candidate: ProviderInfo): boolean => says.get(candidate.id) === true);
      const { options } = setup(fakes, { memory: filter, maxAttempts: 10 });
      const asked = asking({ messages, memory: carrying ? BLOCK : '' });
      const { events, error } = await runRequest(providers, asked, options);
      expect(error).toBeNull();
      for (const candidate of providers) {
        const fake = fakes[candidate.id];
        if (fake === undefined) throw new Error('A provider of the run has no fake.');
        const sent = sentTo(fake);
        const given = carrying && says.get(candidate.id) === true;
        expect(JSON.stringify(sent).includes(MARK), candidate.id).toBe(given);
        expect(sent.messages.filter((message) => message.content === BLOCK)).toHaveLength(
          given ? 1 : 0,
        );
        expect(sent.messages.filter((message) => message.content !== BLOCK)).toEqual(messages);
        expect(sent).not.toHaveProperty('memory');
      }
      expect(filter.mock.calls.map(([candidate]) => candidate.id)).toEqual(
        carrying ? providers.map((candidate) => candidate.id) : [],
      );
      expect(memoryEvents(events)).toEqual(
        carrying
          ? providers.map((candidate) => ({
              type: 'memory',
              included: says.get(candidate.id) === true,
              info: candidate,
            }))
          : [],
      );
    },
  );

  // p5-code-review P1 (spending): what a provider is counted for, and what is held back for it while it is asked, is the request that it is sent,
  // which is known only when the filter has answered for it. `admit` is called with that request, for every provider that is sent one, so that the
  // limit is looked at for it, and a provider that it keeps out is kept out as one that `allow` keeps out.
  describe('the request that a provider is counted for', () => {
    function admitting() {
      const calls: { info: ProviderInfo; request: ChatRequest }[] = [];
      return {
        calls,
        admit: (candidate: ProviderInfo, request: ChatRequest): void => {
          calls.push({ info: candidate, request });
        },
      };
    }
    const kept =
      (id: string, kind: AiErrorKind = 'budget') =>
      (candidate: ProviderInfo): void => {
        if (candidate.id === id) throw failure(kind);
      };

    it('is called with the request that the provider is sent, made for it: with the block for one that the filter says yes to, and without it for one that it says no to', async () => {
      const local = scripted(LOCAL, [failure('server')]);
      const cloud = scripted(CLOUD, [text('From the cloud'), done]);
      const { calls, admit } = admitting();
      const { options } = setup({ local, cloud }, { memory: onThisPc, admit });
      const { error } = await runRequest([LOCAL, CLOUD], asking(), options);
      expect(error).toBeNull();
      expect(calls.map((call) => call.info)).toEqual([LOCAL, CLOUD]);
      expect(calls[0]?.request).toBe(sentTo(local));
      expect(calls[1]?.request).toBe(sentTo(cloud));
      expect(calls[0]?.request.messages).toContainEqual(system(BLOCK));
      expect(JSON.stringify(calls[1]?.request)).not.toContain(MARK);
      expect(calls[1]?.request).toStrictEqual(without(asking()));
    });

    it('is called after the provider is let in and the filter has answered for it, and before its request goes out', async () => {
      const order: string[] = [];
      const a = scripted(A, [text('From A'), done]);
      const watched: Fake = {
        calls: a.calls,
        chat: {
          info: A,
          stream: (asked, signal) => {
            order.push('send a');
            return a.chat.stream(asked, signal);
          },
        },
      };
      const { options } = setup(
        { a: watched },
        {
          allow: () => {
            order.push('allow a');
          },
          memory: () => {
            order.push('filter a');
            return true;
          },
          admit: () => {
            order.push('admit a');
          },
        },
      );
      await runRequest([A], asking(), options);
      expect(order).toEqual(['allow a', 'filter a', 'admit a', 'send a']);
    });

    it('is called once for every provider that is sent a request, and not for one that is kept out by `allow` or not set up', async () => {
      const a = scripted(A, [failure('server')]);
      const d = scripted(D, [text('From D'), done]);
      const { calls, admit } = admitting();
      // B is kept out by a rule of the user, and C has no provider behind it.
      const { options } = setup(
        { a, d },
        {
          memory: () => true,
          admit,
          allow: (candidate) => {
            if (candidate.id === 'b') throw failure('local-only');
          },
        },
      );
      const { error } = await runRequest([A, B, C, D], asking(), options);
      expect(error).toBeNull();
      expect(calls.map((call) => call.info)).toEqual([A, D]);
    });

    it('is called for a request that carries no memories too, with the very request that it was given', async () => {
      const a = scripted(A, [text('From A'), done]);
      const { calls, admit } = admitting();
      const { options } = setup({ a }, { memory: () => true, admit });
      const plainly = { messages: [system('You are Beekeeper.'), user('hello')] };
      await runRequest([A], plainly, options);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.request).toBe(plainly);
    });

    it('is called, for a conversation that holds what the memories said, with the request that goes out, which has neither of the two fields', async () => {
      const local = scripted(LOCAL, [text('From this PC'), done]);
      const { calls, admit } = admitting();
      const { options } = setup({ local }, { memory: onThisPc, admit });
      const derived: ChatRequest = {
        messages: [system('You are Beekeeper.'), user('hello')],
        memoryDerived: BLOCK,
      };
      await runRequest([LOCAL], derived, options);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.request).toBe(sentTo(local));
      expect(calls[0]?.request).not.toHaveProperty('memoryDerived');
      expect(calls[0]?.request).not.toHaveProperty('memory');
    });

    it('keeps a provider out when it says that the limit is reached: nothing is sent to it and it is not announced, it is not one of the attempts, and the next is asked', async () => {
      const a = scripted(A, [text('From A'), done]);
      const b = scripted(B, [text('From B'), done]);
      const { options } = setup({ a, b }, { maxAttempts: 1, admit: kept('a') });
      const { events, error } = await runRequest([A, B], asking(), options);
      expect(error).toBeNull();
      expect(a.calls.count).toBe(0);
      expect(b.calls.count).toBe(1);
      expect(kinds(events)).toEqual(['fallback', 'provider', 'memory', 'text', 'done']);
      expect(events[0]).toEqual({ type: 'fallback', from: A, to: B, reason: 'budget' });
      expect(memoryEvents(events)).toEqual([{ type: 'memory', included: false, info: B }]);
    });

    it.each(['budget', 'unpriced'] as const)(
      'keeps a provider out for the kind %s as `allow` does, and says so in the switch',
      async (kind) => {
        const a = scripted(A, [text('From A'), done]);
        const b = scripted(B, [text('From B'), done]);
        const { options } = setup({ a, b }, { admit: kept('a', kind) });
        const { events } = await runRequest([A, B], asking(), options);
        expect(events[0]).toEqual({ type: 'fallback', from: A, to: B, reason: kind });
      },
    );

    it('does not announce a switch to a provider that it kept out: the switch is from the one that was left to the one that is taken', async () => {
      const a = scripted(A, [failure('server')]);
      const b = scripted(B, [text('From B'), done]);
      const c = scripted(C, [text('From C'), done]);
      const { options } = setup({ a, b, c }, { admit: kept('b') });
      const { events, error } = await runRequest([A, B, C], asking(), options);
      expect(error).toBeNull();
      expect(b.calls.count).toBe(0);
      expect(kinds(events)).toEqual([
        'provider',
        'memory',
        'attempt-failed',
        'fallback',
        'provider',
        'memory',
        'text',
        'done',
      ]);
      expect(events.filter((event) => event.type === 'fallback')).toEqual([
        { type: 'fallback', from: B, to: C, reason: 'budget' },
      ]);
    });

    it('ends with the limit as what the user hears when it kept every provider out', async () => {
      const a = scripted(A, [text('From A'), done]);
      const b = scripted(B, [text('From B'), done]);
      const { options } = setup(
        { a, b },
        {
          admit: () => {
            throw failure('budget');
          },
        },
      );
      const { events, error } = await runRequest([A, B], asking(), options);
      expect(error?.kind).toBe('budget');
      expect(events).toEqual([]);
      expect(a.calls.count + b.calls.count).toBe(0);
    });

    it('ends the run when it fails in some other way, as `allow` does: that is no provider that failed', async () => {
      const a = scripted(A, [text('From A'), done]);
      const b = scripted(B, [text('From B'), done]);
      const { options } = setup(
        { a, b },
        {
          admit: (candidate) => {
            if (candidate.id === 'a') throw new Error('the meter is broken');
          },
        },
      );
      const { events, error } = await runRequest([A, B], asking(), options);
      expect(error?.kind).toBe('server');
      expect(a.calls.count).toBe(0);
      expect(b.calls.count).toBe(0);
      expect(events).toEqual([]);
    });
  });
});

// p5-code-review P0 #1 and p5-security-review #1: a model on this PC that has read the memories may quote them in what it says or asks, and that
// stays in the conversation. The filter keeps the block from a model in the cloud, but the conversation holds what the block said.
describe('a conversation that holds what the memories said', () => {
  const MARK = 'zq7-remember-blue-heron';
  const BLOCK = `<memory-7f3a>\n1. likes ${MARK}\n</memory-7f3a>`;
  /** The block that the model that said it was given: what the conversation was made from, and what the filter is asked about for it. */
  const OLD = `<memory-1c2d>\n1. likes ${MARK}\n</memory-1c2d>`;
  const LOCAL = info('local', { local: true, price: null });
  const CLOUD = info('cloud');
  const onThisPc = (candidate: ProviderInfo): boolean => candidate.local;

  /** What a model on this PC said, having read the memories, and what the user answered. */
  const said = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
    messages: [
      { role: 'system', content: 'You are Beekeeper.' },
      { role: 'user', content: 'text my sister' },
      { role: 'assistant', content: `Is it the one who ${MARK}?` },
      { role: 'user', content: 'yes' },
    ],
    memoryDerived: OLD,
    ...overrides,
  });
  const plain = (request: ChatRequest): ChatRequest => {
    const copy = { ...request };
    delete copy.memoryDerived;
    delete copy.memory;
    return copy;
  };
  const runSaid = (
    candidates: readonly ProviderInfo[],
    request: ChatRequest,
    options: FallbackOptions,
  ) => drain(streamWithFallback(candidates, request, new AbortController().signal, options));

  it('is not sent to a provider that the filter says no to, though no block goes with it: the next provider that may have it takes it', async () => {
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const local = scripted(LOCAL, [text('From this PC'), done]);
    const { options } = setup({ cloud, local }, { memory: onThisPc });
    const { events, error } = await runSaid([CLOUD, LOCAL], said(), options);
    expect(error).toBeNull();
    expect(cloud.calls.count).toBe(0);
    expect(local.calls.count).toBe(1);
    expect(kinds(events)).toEqual(['fallback', 'provider', 'text', 'done']);
    expect(events[0]).toEqual({ type: 'fallback', from: CLOUD, to: LOCAL, reason: 'memory' });
    expect(describeFallback(events[0] as Extract<RunEvent, { type: 'fallback' }>)).toMatch(
      /^Switched from CLOUD to LOCAL: .*memories/,
    );
  });

  it('is not sent to a cloud model that takes over from a model on this PC that failed, whatever the block does', async () => {
    const local = scripted(LOCAL, [failure('server')]);
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const { options } = setup({ local, cloud }, { memory: onThisPc });
    const { events, error } = await runSaid([LOCAL, CLOUD], said({ memory: BLOCK }), options);
    expect(cloud.calls.count).toBe(0);
    expect(error?.kind).toBe('server');
    expect(kinds(events)).toEqual(['provider', 'memory', 'attempt-failed']);
  });

  it('does not count a provider that it kept out as an attempt', async () => {
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const local = scripted(LOCAL, [text('From this PC'), done]);
    const { options } = setup({ cloud, local }, { memory: onThisPc, maxAttempts: 1 });
    const { error } = await runSaid([CLOUD, LOCAL], said(), options);
    expect(error).toBeNull();
    expect(local.calls.count).toBe(1);
  });

  it('ends with an error that says the memories are why, when no provider may have it', async () => {
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const { options } = setup({ cloud }, { memory: onThisPc });
    const { events, error } = await runSaid([CLOUD], said(), options);
    expect(cloud.calls.count).toBe(0);
    expect(events).toEqual([]);
    expect(error?.kind).toBe('memory');
    expect(error?.message).toMatch(/memories/);
    expect(error?.message).toMatch(/Settings > Memory/);
    expect(error?.message).not.toMatch(/stay on this PC/);
  });

  it('is sent to a provider that the filter says yes to, as it is but for the two fields, which no provider sees', async () => {
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const { options } = setup({ cloud }, { memory: () => true });
    const request = said();
    const { error } = await runSaid([CLOUD], request, options);
    expect(error).toBeNull();
    expect(cloud.calls.requests[0]).toStrictEqual(plain(request));
    expect(cloud.calls.requests[0]).not.toHaveProperty('memoryDerived');
  });

  it('is asked of the filter with the block that it was made from, and the block of the same request with that block', async () => {
    const asked: Array<[string, string | undefined]> = [];
    const local = scripted(LOCAL, [text('From this PC'), done]);
    const { options } = setup(
      { local },
      {
        memory: (candidate, block) => {
          asked.push([candidate.id, block]);
          return true;
        },
      },
    );
    await runSaid([LOCAL], said({ memory: BLOCK }), options);
    expect(asked).toContainEqual(['local', OLD]);
    expect(asked).toContainEqual(['local', BLOCK]);
    expect(asked.filter(([, block]) => block === undefined)).toEqual([]);
  });

  // c-sec 233454 F2 (P1): the conversation is made from the memories as they were when the model read them, and the filter said nothing about whether the
  // memories are still as they were: what the user forgot, or switched off, while the model on this PC worked or the user answered it was in the conversation
  // still, and went on to the model in the cloud that the user had allowed the memories to go to.
  describe('when the memory has moved on since the block that it was made from', () => {
    /** The filter of the application: the memories may go where they may, and a block is good only while the memory is what it was made from. */
    const filter =
      (live: () => boolean): FallbackOptions['memory'] =>
      (_candidate, block) =>
        block === undefined || (block === OLD && live());

    it('is sent to no provider, one on this PC included, and the run ends with the error of the memories', async () => {
      const local = scripted(LOCAL, [text('From this PC'), done]);
      const cloud = scripted(CLOUD, [text('From the cloud'), done]);
      const { options } = setup({ local, cloud }, { memory: filter(() => false) });
      const { events, error } = await runSaid([LOCAL, CLOUD], said(), options);
      expect(local.calls.count).toBe(0);
      expect(cloud.calls.count).toBe(0);
      expect(events).toEqual([]);
      expect(error?.kind).toBe('memory');
    });

    it('is not sent to the cloud model that takes over from the model on this PC when the memory moved on while that one worked', async () => {
      const local = scripted(LOCAL, [failure('server')]);
      const cloud = scripted(CLOUD, [text('From the cloud'), done]);
      // The memory is what it was until the model on this PC has been asked: the user forgets what it said while it works.
      const { options } = setup(
        { local, cloud },
        { memory: filter(() => local.calls.count === 0) },
      );
      const { events, error } = await runSaid([LOCAL, CLOUD], said(), options);
      expect(local.calls.count).toBe(1);
      expect(cloud.calls.count).toBe(0);
      expect(events.some((event) => event.type === 'text')).toBe(false);
      expect(error?.kind).toBe('server');
    });

    it('is sent as before while the memory is what the block was made from', async () => {
      const local = scripted(LOCAL, [failure('server')]);
      const cloud = scripted(CLOUD, [text('From the cloud'), done]);
      const { options } = setup({ local, cloud }, { memory: filter(() => true) });
      const { error } = await runSaid([LOCAL, CLOUD], said(), options);
      expect(error).toBeNull();
      expect(cloud.calls.count).toBe(1);
    });

    it('is looked at again when the request for a provider is made: a memory that moves on between the moment that it was let in and that one ends the run', async () => {
      const cloud = scripted(CLOUD, [text('From the cloud'), done]);
      let asked = 0;
      const { options } = setup(
        { cloud },
        { memory: (_candidate, block) => block === undefined || (asked += 1) === 1 },
      );
      const { events, error } = await runSaid([CLOUD], said(), options);
      expect(cloud.calls.count).toBe(0);
      expect(error?.kind).toBe('memory');
      expect(events).toEqual([]);
    });
  });

  it('is kept out of a provider when the filter fails, or does not say yes: the memories stay where they are on a doubt, and the failure is logged without a word of them', async () => {
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const local = scripted(LOCAL, [text('From this PC'), done]);
    const answers: Array<unknown> = [
      () => {
        throw new Error(`Failed on ${MARK}`);
      },
      () => undefined,
      () => 'yes',
    ];
    for (const answer of answers) {
      const { options, logger } = setup(
        { cloud, local },
        {
          memory: ((candidate: ProviderInfo) =>
            candidate.local ? true : (answer as () => unknown)()) as FallbackOptions['memory'],
        },
      );
      const { error } = await runSaid([CLOUD, LOCAL], said(), options);
      expect(error).toBeNull();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(MARK);
    }
    expect(cloud.calls.count).toBe(0);
    expect(local.calls.count).toBe(answers.length);
  });

  it('is kept out of every provider when there is no filter at all: nothing is let go that nobody said may go', async () => {
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const { options } = setup({ cloud });
    const { error } = await runSaid([CLOUD], said(), options);
    expect(cloud.calls.count).toBe(0);
    expect(error?.kind).toBe('memory');
  });

  it('stops the run, and asks nobody, when the answer changed between the moment that the provider was let in and the moment that the request was made for it', async () => {
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    let asked = 0;
    const { options } = setup({ cloud }, { memory: () => (asked += 1) === 1 });
    const { events, error } = await runSaid([CLOUD], said(), options);
    expect(cloud.calls.count).toBe(0);
    expect(error?.kind).toBe('memory');
    expect(events).toEqual([]);
  });

  it('is not held against a request whose block is empty: nothing says that it holds what the memories said, and the filter is not asked', async () => {
    const filter = vi.fn(() => false);
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const { options } = setup({ cloud }, { memory: filter });
    const { error } = await runSaid([CLOUD], said({ memoryDerived: '' }), options);
    expect(error).toBeNull();
    expect(filter).not.toHaveBeenCalled();
  });

  it('is not held against a request that does not hold it: a cloud model is asked as before, and the filter is not asked', async () => {
    const filter = vi.fn(() => false);
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const { options } = setup({ cloud }, { memory: filter });
    const request = plain(said());
    const { error } = await runSaid([CLOUD], request, options);
    expect(error).toBeNull();
    expect(cloud.calls.requests[0]).toBe(request);
    expect(filter).not.toHaveBeenCalled();
  });

  it('never changes the request it was given', async () => {
    const original = said({ memory: BLOCK });
    Object.freeze(original.messages);
    Object.freeze(original);
    const before = structuredClone(original);
    const cloud = scripted(CLOUD, [text('From the cloud'), done]);
    const local = scripted(LOCAL, [text('From this PC'), done]);
    const { options } = setup({ cloud, local }, { memory: onThisPc });
    const { error } = await runSaid([CLOUD, LOCAL], original, options);
    expect(error).toBeNull();
    expect(original).toStrictEqual(before);
  });
});
