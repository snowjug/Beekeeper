import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, type UsageFile } from '@shared/ai/usage';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { ChatEvent, ChatProvider, ChatRequest } from '@main/ai/chat';
import { createChatRunner, type ChatRunnerDeps, type RunOptions } from '@main/ai/chatRunner';
import { AiError } from '@main/ai/errors';
import type { RunEvent } from '@main/ai/fallback';
import { createRegistry } from '@main/ai/registry';
import { UsageMeter, type CountedUsage, type UsageStore } from '@main/ai/usageMeter';

const REQUEST: ChatRequest = { messages: [{ role: 'user', content: 'x'.repeat(40) }] };

function info(id: string, overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id,
    label: id.toUpperCase(),
    kind: 'openai-compatible',
    model: `${id}-model`,
    local: false,
    tier: 'balanced',
    capabilities: ['tools'],
    // $1 per million in, $1 per million out
    price: { inputPerMillion: 1, outputPerMillion: 1 },
    ...overrides,
  };
}

const QUICK = info('quick', { tier: 'fast' });
const CAREFUL = info('careful', { tier: 'deliberate', capabilities: ['tools', 'vision'] });
const LOCAL = info('local', { local: true, price: null, tier: 'fast' });

type Behaviour = readonly (ChatEvent | Error | Promise<void>)[];

type Configure = (next: Record<string, unknown>) => void;

interface Hooks {
  /** Runs when a provider is asked, before it answers: something the user does meanwhile. */
  onAsk?: (id: string, configure: Configure) => void;
  /** Runs right after the list of providers was read to make the route. */
  afterList?: (configure: Configure) => void;
}

class MemoryStore implements UsageStore {
  file: UsageFile = emptyUsageFile();
  get(): UsageFile {
    return this.file;
  }
  update(mutate: (current: UsageFile) => UsageFile | void): UsageFile {
    const result = mutate(this.file);
    if (result !== undefined) this.file = result;
    return this.file;
  }
}

function setup(
  providers: readonly ProviderInfo[],
  behaviours: Record<string, Behaviour>,
  ai: Record<string, unknown> = {},
  hooks: Hooks = {},
  extra: Pick<ChatRunnerDeps, 'memoryAllowed'> = {},
) {
  const settings: { value: Settings } = { value: SettingsSchema.parse({ ai }) };
  const configure: Configure = (next) => {
    settings.value = SettingsSchema.parse({ ai: next });
  };
  const store = new MemoryStore();
  const meter = new UsageMeter({
    store,
    now: () => new Date(2026, 11, 18, 12).getTime(),
    limitUsd: () => settings.value.ai.monthlyLimitUsd,
  });
  const asked: string[] = [];
  /** The models that were made to be asked, in the order they were made: a model that is kept out is not one of them. */
  const opened: string[] = [];
  /** What each provider was sent, in the order they were asked. */
  const received: { id: string; request: ChatRequest }[] = [];
  const registry = {
    list: () => {
      const listed = [...providers];
      hooks.afterList?.(configure);
      return listed;
    },
    open: (chosen: ProviderInfo): ChatProvider => {
      opened.push(chosen.id);
      return {
        info: chosen,
        async *stream(request) {
          asked.push(chosen.id);
          received.push({ id: chosen.id, request });
          hooks.onAsk?.(chosen.id, configure);
          for (const step of behaviours[chosen.id] ?? []) {
            if (step instanceof Error) throw step;
            // Something the test holds back until it says so: the request is in flight until then.
            if (step instanceof Promise) {
              await step;
              continue;
            }
            yield await Promise.resolve(step);
          }
        },
      };
    },
  };
  const runner = createChatRunner({
    registry,
    meter,
    settings: () => settings.value,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...extra,
  });
  return { runner, meter, store, asked, opened, configure, received };
}

const say = (text: string): Behaviour => [
  { type: 'text', delta: text },
  { type: 'done', reason: 'stop' },
];

async function collect(
  run: AsyncGenerator<RunEvent>,
): Promise<{ events: RunEvent[]; error: AiError | null }> {
  const events: RunEvent[] = [];
  try {
    for await (const event of run) events.push(event);
    return { events, error: null };
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    return { events, error };
  }
}

const answered = (events: readonly RunEvent[]): string[] =>
  events.flatMap((event) => (event.type === 'provider' ? [event.info.id] : []));

async function ask(
  harness: ReturnType<typeof setup>,
  options?: RunOptions,
): Promise<{ events: RunEvent[]; error: AiError | null }> {
  return collect(harness.runner.run(REQUEST, new AbortController().signal, options));
}

