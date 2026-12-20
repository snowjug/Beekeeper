import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { ChatEvent, ChatProvider, ChatRequest } from '@main/ai/chat';
import { AiError, type AiErrorKind } from '@main/ai/errors';
import {
  streamWithFallback,
  describeFallback,
  type FallbackOptions,
  type RunEvent,
} from '@main/ai/fallback';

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