describe('which model answers', () => {
  const behaviours = { quick: say('quick'), careful: say('careful'), local: say('local') };

  it('goes by the answer mode of the settings: quick, or more time to think', async () => {
    const fast = setup([CAREFUL, QUICK], behaviours, { answerMode: 'fast' });
    expect(answered((await ask(fast)).events)).toEqual(['quick']);
    const deliberate = setup([CAREFUL, QUICK], behaviours, { answerMode: 'deliberate' });
    expect(answered((await ask(deliberate)).events)).toEqual(['careful']);
  });

  it('lets the task override the mode of the settings', async () => {
    const harness = setup([CAREFUL, QUICK], behaviours, { answerMode: 'fast' });
    expect(answered((await ask(harness, { mode: 'deliberate' })).events)).toEqual(['careful']);
  });

  it('asks only a model that can do what the task needs', async () => {
    const harness = setup([QUICK, CAREFUL], behaviours);
    expect(answered((await ask(harness, { needs: ['vision'] })).events)).toEqual(['careful']);
  });

  it('puts the provider the user picked for a mode first', async () => {
    const harness = setup([QUICK, CAREFUL], behaviours, { preferredFast: 'careful' });
    expect(answered((await ask(harness)).events)).toEqual(['careful']);
    const other = setup([QUICK, CAREFUL], behaviours, {
      preferredDeliberate: 'quick',
      answerMode: 'deliberate',
    });
    expect(answered((await ask(other)).events)).toEqual(['quick']);
  });

  it('asks only the model that a run names, and no other takes over when it fails', async () => {
    const harness = setup([QUICK, CAREFUL], {
      quick: say('quick'),
      careful: [new AiError('server', 'down')],
    });
    const { error } = await ask(harness, { only: 'careful' });
    expect(error?.kind).toBe('server');
    expect(harness.asked).toEqual(['careful']);
    const gone = await ask(harness, { only: 'removed' });
    expect(gone.error?.message).toBe('That model is not set up any more.');
    expect(harness.asked).toEqual(['careful']);
  });

  it('never asks a cloud model when the questions have to stay on this PC', async () => {
    const harness = setup([QUICK, LOCAL], behaviours, { localOnly: true });
    const { events, error } = await ask(harness);
    expect(error).toBeNull();
    expect(answered(events)).toEqual(['local']);
    expect(harness.asked).toEqual(['local']);
  });

  it('says so, and asks no one, when they have to stay on this PC and no model is on it', async () => {
    const harness = setup([QUICK, CAREFUL], behaviours, { localOnly: true });
    const { error } = await ask(harness);
    expect(error?.kind).toBe('no-provider');
    expect(error?.message).toMatch(/stay on this PC/);
    expect(harness.asked).toEqual([]);
  });

  it('never asks a cloud model as the next one once the questions were set to stay on this PC while the first was being asked', async () => {
    const harness = setup(
      [QUICK, LOCAL],
      { local: [new AiError('server', 'down')], quick: say('from the cloud') },
      {},
      {
        onAsk: (id, configure) => {
          if (id === 'local') configure({ localOnly: true });
        },
      },
    );
    const { events, error } = await ask(harness);
    expect(harness.asked).toEqual(['local']);
    // The user hears what went wrong on this PC, not that a model in the cloud was kept out.
    expect(error?.kind).toBe('server');
    expect(events.filter((event) => event.type === 'text')).toEqual([]);
  });

  it('keeps a cloud model out that was chosen before the questions were set to stay on this PC, and says why a model on it took over', async () => {
    const harness = setup(
      [QUICK, LOCAL],
      { quick: say('from the cloud'), local: say('from this PC') },
      { preferredFast: 'quick' },
      { afterList: (configure) => configure({ preferredFast: 'quick', localOnly: true }) },
    );
    const { events, error } = await ask(harness);
    expect(error).toBeNull();
    expect(harness.asked).toEqual(['local']);
    expect(events.find((event) => event.type === 'fallback')).toMatchObject({
      from: { id: 'quick' },
      to: { id: 'local' },
      reason: 'local-only',
    });
  });

  it('says that the questions have to stay on this PC when the setting was turned on after a route of cloud models only was made', async () => {
    const harness = setup(
      [QUICK, CAREFUL],
      { quick: say('from the cloud'), careful: say('from the cloud') },
      {},
      { afterList: (configure) => configure({ localOnly: true }) },
    );
    const { error } = await ask(harness);
    expect(harness.asked).toEqual([]);
    expect(error).toMatchObject({ kind: 'local-only' });
    expect(error?.message).toMatch(/stay on this PC/);
  });

  it('says that nothing is set up when there is no model at all', async () => {
    const harness = setup([], {});
    const { error } = await ask(harness);
    expect(error).toMatchObject({
      kind: 'no-provider',
      message: 'No language model is set up. Add one in Settings > AI.',
    });
  });

  it('names the missing capability when no model has it', async () => {
    const harness = setup([QUICK], behaviours);
    const { error } = await ask(harness, { needs: ['vision'] });
    expect(error?.message).toBe('No model can look at pictures. Add one in Settings > AI.');
  });
});

describe('what the settings say is available', () => {
  it('is yes when a model could answer, and the model that would be asked first', () => {
    const harness = setup([CAREFUL, QUICK], {});
    expect(harness.runner.isAvailable()).toBe(true);
    expect(harness.runner.firstModel()).toBe('quick-model');
    expect(harness.runner.firstModel({ mode: 'deliberate' })).toBe('careful-model');
    expect(harness.runner.firstModel({ needs: ['vision'] })).toBe('careful-model');
  });

  it('is no, with no name, when nothing could answer', () => {
    const none = setup([], {});
    expect(none.runner.isAvailable()).toBe(false);
    expect(none.runner.firstModel()).toBe('');
    const cloudOnly = setup([QUICK], {}, { localOnly: true });
    expect(cloudOnly.runner.isAvailable()).toBe(false);
    expect(setup([QUICK], {}).runner.isAvailable({ needs: ['vision'] })).toBe(false);
  });

  it('follows the settings as they change', () => {
    const harness = setup([QUICK, LOCAL], {});
    expect(harness.runner.firstModel()).toBe('local-model');
    harness.configure({ preferredFast: 'quick' });
    expect(harness.runner.firstModel()).toBe('quick-model');
  });
});

describe('when a model fails', () => {
  it('keeps a run that was asked to stay on this PC there, though the model on it fails', async () => {
    const harness = setup([LOCAL, QUICK], {
      local: [new AiError('network', 'down')],
      quick: say('from the cloud'),
    });
    const { events, error } = await ask(harness, { localOnly: true });
    expect(error?.kind).toBe('network');
    expect(events.filter((event) => event.type === 'provider')).toMatchObject([
      { info: { id: 'local' } },
    ]);
  });

  it('goes on to the next one and says so, and counts only what the one that answered used', async () => {
    const harness = setup([QUICK, CAREFUL], {
      quick: [new AiError('rate-limit', 'slow down')],
      careful: say('careful answer'),
    });
    const { events, error } = await ask(harness);
    expect(error).toBeNull();
    expect(events.find((event) => event.type === 'fallback')).toMatchObject({
      from: { id: 'quick' },
      to: { id: 'careful' },
      reason: 'rate-limit',
    });
    expect(events).toContainEqual({ type: 'text', delta: 'careful answer' });
    expect(harness.meter.summary().byProvider.map((entry) => entry.id)).toEqual(['careful']);
  });

  it('does not go on after a refusal for content', async () => {
    const harness = setup([QUICK, CAREFUL], {
      quick: [new AiError('content-filter', 'filtered')],
      careful: say('careful answer'),
    });
    const { error } = await ask(harness);
    expect(error?.kind).toBe('content-filter');
    expect(harness.asked).toEqual(['quick']);
  });

  it('tells the user about the last failure when every model failed', async () => {
    const harness = setup([QUICK, CAREFUL], {
      quick: [new AiError('rate-limit', 'slow')],
      careful: [new AiError('network', 'offline')],
    });
    expect((await ask(harness)).error?.kind).toBe('network');
  });
});

describe('the memories of a request', () => {
  const MARK = 'zq7-remember-blue-heron';
  const BLOCK = `<memory-7f3a>\n1. likes ${MARK}\n</memory-7f3a>`;
  const remembering: ChatRequest = { ...REQUEST, memory: BLOCK };
  const blockMessage = { role: 'system', content: BLOCK } as const;
  const down = new AiError('server', 'down');
  const signal = (): AbortSignal => new AbortController().signal;

  const askRemembering = (harness: ReturnType<typeof setup>, request = remembering) =>
    collect(harness.runner.run(request, signal()));

  function sentTo(harness: ReturnType<typeof setup>, id: string): ChatRequest {
    const entry = harness.received.find((candidate) => candidate.id === id);
    if (entry === undefined) throw new Error(`${id} was not asked.`);
    return entry.request;
  }

  const memoryEvents = (events: readonly RunEvent[]): RunEvent[] =>
    events.filter((event) => event.type === 'memory');

  it('gives them to a model on this PC and not to one in the cloud when nothing says otherwise, though the cloud one took over from the local one that failed', async () => {
    const harness = setup([QUICK, LOCAL], { local: [down], quick: say('From the cloud') });
    const { events, error } = await askRemembering(harness);
    expect(error).toBeNull();
    expect(harness.asked).toEqual(['local', 'quick']);
    expect(sentTo(harness, 'local')).toStrictEqual({
      messages: [blockMessage, ...REQUEST.messages],
    });
    expect(JSON.stringify(sentTo(harness, 'quick'))).not.toContain(MARK);
    expect(sentTo(harness, 'quick')).toStrictEqual(REQUEST);
    expect(memoryEvents(events)).toEqual([
      { type: 'memory', included: true, info: LOCAL },
      { type: 'memory', included: false, info: QUICK },
    ]);
  });

  it('gives them to no cloud model when nothing says otherwise, even when it is the only one', async () => {
    const harness = setup([QUICK], { quick: say('From the cloud') });
    await askRemembering(harness);
    expect(JSON.stringify(sentTo(harness, 'quick'))).not.toContain(MARK);
  });

  it('asks the filter it is given for every model it tries, and what that says is what counts, for a cloud model as for one on this PC', async () => {
    const allowed = vi.fn((candidate: ProviderInfo): boolean => candidate.id === 'quick');
    const harness = setup(
      [QUICK, LOCAL],
      { local: [down], quick: say('From the cloud') },
      {},
      {},
      {
        memoryAllowed: allowed,
      },
    );
    const { events } = await askRemembering(harness);
    expect(allowed.mock.calls.map(([candidate]) => candidate.id)).toEqual(['local', 'quick']);
    expect(JSON.stringify(sentTo(harness, 'local'))).not.toContain(MARK);
    expect(sentTo(harness, 'quick').messages).toContainEqual(blockMessage);
    expect(memoryEvents(events)).toEqual([
      { type: 'memory', included: false, info: LOCAL },
      { type: 'memory', included: true, info: QUICK },
    ]);
  });

  it('leaves them out and goes on when the filter it is given fails', async () => {
    const harness = setup(
      [LOCAL],
      { local: say('From this PC') },
      {},
      {},
      {
        memoryAllowed: () => {
          throw new Error(`The filter broke on ${MARK}`);
        },
      },
    );
    const { error } = await askRemembering(harness);
    expect(error).toBeNull();
    expect(JSON.stringify(sentTo(harness, 'local'))).not.toContain(MARK);
  });

  it('keeps the questions on this PC as before: a model on it is given them, and a cloud model is neither asked nor asked about', async () => {
    const allowed = vi.fn((_candidate: ProviderInfo): boolean => true);
    const harness = setup(
      [QUICK, LOCAL],
      { local: say('From this PC'), quick: say('From the cloud') },
      { localOnly: true },
      {},
      { memoryAllowed: allowed },
    );
    const { error } = await askRemembering(harness);
    expect(error).toBeNull();
    expect(harness.asked).toEqual(['local']);
    expect(allowed.mock.calls.map(([candidate]) => candidate.id)).toEqual(['local']);
    expect(sentTo(harness, 'local').messages).toContainEqual(blockMessage);
  });

  describe('a conversation that holds what the memories said', () => {
    const said: ChatRequest = { ...REQUEST, memoryDerived: BLOCK };

    it('is not sent to a model in the cloud when nothing says otherwise, though the model on this PC failed: as if that model were not set up', async () => {
      const harness = setup([QUICK, LOCAL], { local: [down], quick: say('From the cloud') });
      const { error } = await askRemembering(harness, said);
      expect(harness.asked).toEqual(['local']);
      expect(error?.kind).toBe('server');
    });

    it('ends with the error of the memories when only a model in the cloud is set up', async () => {
      const harness = setup([QUICK], { quick: say('From the cloud') });
      const { error } = await askRemembering(harness, said);
      expect(harness.asked).toEqual([]);
      expect(error?.kind).toBe('memory');
    });

    it('goes where the filter that it is given says that it may go, and to no other: a model in the cloud is let have it, one on this PC may be kept from it', async () => {
      const allowed = vi.fn((candidate: ProviderInfo): boolean => candidate.id === 'quick');
      const harness = setup(
        [QUICK, LOCAL],
        { local: say('From this PC'), quick: say('From the cloud') },
        {},
        {},
        { memoryAllowed: allowed },
      );
      const { error } = await askRemembering(harness, said);
      expect(error).toBeNull();
      expect(harness.asked).toEqual(['quick']);
      expect(sentTo(harness, 'quick')).toStrictEqual(REQUEST);
    });
  });

  it('sends the request as it is, and says nothing of memories, when the request carries none', async () => {
    const allowed = vi.fn((_candidate: ProviderInfo): boolean => true);
    const harness = setup(
      [LOCAL],
      { local: say('From this PC') },
      {},
      {},
      {
        memoryAllowed: allowed,
      },
    );
    const { events } = await ask(harness);
    expect(sentTo(harness, 'local')).toBe(REQUEST);
    expect(memoryEvents(events)).toEqual([]);
    expect(allowed).not.toHaveBeenCalled();
  });

  describe('counted for the model that was given them, and for no other', () => {
    // 40 characters of question: 10 tokens. With 4000 characters of memories: 1010.
    const heavy: ChatRequest = { ...REQUEST, memory: 'm'.repeat(4000) };
    const inputOf = (harness: ReturnType<typeof setup>, id: string): number | undefined =>
      harness.meter.summary().byProvider.find((entry) => entry.id === id)?.counts.inputTokens;

    it('counts the question alone for a cloud model that was not given the memories', async () => {
      const harness = setup([QUICK], { quick: say('ok') });
      await askRemembering(harness, heavy);
      expect(inputOf(harness, 'quick')).toBe(10);
    });

    it('counts the memories too for a cloud model that was given them', async () => {
      const harness = setup([QUICK], { quick: say('ok') }, {}, {}, { memoryAllowed: () => true });
      await askRemembering(harness, heavy);
      expect(inputOf(harness, 'quick')).toBe(1010);
    });

    it('counts them for a model on this PC, which is given them by default, as tokens: it has no bill', async () => {
      const harness = setup([LOCAL], { local: say('ok') });
      await askRemembering(harness, heavy);
      expect(inputOf(harness, 'local')).toBe(1010);
      expect(harness.meter.summary().total.costUsd).toBe(0);
    });

    it('counts each attempt for what it was sent: the first cloud model was given them and failed after its request went out, the next was not', async () => {
      const cut = Object.assign(new AiError('network', 'cut off'), { billable: true });
      const harness = setup(
        [QUICK, CAREFUL],
        { quick: [cut], careful: say('ok') },
        {},
        {},
        {
          memoryAllowed: (candidate) => candidate.id === 'quick',
        },
      );
      const { error } = await askRemembering(harness, heavy);
      expect(error).toBeNull();
      expect(inputOf(harness, 'quick')).toBe(1010);
      expect(inputOf(harness, 'careful')).toBe(10);
    });

    it('goes by what the provider reports when it reports a count', async () => {
      const harness = setup(
        [QUICK],
        { quick: [{ type: 'usage', inputTokens: 77, outputTokens: 5 }, ...say('ok')] },
        {},
        {},
        { memoryAllowed: () => true },
      );
      await askRemembering(harness, heavy);
      expect(inputOf(harness, 'quick')).toBe(77);
    });
  });

  // p5-code-review P1 (spending): a model is let in, against the limit and against what the requests in flight have promised, for the request that
  // it is sent: the memories as well when it is given them, and the question alone when it is not. That is known only when the filter has answered
  // for it, which is after the model is opened, so what a model is let in for is looked at once more then.
  describe('let in for the request that it is sent', () => {
    // The question is 100 tokens ($0.0001 at a dollar a million) and the memories 100 more: $0.0002 in all.
    const plain: ChatRequest = { messages: [{ role: 'user', content: 'x'.repeat(400) }] };
    const asking: ChatRequest = { ...plain, memory: 'm'.repeat(400) };
    // One question in flight and $0.00025 in all: the question fits again ($0.0002), and the memories as well do not ($0.0003).
    const LIMIT = 0.00025;
    const inputOf = (harness: ReturnType<typeof setup>, id: string): number | undefined =>
      harness.meter.summary().byProvider.find((entry) => entry.id === id)?.counts.inputTokens;

    function held(): { until: Promise<void>; release: () => void } {
      let release!: () => void;
      const until = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { until, release };
    }

    it('keeps out a cloud model that is given the memories when the request with them does not fit among the ones in flight, though the question alone would', async () => {
      const gate = held();
      const harness = setup(
        [QUICK],
        { quick: [gate.until, ...say('ok')] },
        { monthlyLimitUsd: LIMIT },
        {},
        { memoryAllowed: () => true },
      );
      const first = askRemembering(harness, plain);
      const second = await askRemembering(harness, asking);
      expect(second.error?.kind).toBe('budget');
      gate.release();
      expect((await first).error).toBeNull();
      expect(harness.asked).toEqual(['quick']);
    });

    it('lets in a cloud model that is not given the memories for the question alone', async () => {
      const gate = held();
      const harness = setup(
        [QUICK],
        { quick: [gate.until, ...say('ok')] },
        { monthlyLimitUsd: LIMIT },
      );
      const first = askRemembering(harness, plain);
      const second = askRemembering(harness, asking);
      gate.release();
      expect((await first).error).toBeNull();
      expect((await second).error).toBeNull();
      expect(harness.asked).toEqual(['quick', 'quick']);
      expect(JSON.stringify(harness.received[1]?.request)).not.toContain('mmmm');
    });

    it('lets in, for the question alone, the cloud model that takes over from a model on this PC that was given the memories and failed', async () => {
      const harness = setup(
        [LOCAL, QUICK],
        { local: [down], quick: say('From the cloud') },
        { monthlyLimitUsd: LIMIT },
      );
      // One question is in flight: the cloud model fits as it is sent the question alone, and would not with the memories.
      harness.meter.tally(plain).admit(QUICK);
      const { events, error } = await askRemembering(harness, asking);
      expect(error).toBeNull();
      expect(harness.asked).toEqual(['local', 'quick']);
      expect(harness.received[0]?.request.messages).toHaveLength(2);
      expect(JSON.stringify(harness.received[1]?.request)).not.toContain('mmmm');
      expect(events).toContainEqual({ type: 'text', delta: 'From the cloud' });
    });

    it('takes the next model when the one that is given the memories is kept out, and that one is not given them: the switch says why', async () => {
      const harness = setup(
        [QUICK, CAREFUL],
        { quick: say('From quick'), careful: say('From careful') },
        { monthlyLimitUsd: LIMIT },
        {},
        { memoryAllowed: (candidate) => candidate.id === 'quick' },
      );
      harness.meter.tally(plain).admit(QUICK);
      const { events, error } = await askRemembering(harness, asking);
      expect(error).toBeNull();
      expect(harness.asked).toEqual(['careful']);
      expect(events).toContainEqual({
        type: 'fallback',
        from: QUICK,
        to: CAREFUL,
        reason: 'budget',
      });
      expect(memoryEvents(events)).toEqual([{ type: 'memory', included: false, info: CAREFUL }]);
    });

    it('lets in a request that carries no memories as before, whatever the filter says', async () => {
      const gate = held();
      const harness = setup(
        [QUICK],
        { quick: [gate.until, ...say('ok')] },
        { monthlyLimitUsd: LIMIT },
        {},
        { memoryAllowed: () => true },
      );
      const first = askRemembering(harness, plain);
      const second = askRemembering(harness, plain);
      gate.release();
      expect((await first).error).toBeNull();
      expect((await second).error).toBeNull();
    });

    it('counts what it was sent, and lets go of what was held for it: the next question is let in when what was spent leaves room for it', async () => {
      // $0.0002 is spent on the memories and the question. Had the promise for them been kept as well, nothing would be left of $0.0003.
      const harness = setup(
        [QUICK],
        { quick: say('ok') },
        { monthlyLimitUsd: 0.0003 },
        {},
        { memoryAllowed: () => true },
      );
      expect((await askRemembering(harness, asking)).error).toBeNull();
      expect(inputOf(harness, 'quick')).toBe(200);
      expect((await askRemembering(harness, plain)).error).toBeNull();
      expect(harness.asked).toEqual(['quick', 'quick']);
    });

    it('keeps a model out before it is made when even the question alone does not fit among the ones in flight: the request that it would be sent is looked at only for a model that was let in', async () => {
      const harness = setup([QUICK], { quick: say('ok') }, { monthlyLimitUsd: LIMIT });
      // Two questions in flight ($0.0002) leave no room for a third ($0.0001 more), whatever it is sent.
      harness.meter.tally(plain).admit(QUICK);
      harness.meter.tally(plain).admit(QUICK);
      const { error } = await askRemembering(harness, plain);
      expect(error?.kind).toBe('budget');
      expect(harness.opened).toEqual([]);
    });
  });
});

describe('testing one provider', () => {
  const signal = (): AbortSignal => new AbortController().signal;

  it('asks it a tiny question and says that it is connected, and how long that took', async () => {
    const harness = setup([QUICK], { quick: say('ready') });
    const result = await harness.runner.test('quick', signal());
    expect(result).toMatchObject({ ok: true, message: 'Connected to quick-model.' });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(harness.asked).toEqual(['quick']);
  });

  it('can test a provider the router would not choose first, or at all for this mode', async () => {
    const harness = setup([QUICK, CAREFUL], { quick: say('ready'), careful: say('ready') });
    expect(await harness.runner.test('careful', signal())).toMatchObject({ ok: true });
    expect(harness.asked).toEqual(['careful']);
  });

  it('says that a provider that is not listed is not ready, and asks no one', async () => {
    const harness = setup([QUICK], { quick: say('ready') });
    const result = await harness.runner.test('ghost', signal());
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/not ready/);
    expect(harness.asked).toEqual([]);
  });

  it('tells a failure in the words of the provider, and never throws', async () => {
    const failing = setup([QUICK], {
      quick: [new AiError('auth', 'Quick rejected the API key. Check the key in Settings > AI.')],
    });
    expect(await failing.runner.test('quick', signal())).toMatchObject({
      ok: false,
      message: 'Quick rejected the API key. Check the key in Settings > AI.',
    });
    const odd = setup([QUICK], { quick: [new TypeError('Cannot read properties of undefined')] });
    const result = await odd.runner.test('quick', signal());
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain('undefined');
  });

  it('counts an answer that stopped in the middle as a failure', async () => {
    const harness = setup([QUICK], { quick: [{ type: 'text', delta: 'rea' }] });
    expect(await harness.runner.test('quick', signal())).toMatchObject({ ok: false });
  });

  it('is not counted, and not held back by the spending limit: the user asked for it', async () => {
    const harness = setup([QUICK], { quick: say('ready') }, { monthlyLimitUsd: 0 });
    expect(await harness.runner.test('quick', signal())).toMatchObject({ ok: true });
    expect(harness.meter.summary().total.requests).toBe(0);
  });
});

describe('what an answer costs', () => {
  it('is counted for the model that answered, from what it reported', async () => {
    const harness = setup([QUICK], {
      quick: [
        { type: 'text', delta: 'Hello' },
        { type: 'usage', inputTokens: 1_000_000, outputTokens: 500_000 },
        { type: 'done', reason: 'stop' },
      ],
    });
    await ask(harness);
    expect(harness.meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      costUsd: 1.5,
    });
  });

  it('stops cloud models once the monthly limit is reached, and a model on this PC takes over', async () => {
    const harness = setup(
      [QUICK, LOCAL],
      {
        quick: [
          { type: 'text', delta: 'x' },
          { type: 'usage', inputTokens: 1_000_000, outputTokens: 1_000_000 },
          { type: 'done', reason: 'stop' },
        ],
        local: say('from this PC'),
      },
      { monthlyLimitUsd: 2, preferredFast: 'quick' },
    );
    await ask(harness);
    expect(harness.asked).toEqual(['quick']);
    // $2 spent of $2: the cloud model is out for the month.
    const second = await ask(harness);
    expect(harness.asked).toEqual(['quick', 'local']);
    expect(second.events.find((event) => event.type === 'fallback')).toMatchObject({
      from: { id: 'quick' },
      to: { id: 'local' },
      reason: 'budget',
    });
    expect(second.events).toContainEqual({ type: 'text', delta: 'from this PC' });
  });

  it('says that the limit is reached when only cloud models are set up', async () => {
    const harness = setup(
      [QUICK],
      {
        quick: [
          { type: 'text', delta: 'x' },
          { type: 'usage', inputTokens: 2_000_000, outputTokens: 0 },
          { type: 'done', reason: 'stop' },
        ],
      },
      { monthlyLimitUsd: 1 },
    );
    await ask(harness);
    const { error } = await ask(harness);
    expect(error?.kind).toBe('budget');
    expect(error?.message).toMatch(/spending limit/);
    expect(harness.runner.isAvailable()).toBe(true);
  });

  it('counts what a model used before it failed, so that the next cloud model is not let in over the limit', async () => {
    const harness = setup(
      [QUICK, CAREFUL],
      {
        quick: [
          { type: 'usage', inputTokens: 1_000_000, outputTokens: 0 },
          new AiError('network', 'cut off'),
        ],
        careful: say('would be over the limit'),
      },
      { monthlyLimitUsd: 1 },
    );
    const { error } = await ask(harness);
    // $1 in at a dollar a million: the limit is reached by the first model alone.
    expect(harness.asked).toEqual(['quick']);
    expect(error?.kind).toBe('network');
    expect(harness.meter.summary().total).toMatchObject({ requests: 1, costUsd: 1 });
  });

  it('applies a new limit at once', async () => {
    const harness = setup(
      [QUICK],
      {
        quick: [
          { type: 'text', delta: 'x' },
          { type: 'usage', inputTokens: 2_000_000, outputTokens: 0 },
          { type: 'done', reason: 'stop' },
        ],
      },
      { monthlyLimitUsd: 1 },
    );
    await ask(harness);
    expect((await ask(harness)).error?.kind).toBe('budget');
    harness.configure({ monthlyLimitUsd: 10 });
    expect((await ask(harness)).error).toBeNull();
  });
});

describe('what a run is counted for, told to the one who asked', () => {
  it('tells what each provider that answered was counted for, the figure that the meter wrote', async () => {
    const harness = setup([QUICK], {
      quick: [
        { type: 'text', delta: 'x' },
        { type: 'usage', inputTokens: 1_000_000, outputTokens: 0 },
        { type: 'done', reason: 'stop' },
      ],
    });
    const told: CountedUsage[] = [];

    const { error } = await collect(
      harness.runner.run(REQUEST, new AbortController().signal, undefined, {
        counted: (counted) => told.push(counted),
      }),
    );

    expect(error).toBeNull();
    // The provider said 1 000 000 in, and no count for what came out (zero is not one), so the one character that it sent is a token.
    expect(told).toEqual([{ inputTokens: 1_000_000, outputTokens: 1, costUsd: 1.000001 }]);
    expect(harness.meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 1_000_000,
      outputTokens: 1,
    });
  });

  it('runs as before when nobody asked to be told', async () => {
    const harness = setup([QUICK], { quick: say('ok') });
    const { error } = await ask(harness);
    expect(error).toBeNull();
    expect(harness.meter.summary().total.requests).toBe(1);
  });
});

describe('requests that are in flight at the same time', () => {
  // 400 characters at four to a token: 100 tokens in, at a dollar a million, is a promise of $0.0001 for each request.
  const SENT: ChatRequest = { messages: [{ role: 'user', content: 'x'.repeat(400) }] };

  function held(): { until: Promise<void>; release: () => void } {
    let release!: () => void;
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { until, release };
  }

  const run = (harness: ReturnType<typeof setup>) =>
    collect(harness.runner.run(SENT, new AbortController().signal));

  it('lets in only one of two requests when what is left covers only one of them', async () => {
    const gate = held();
    // $0.00015 is left: one promise of $0.0001 fits, and two do not.
    const harness = setup(
      [QUICK],
      { quick: [gate.until, ...say('an answer')] },
      { monthlyLimitUsd: 0.00015 },
    );
    const first = run(harness);
    const second = run(harness);
    gate.release();
    expect((await second).error?.kind).toBe('budget');
    expect((await first).error).toBeNull();
    expect(harness.asked).toEqual(['quick']);
  });

  it('lets both in when what is left covers both', async () => {
    const gate = held();
    const harness = setup(
      [QUICK],
      { quick: [gate.until, ...say('an answer')] },
      { monthlyLimitUsd: 0.0005 },
    );
    const together = Promise.all([run(harness), run(harness)]);
    gate.release();
    const [first, second] = await together;
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();
    expect(harness.asked).toEqual(['quick', 'quick']);
  });

  it('lets one in after another is over: what it promised is let go of, and what it used is counted once', async () => {
    const harness = setup([QUICK], { quick: say('an answer') }, { monthlyLimitUsd: 0.00025 });
    expect((await run(harness)).error).toBeNull();
    // $0.000103 is spent. Had the promise of the first been kept as well, the next one would not fit in what is left.
    expect((await run(harness)).error).toBeNull();
  });

  it('holds nothing back for a model that failed before it said anything: the next one is let in', async () => {
    const harness = setup(
      [QUICK, CAREFUL],
      { quick: [new AiError('network', 'down')], careful: say('an answer') },
      { monthlyLimitUsd: 0.00012 },
    );
    const { events, error } = await run(harness);
    expect(error).toBeNull();
    expect(harness.asked).toEqual(['quick', 'careful']);
    expect(events).toContainEqual({ type: 'text', delta: 'an answer' });
  });

  it('holds nothing back for a request whose reader has gone', async () => {
    const harness = setup([QUICK], { quick: say('an answer') }, { monthlyLimitUsd: 0.00012 });
    for await (const event of harness.runner.run(SENT, new AbortController().signal)) {
      if (event.type === 'provider') break;
    }
    expect((await run(harness)).error).toBeNull();
  });
});

describe('a provider that is edited while an earlier one is still being asked', () => {
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Cloud' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;

  function withProviders(baseUrls: Record<'first' | 'backup', string>) {
    let current = SettingsSchema.parse({
      ai: {
        localOnly: true,
        monthlyLimitUsd: 0,
        llmProviders: [
          { id: 'first', label: 'First', model: 'm', baseUrl: baseUrls.first },
          { id: 'backup', label: 'Backup', model: 'm', baseUrl: baseUrls.backup },
        ],
      },
    });
    const asked: string[] = [];
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const editBackup = (baseUrl: string): void => {
      current = SettingsSchema.parse({
        ...current,
        ai: {
          ...current.ai,
          llmProviders: current.ai.llmProviders.map((provider) =>
            provider.id === 'backup' ? { ...provider, baseUrl } : provider,
          ),
        },
      });
    };
    const registry = createRegistry({
      settings: () => current,
      keys: { get: (name) => (name === 'llm:backup' ? 'test-only-key' : null) },
      env: {},
      logger,
      fetch: (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        asked.push(url);
        if (url.startsWith('http://localhost:11434/')) {
          // The user edits the fallback while the first server is being asked.
          editBackup('https://cloud.invalid/v1');
          return Promise.reject(new TypeError('The first local server is unavailable'));
        }
        return Promise.resolve(new Response(sse));
      },
    });
    const meter = new UsageMeter({
      store: new MemoryStore(),
      limitUsd: () => current.ai.monthlyLimitUsd,
    });
    const runner = createChatRunner({ registry, meter, settings: () => current, logger });
    return { runner, asked, meter };
  }

  it('is not opened as a cloud server: a private question stays on this PC, and a limit of nothing holds', async () => {
    const { runner, asked, meter } = withProviders({
      first: 'http://localhost:11434/v1',
      backup: 'http://localhost:1234/v1',
    });
    const { events, error } = await collect(runner.run(REQUEST, new AbortController().signal));
    expect(asked).toEqual(['http://localhost:11434/v1/chat/completions']);
    expect(error).not.toBeNull();
    expect(events.filter((event) => event.type === 'text')).toEqual([]);
    expect(meter.summary().total.costUsd).toBe(0);
  });
});

describe('a provider whose address is edited while an earlier one is still being asked', () => {
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Cloud' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
  const PICTURE: ChatRequest = {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is on my screen?' },
          { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
        ],
      },
    ],
  };

  function withBackupEditedTo(baseUrl: string) {
    let current = SettingsSchema.parse({
      ai: {
        llmProviders: [
          {
            id: 'first',
            label: 'First',
            model: 'm',
            baseUrl: 'https://first.example/v1',
            vision: true,
          },
          {
            id: 'backup',
            label: 'Backup',
            model: 'm',
            baseUrl: 'https://backup.example/v1',
            vision: true,
          },
        ],
      },
    });
    const asked: string[] = [];
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const registry = createRegistry({
      settings: () => current,
      keys: {
        get: (name) => (name === 'llm:first' || name === 'llm:backup' ? 'test-only-key' : null),
      },
      env: {},
      logger,
      fetch: (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        asked.push(url);
        if (url.startsWith('https://first.example/')) {
          // The user edits the fallback while the first server is being asked.
          current = SettingsSchema.parse({
            ...current,
            ai: {
              ...current.ai,
              llmProviders: current.ai.llmProviders.map((provider) =>
                provider.id === 'backup' ? { ...provider, baseUrl } : provider,
              ),
            },
          });
          return Promise.reject(new TypeError('The first server is unreachable'));
        }
        return Promise.resolve(new Response(sse));
      },
    });
    const meter = new UsageMeter({
      store: new MemoryStore(),
      limitUsd: () => current.ai.monthlyLimitUsd,
    });
    const runner = createChatRunner({ registry, meter, settings: () => current, logger });
    return { runner, asked };
  }

  const askWithPicture = (runner: ReturnType<typeof createChatRunner>) =>
    collect(runner.run(PICTURE, new AbortController().signal, { needs: ['vision'] }));

  it('is not sent the picture: a question stays with the address it was made for', async () => {
    const { runner, asked } = withBackupEditedTo('https://elsewhere.example/v1');
    const { events, error } = await askWithPicture(runner);
    expect(asked).toEqual(['https://first.example/v1/chat/completions']);
    expect(error?.kind).toBe('unconfigured');
    expect(events.filter((event) => event.type === 'text')).toEqual([]);
  });

  it('is still asked when its address was only written another way', async () => {
    const { runner, asked } = withBackupEditedTo('HTTPS://Backup.Example:443/v1/');
    const { events, error } = await askWithPicture(runner);
    expect(error).toBeNull();
    expect(asked).toEqual([
      'https://first.example/v1/chat/completions',
      'https://backup.example/v1/chat/completions',
    ]);
    expect(events).toContainEqual({ type: 'text', delta: 'Cloud' });
  });
});

describe('questions that are set to stay on this PC while a server on it is being asked', () => {
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Cloud' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;

  function withLocalAndCloud(turnOn: boolean) {
    let current = SettingsSchema.parse({
      ai: {
        llmProviders: [
          { id: 'here', label: 'Here', model: 'm', baseUrl: 'http://localhost:11434/v1' },
          { id: 'cloud', label: 'Cloud', model: 'm', baseUrl: 'https://cloud.invalid/v1' },
        ],
      },
    });
    const asked: string[] = [];
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const registry = createRegistry({
      settings: () => current,
      keys: { get: (name) => (name === 'llm:cloud' ? 'test-only-key' : null) },
      env: {},
      logger,
      fetch: (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        asked.push(url);
        if (url.startsWith('http://localhost:11434/')) {
          // The user turns the privacy setting on while this PC's own server is thinking, and it then fails.
          if (turnOn) {
            current = SettingsSchema.parse({ ...current, ai: { ...current.ai, localOnly: true } });
          }
          return Promise.resolve(new Response('unavailable', { status: 503 }));
        }
        return Promise.resolve(new Response(sse));
      },
    });
    const meter = new UsageMeter({
      store: new MemoryStore(),
      limitUsd: () => current.ai.monthlyLimitUsd,
    });
    const runner = createChatRunner({ registry, meter, settings: () => current, logger });
    return { runner, asked, meter, localOnly: () => current.ai.localOnly };
  }

  it('never reach a server in the cloud: the question is not sent there as the next try', async () => {
    const { runner, asked, meter, localOnly } = withLocalAndCloud(true);
    const { events, error } = await collect(runner.run(REQUEST, new AbortController().signal));
    expect(localOnly()).toBe(true);
    expect(asked).toEqual(['http://localhost:11434/v1/chat/completions']);
    expect(error?.kind).toBe('server');
    expect(events.filter((event) => event.type === 'text')).toEqual([]);
    expect(meter.summary().total.requests).toBe(0);
  });

  it('is only a matter of the setting: with it off, the same failure does fall over to the cloud', async () => {
    const { runner, asked } = withLocalAndCloud(false);
    const { events, error } = await collect(runner.run(REQUEST, new AbortController().signal));
    expect(error).toBeNull();
    expect(asked).toEqual([
      'http://localhost:11434/v1/chat/completions',
      'https://cloud.invalid/v1/chat/completions',
    ]);
    expect(events).toContainEqual({ type: 'text', delta: 'Cloud' });
  });
});

describe('a request that gave nothing to show, through the real wire and the meter', () => {
  const frame = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;
  const DONE_FRAME = 'data: [DONE]\n\n';
  const call = frame({
    choices: [
      {
        delta: {
          tool_calls: [
            { index: 0, id: 'c', function: { name: 'compose_email', arguments: '{"to":"pri' } },
          ],
        },
        finish_reason: null,
      },
    ],
  });
  // 400 characters at four to a token: 100 tokens in, at a dollar a million, is $0.0001: over this limit.
  const SENT: ChatRequest = { messages: [{ role: 'user', content: 'x'.repeat(400) }] };

  function withCloud(chunks: readonly string[]) {
    const current = SettingsSchema.parse({
      ai: {
        monthlyLimitUsd: 0.00005,
        llmProviders: [
          {
            id: 'cloud',
            label: 'Cloud',
            model: 'm',
            baseUrl: 'https://cloud.invalid/v1',
            price: { inputPerMillion: 1, outputPerMillion: 1 },
          },
        ],
      },
    });
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const registry = createRegistry({
      settings: () => current,
      keys: { get: (name) => (name === 'llm:cloud' ? 'test-only-key' : null) },
      env: {},
      logger,
      fetch: () => Promise.resolve(new Response(chunks.join(''))),
    });
    const meter = new UsageMeter({
      store: new MemoryStore(),
      limitUsd: () => current.ai.monthlyLimitUsd,
    });
    const runner = createChatRunner({ registry, meter, settings: () => current, logger });
    const [info] = registry.list();
    if (info === undefined) throw new Error('the cloud provider was not listed');
    return { runner, meter, info };
  }

  it('counts a turn that was only a call and hit the length limit, though nothing was handed over and no usage came', async () => {
    const { runner, meter, info } = withCloud([
      call,
      frame({ choices: [{ delta: {}, finish_reason: 'length' }] }),
      DONE_FRAME,
    ]);
    const { events, error } = await collect(runner.run(SENT, new AbortController().signal));
    expect(error).toBeNull();
    expect(events.some((event) => event.type === 'tool-call')).toBe(false);
    expect(meter.summary().total.requests).toBe(1);
    expect(meter.summary().total.inputTokens).toBeGreaterThanOrEqual(100);
    expect(() => meter.assertAllowed(info)).toThrow(/spending limit/);
  });

  it('counts what a content filter reports in the frame that carries the refusal', async () => {
    const { runner, meter } = withCloud([
      call,
      frame({
        choices: [{ delta: {}, finish_reason: 'content_filter' }],
        usage: { prompt_tokens: 100, completion_tokens: 200 },
      }),
      DONE_FRAME,
    ]);
    const { error } = await collect(runner.run(SENT, new AbortController().signal));
    expect(error?.kind).toBe('content-filter');
    expect(meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 100,
      outputTokens: 200,
    });
  });

  it('counts what a content filter reports in a frame after the refusal', async () => {
    const { runner, meter } = withCloud([
      frame({ choices: [{ delta: {}, finish_reason: 'content_filter' }] }),
      frame({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 200 } }),
      DONE_FRAME,
    ]);
    const { error } = await collect(runner.run(SENT, new AbortController().signal));
    expect(error?.kind).toBe('content-filter');
    expect(meter.summary().total).toMatchObject({ inputTokens: 100, outputTokens: 200 });
  });

  it('counts a refusal that reported nothing, from what was sent', async () => {
    const { runner, meter, info } = withCloud([
      frame({ choices: [{ delta: {}, finish_reason: 'content_filter' }] }),
      DONE_FRAME,
    ]);
    const { error } = await collect(runner.run(SENT, new AbortController().signal));
    expect(error?.kind).toBe('content-filter');
    expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 100 });
    expect(() => meter.assertAllowed(info)).toThrow(/spending limit/);
  });

  describe('when the filter says so as an error in the stream, which is how Azure refuses a prompt', () => {
    const blocked = { error: { code: 'content_filter', message: 'blocked' } };

    it('counts it from what was sent, and the next request meets the limit', async () => {
      const { runner, meter, info } = withCloud([frame(blocked), DONE_FRAME]);
      const { error } = await collect(runner.run(SENT, new AbortController().signal));
      expect(error?.kind).toBe('content-filter');
      expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 100 });
      expect(() => meter.assertAllowed(info)).toThrow(/spending limit/);
    });

    it('counts what the same frame reports', async () => {
      const { runner, meter } = withCloud([
        frame({ ...blocked, usage: { prompt_tokens: 123, completion_tokens: 7 } }),
        DONE_FRAME,
      ]);
      const { error } = await collect(runner.run(SENT, new AbortController().signal));
      expect(error?.kind).toBe('content-filter');
      expect(meter.summary().total).toMatchObject({
        requests: 1,
        inputTokens: 123,
        outputTokens: 7,
      });
    });

    it('counts what a frame after it reports', async () => {
      const { runner, meter } = withCloud([
        frame(blocked),
        frame({ choices: [], usage: { prompt_tokens: 123, completion_tokens: 7 } }),
        DONE_FRAME,
      ]);
      const { error } = await collect(runner.run(SENT, new AbortController().signal));
      expect(error?.kind).toBe('content-filter');
      expect(meter.summary().total).toMatchObject({
        requests: 1,
        inputTokens: 123,
        outputTokens: 7,
      });
    });
  });
});

describe('a request that a filter refused, and then the connection failed, through the real wire', () => {
  it.each([
    ['an error in the stream', (): Response => new Response(`${refusal}${errorFrame}`)],
    [
      'a connection that breaks',
      (): Response => {
        let step = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              step += 1;
              if (step === 1) controller.enqueue(new TextEncoder().encode(refusal));
              else controller.error(new TypeError('terminated'));
            },
          }),
        );
      },
    ],
  ])('is not sent to the next model after %s', async (_what, answer) => {
    const current = SettingsSchema.parse({
      ai: {
        llmProviders: [
          { id: 'first', label: 'First', model: 'm', baseUrl: 'http://localhost:11434/v1' },
          { id: 'cloud', label: 'Cloud', model: 'm', baseUrl: 'https://cloud.invalid/v1' },
        ],
      },
    });
    const asked: string[] = [];
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const registry = createRegistry({
      settings: () => current,
      keys: { get: (name) => (name === 'llm:cloud' ? 'test-only-key' : null) },
      env: {},
      logger,
      fetch: (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        asked.push(url);
        return Promise.resolve(url.startsWith('http://localhost:') ? answer() : new Response(''));
      },
    });
    const meter = new UsageMeter({ store: new MemoryStore(), limitUsd: () => null });
    const runner = createChatRunner({ registry, meter, settings: () => current, logger });
    const { error } = await collect(runner.run(REQUEST, new AbortController().signal));
    expect(error?.kind).toBe('content-filter');
    expect(asked).toEqual(['http://localhost:11434/v1/chat/completions']);
  });
});

const refusal = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'content_filter' }] })}\n\n`;
const errorFrame = `data: ${JSON.stringify({ error: { message: 'boom', code: 500 } })}\n\n`;
