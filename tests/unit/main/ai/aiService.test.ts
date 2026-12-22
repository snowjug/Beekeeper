import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, type UsageFile } from '@shared/ai/usage';
import { silentLogger, type Logger } from '@shared/logger';
import { SettingsSchema, type Settings } from '@shared/settings';
import { AiService } from '@main/ai/aiService';
import { buildMessages, buildVisionMessages } from '@main/ai/prompt';
import { AiError, type AzureOpenAiClient } from '@main/ai/azureOpenAi';
import { createChatRunner, type ChatRunner, type RunOptions } from '@main/ai/chatRunner';
import type { ChatMessage, ChatPart, ChatRequest } from '@main/ai/chat';
import { failureMessage, type AiErrorKind } from '@main/ai/errors';
import type { RunEvent } from '@main/ai/fallback';
import { createRegistry } from '@main/ai/registry';
import { UsageMeter, type UsageStore } from '@main/ai/usageMeter';
import { propertyAsync } from '../../support/property';
import { createFakeLogger, loggedText } from '../commands/helpers';

function settings(ai: Partial<Settings['ai']> = {}): Settings {
  return SettingsSchema.parse({ ai: { useAzureOpenAi: true, useAzureSpeech: true, ...ai } });
}

const AZURE: ProviderInfo = {
  id: 'azure',
  label: 'Azure OpenAI',
  kind: 'azure-openai',
  model: 'gpt-4o',
  local: false,
  tier: 'balanced',
  capabilities: ['tools', 'vision'],
  price: null,
};

const OLLAMA: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama llama3.2',
  kind: 'openai-compatible',
  model: 'llama3.2',
  local: true,
  tier: 'fast',
  capabilities: [],
  price: null,
};

/** Two models that can see pictures, whose labels say nothing of their model names or their addresses. */
const EYES: ProviderInfo = {
  id: 'eyes',
  label: 'Eyes',
  kind: 'openai-compatible',
  model: 'llava-13b-private',
  local: true,
  tier: 'fast',
  capabilities: ['vision'],
  price: null,
  endpoint: 'http://192.168.1.50:11434/v1',
};

const CLOUD: ProviderInfo = {
  id: 'cloud',
  label: 'Cloud Vision',
  kind: 'openai-compatible',
  model: 'vision-private-model',
  local: false,
  tier: 'balanced',
  capabilities: ['vision'],
  price: null,
  endpoint: 'https://models.private-host.example/v1',
};

/** A runner that plays a script of events, then optionally throws, and remembers how it was asked. */
function scripted(events: readonly RunEvent[], error?: Error) {
  const asked: Array<{ request: unknown; options: unknown }> = [];
  const runner: ChatRunner = {
    isAvailable: () => true,
    first: () => null,
    firstModel: () => 'gpt-4o',
    async *run(request, _signal, options) {
      asked.push({ request, options });
      await Promise.resolve();
      yield* events;
      if (error) throw error;
    },
    test: () => Promise.resolve({ ok: true, message: 'ok' }),
  };
  return { runner, asked };
}

const text = (delta: string): RunEvent => ({ type: 'text', delta });
const done: RunEvent = { type: 'done', reason: 'stop' };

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

function textOf(content: unknown): string {
  return typeof content === 'string' ? content : JSON.stringify(content);
}

/** The parts of a user message that was sent as parts (a picture and a question), not as plain text. */
function partsOf(message: ChatMessage | undefined): readonly ChatPart[] {
  return message?.role === 'user' && typeof message.content !== 'string' ? message.content : [];
}

function service(options: {
  ai?: Partial<Settings['ai']>;
  keys?: Partial<Record<'speech' | 'openai', string>>;
  env?: Record<string, string>;
  /** Answers instead of the real router, registry and meter. */
  chat?: ChatRunner;
  fetch?: typeof fetch;
  now?: () => number;
  logger?: Logger;
}) {
  const test = vi.fn(() => Promise.resolve({ ok: true, message: 'ok' }));
  const client = { test } as unknown as AzureOpenAiClient;
  const current = () => settings(options.ai);
  const keys = { get: (name: 'speech' | 'openai') => options.keys?.[name] ?? null };
  const fetchImpl = options.fetch ?? (() => Promise.reject(new Error('no network')));
  const store = new MemoryStore();
  const chat =
    options.chat ??
    createChatRunner({
      registry: createRegistry({
        settings: current,
        keys,
        env: options.env ?? {},
        fetch: fetchImpl,
        logger: silentLogger,
      }),
      meter: new UsageMeter({ store, limitUsd: () => null }),
      settings: current,
      logger: silentLogger,
    });
  return {
    test,
    store,
    ai: new AiService({
      client,
      chat,
      fetch: fetchImpl,
      settings: current,
      keys,
      env: options.env ?? {},
      logger: options.logger ?? silentLogger,
      ...(options.now ? { now: options.now } : {}),
    }),
  };
}

const FULL = {
  openAiEndpoint: 'https://example.openai.azure.com',
  openAiDeployment: 'gpt-4o',
};

describe('AiService configuration', () => {
  it('needs endpoint, deployment, key and the toggle', () => {
    expect(service({ ai: FULL, keys: { openai: 'k' } }).ai.isConfigured()).toBe(true);
    expect(service({ ai: FULL }).ai.isConfigured()).toBe(false);
    expect(
      service({ ai: { ...FULL, useAzureOpenAi: false }, keys: { openai: 'k' } }).ai.isConfigured(),
    ).toBe(false);
    expect(
      service({ ai: { openAiDeployment: 'x' }, keys: { openai: 'k' } }).ai.isConfigured(),
    ).toBe(false);
  });

  it('falls back to environment values for missing settings', () => {
    const { ai } = service({
      keys: { openai: 'k' },
      env: { openAiEndpoint: 'https://env.openai.azure.com', openAiDeployment: 'env-deploy' },
    });
    expect(ai.isConfigured()).toBe(true);
    expect(ai.openAiConfig()).toMatchObject({
      endpoint: 'https://env.openai.azure.com',
      deployment: 'env-deploy',
    });
    expect(ai.modelName()).toBe('env-deploy');
  });

  it('settings win over the environment', () => {
    const { ai } = service({
      ai: FULL,
      keys: { openai: 'k' },
      env: { openAiDeployment: 'env-deploy' },
    });
    expect(ai.modelName()).toBe('gpt-4o');
  });

  it.each([
    'https://contoso.openai.azure.com@attacker.example',
    'https://user:secret@contoso.openai.azure.com',
    'https://contoso.openai.azure.com/?next=attacker',
    'https://contoso.openai.azure.com/#attacker',
    'http://localhost:11434',
  ])(
    'does not use the endpoint %s from the environment: the key would go where the chat does not, and nothing is sent',
    async (endpoint) => {
      const { ai, test } = service({
        keys: { openai: 'k' },
        env: { openAiEndpoint: endpoint, openAiDeployment: 'd' },
      });
      expect(ai.isConfigured()).toBe(false);
      const result = await ai.test('openai');
      expect(result.ok).toBe(false);
      expect(test).not.toHaveBeenCalled();
    },
  );

  it('keeps the address as the chat path reads it: no trailing slash, https only', () => {
    const { ai } = service({
      keys: { openai: 'k' },
      env: { openAiEndpoint: 'https://env.openai.azure.com/', openAiDeployment: 'd' },
    });
    expect(ai.openAiConfig()).toMatchObject({ endpoint: 'https://env.openai.azure.com' });
  });
});

describe('prompt building', () => {
  it('adds earlier requests as context', () => {
    const turns = [
      { id: '1', at: 1, text: "what's the weather", commandId: 'weather' },
      { id: '2', at: 2, text: 'what about tomorrow', commandId: 'weather' },
    ];
    const [system, user] = buildMessages('and the day after?', turns);
    expect(textOf(system?.content)).toContain('what about tomorrow');
    expect(user).toEqual({ role: 'user', content: 'and the day after?' });
    expect(textOf(buildMessages('hi', [])[0]?.content)).not.toContain('Earlier requests');
  });

  it('sends the circled image with the question, as a picture and not as text', () => {
    const [, user] = buildVisionMessages(Buffer.from('png'), '  what is this? ');
    const parts = partsOf(user);
    expect(parts[0]).toEqual({ type: 'text', text: 'what is this?' });
    expect(parts[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: Buffer.from('png').toString('base64'),
    });
    const fallback = partsOf(buildVisionMessages(Buffer.from('x'), undefined)[1])[0];
    expect(fallback?.type === 'text' ? fallback.text : '').toMatch(/What is this/);
  });
});

describe('testing a language model', () => {
  it('asks the runner to test that provider, with a time limit, and returns what it says', async () => {
    const test = vi.fn((_id: string, _signal: AbortSignal) =>
      Promise.resolve({ ok: true, message: 'Connected to llama3.2.', latencyMs: 120 }),
    );
    const { runner } = scripted([]);
    const { ai } = service({ chat: { ...runner, test } });
    expect(await ai.testProvider('ollama')).toEqual({
      ok: true,
      message: 'Connected to llama3.2.',
      latencyMs: 120,
    });
    expect(test).toHaveBeenCalledTimes(1);
    expect(test.mock.calls[0]?.[0]).toBe('ollama');
    const signal = test.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);
  });

  it('says that the model took too long, and not that the test was cancelled, when the time for it ran out', async () => {
    // What `AbortSignal.timeout(45_000)` does when its time is up, put in the hands of the test.
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    try {
      const { ai } = service({
        ai: {
          useAzureOpenAi: false,
          llmProviders: [
            {
              id: 'ollama',
              label: 'Ollama',
              baseUrl: 'http://localhost:11434/v1',
              model: 'llama3.2',
              tier: 'fast',
              tools: true,
              vision: false,
              price: null,
              enabled: true,
            },
          ],
        },
        fetch: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      });
      const result = ai.testProvider('ollama');
      expect(timeout).toHaveBeenCalledWith(45_000);
      deadline.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      const outcome = await result;
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toMatch(/took too long to answer/);
      expect(outcome.message).toMatch(/still be loading/);
      expect(outcome.message).not.toMatch(/cancel/i);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('AiService streaming', () => {
  it('emits deltas then done', async () => {
    const { runner } = scripted([text('Hel'), text('lo'), done]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.stream({ cardId: 'c1', prompt: 'hi', turns: [] }, new AbortController().signal, (e) =>
      events.push(e),
    );
    expect(events).toEqual([
      { cardId: 'c1', delta: 'Hel' },
      { cardId: 'c1', delta: 'lo' },
      { cardId: 'c1', done: true },
    ]);
  });

  it('names the model that answers, and says when another one took over and why', async () => {
    const { runner } = scripted([
      { type: 'provider', info: AZURE },
      { type: 'fallback', from: AZURE, to: OLLAMA, reason: 'rate-limit' },
      { type: 'provider', info: OLLAMA },
      text('From this PC'),
      done,
    ]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.stream({ cardId: 'c1', prompt: 'hi', turns: [] }, new AbortController().signal, (e) =>
      events.push(e),
    );
    expect(events).toEqual([
      { cardId: 'c1', model: 'gpt-4o' },
      {
        cardId: 'c1',
        notice: 'Switched from Azure OpenAI to Ollama llama3.2: it is rate limiting requests.',
      },
      { cardId: 'c1', model: 'llama3.2' },
      { cardId: 'c1', delta: 'From this PC' },
      { cardId: 'c1', done: true },
    ]);
  });

  it('asks the runner with the conversation so far, and no special needs', async () => {
    const { runner, asked } = scripted([text('x'), done]);
    const { ai } = service({ chat: runner });
    await ai.stream(
      {
        cardId: 'c',
        prompt: 'and tomorrow?',
        turns: [{ id: '1', at: 1, text: 'weather', commandId: null }],
      },
      new AbortController().signal,
      () => undefined,
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]?.options).toEqual({});
    expect(JSON.stringify(asked[0]?.request)).toContain('and tomorrow?');
    expect(JSON.stringify(asked[0]?.request)).toContain('weather');
  });

  it('reports configuration and API failures as friendly errors', async () => {
    const unconfigured = service({});
    const events: unknown[] = [];
    await unconfigured.ai.stream(
      { cardId: 'c', prompt: 'x', turns: [] },
      new AbortController().signal,
      (e) => events.push(e),
    );
    expect(events[0]).toMatchObject({
      cardId: 'c',
      error: expect.stringContaining('Settings > AI') as string,
    });

    const { runner } = scripted([], new AiError('auth', failureMessage('auth', 'Azure OpenAI')));
    const failing = service({ chat: runner });
    const failed: unknown[] = [];
    await failing.ai.stream(
      { cardId: 'c', prompt: 'x', turns: [] },
      new AbortController().signal,
      (e) => failed.push(e),
    );
    expect(failed[0]).toMatchObject({ error: expect.stringContaining('rejected') as string });
  });

  it('says it went wrong without a word of what threw, when it is not an AiError', async () => {
    const { runner } = scripted([], new TypeError('Cannot read properties of undefined'));
    const { ai } = service({ chat: runner });
    const events: Array<{ error?: string }> = [];
    await ai.stream({ cardId: 'c', prompt: 'x', turns: [] }, new AbortController().signal, (e) =>
      events.push(e),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.error).toMatch(/problem answering/);
    expect(events[0]?.error).not.toContain('undefined');
  });

  it('writes what kind of failure an answer had (its kind and its status, or its name), and not its words', async () => {
    const logger = createFakeLogger();
    const stream = async (error: Error): Promise<void> => {
      const { runner } = scripted([], error);
      const { ai } = service({ chat: runner, logger });
      await ai.stream(
        { cardId: 'c', prompt: 'x', turns: [] },
        new AbortController().signal,
        () => undefined,
      );
    };
    await stream(new AiError('rate-limit', 'Priya quietly tango', 429));
    await stream(new TypeError('Priya quietly tango'));

    expect(logger.warn).toHaveBeenCalledWith(
      'AI request failed',
      expect.stringMatching(/^AiError \(status 429, kind rate-limit\)(?: \||$)/),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'AI request failed',
      expect.stringMatching(/^TypeError(?: \||$)/),
    );
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
  });

  it('a cancelled stream finishes quietly', async () => {
    const { runner } = scripted([], new AiError('aborted', 'x'));
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.askAboutImage(
      { png: Buffer.from('x'), question: undefined, streamId: 's' },
      new AbortController().signal,
      (e) => events.push(e),
    );
    expect(events).toEqual([{ streamId: 's', done: true }]);
  });

  it('shows nothing that comes after the user cancelled, whatever the runner still hands over', async () => {
    const controller = new AbortController();
    const { runner } = scripted([text('First'), text('After the cancel'), done]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.stream({ cardId: 'c', prompt: 'hi', turns: [] }, controller.signal, (e) => {
      events.push(e);
      controller.abort();
    });
    expect(events).toEqual([
      { cardId: 'c', delta: 'First' },
      { cardId: 'c', done: true },
    ]);
  });

  it('says that the circled answer was cut off when the model ran out of room, and still shows what there is of it', async () => {
    const { runner } = scripted([
      { type: 'provider', info: AZURE },
      text('The first half of'),
      { type: 'done', reason: 'length' },
    ]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.askAboutImage(
      { png: Buffer.from('png'), question: undefined, streamId: 's' },
      new AbortController().signal,
      (e) => events.push(e),
    );
    // What there is of the answer, the warning, and only then that the answer is over: not an answer that looks whole.
    expect(events).toEqual([
      { streamId: 's', delta: 'The first half of' },
      { streamId: 's', notice: expect.stringContaining('cut off') as string },
      { streamId: 's', done: true },
    ]);
  });

  it('tells about a circled picture that another model took over and why, in the words of the bar and before what that model says', async () => {
    const { runner } = scripted([
      { type: 'provider', info: AZURE },
      { type: 'fallback', from: AZURE, to: OLLAMA, reason: 'server' },
      { type: 'provider', info: OLLAMA },
      text('A cat.'),
      done,
    ]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.askAboutImage(
      { png: Buffer.from('png'), question: undefined, streamId: 's' },
      new AbortController().signal,
      (e) => events.push(e),
    );
    const notice = 'Switched from Azure OpenAI to Ollama llama3.2: it had a problem.';
    expect(events).toEqual([
      { streamId: 's', notice },
      { streamId: 's', delta: 'A cat.' },
      { streamId: 's', done: true },
    ]);
    const bar: unknown[] = [];
    await ai.stream({ cardId: 'c', prompt: 'hi', turns: [] }, new AbortController().signal, (e) =>
      bar.push(e),
    );
    expect(bar).toContainEqual({ cardId: 'c', notice });
  });

  it('tells each switch about a circled picture once, in the order that they came, and before any word of the model that took over last', async () => {
    const { runner } = scripted([
      { type: 'provider', info: EYES },
      { type: 'fallback', from: EYES, to: CLOUD, reason: 'network' },
      { type: 'provider', info: CLOUD },
      { type: 'fallback', from: CLOUD, to: AZURE, reason: 'rate-limit' },
      { type: 'provider', info: AZURE },
      text('A cat.'),
      done,
    ]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.askAboutImage(
      { png: Buffer.from('png'), question: undefined, streamId: 's' },
      new AbortController().signal,
      (e) => events.push(e),
    );
    expect(events).toEqual([
      { streamId: 's', notice: 'Switched from Eyes to Cloud Vision: it could not be reached.' },
      {
        streamId: 's',
        notice: 'Switched from Cloud Vision to Azure OpenAI: it is rate limiting requests.',
      },
      { streamId: 's', delta: 'A cat.' },
      { streamId: 's', done: true },
    ]);
  });

  it('tells nothing of which model answered a circled picture when none took over, not even its name', async () => {
    const { runner } = scripted([{ type: 'provider', info: EYES }, text('A cat.'), done]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.askAboutImage(
      { png: Buffer.from('png'), question: undefined, streamId: 's' },
      new AbortController().signal,
      (e) => events.push(e),
    );
    expect(events).toEqual([
      { streamId: 's', delta: 'A cat.' },
      { streamId: 's', done: true },
    ]);
    expect(JSON.stringify(events)).not.toContain('model');
  });

  it('names the models of a switch about a circled picture by their labels and says nothing else of them: no model name, no address, no word of the picture', async () => {
    const png = Buffer.from('the pixels of the circled picture');
    const { runner } = scripted([
      { type: 'provider', info: EYES },
      { type: 'fallback', from: EYES, to: CLOUD, reason: 'auth' },
      { type: 'provider', info: CLOUD },
      text('A cat.'),
      done,
    ]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.askAboutImage(
      { png, question: 'what is this?', streamId: 's' },
      new AbortController().signal,
      (e) => events.push(e),
    );
    expect(events).toContainEqual({
      streamId: 's',
      notice: 'Switched from Eyes to Cloud Vision: it rejected the key.',
    });
    const told = JSON.stringify(events);
    for (const hidden of [
      'llava-13b-private',
      'vision-private-model',
      '192.168.1.50',
      'private-host',
      png.toString('base64'),
      '"model"',
    ]) {
      expect(told).not.toContain(hidden);
    }
  });

  propertyAsync(
    'tells a circled picture what the bar tells of the same switches, in the same words and among the same words of the answer, and never which model answered',
    async (random) => {
      const reasons: readonly AiErrorKind[] = [
        'server',
        'network',
        'rate-limit',
        'auth',
        'timeout',
      ];
      const letters = [...'abcd'];
      let current = random.pick([AZURE, OLLAMA, EYES, CLOUD]);
      const script: RunEvent[] = [{ type: 'provider', info: current }];
      for (let switches = random.int(0, 3); switches > 0; switches -= 1) {
        const next = random.pick([AZURE, OLLAMA, EYES, CLOUD]);
        script.push(
          { type: 'fallback', from: current, to: next, reason: random.pick(reasons) },
          { type: 'provider', info: next },
        );
        current = next;
      }
      for (const word of random.list(0, 3, () => random.text(1, 4, letters))) {
        script.push(text(word));
      }
      script.push(done);
      const { ai } = service({ chat: scripted(script).runner });

      const bar: Array<Record<string, unknown>> = [];
      await ai.stream({ cardId: 's', prompt: 'hi', turns: [] }, new AbortController().signal, (e) =>
        bar.push({ ...e }),
      );
      const circle: unknown[] = [];
      await ai.askAboutImage(
        { png: Buffer.from('png'), question: undefined, streamId: 's' },
        new AbortController().signal,
        (e) => circle.push(e),
      );
      expect(circle).toEqual(
        bar
          .filter((item) => !('model' in item))
          .map(({ cardId, ...rest }) => ({ streamId: cardId, ...rest })),
      );
    },
  );

  it('asks only a model that can see pictures for the circled region, and shows just the text', async () => {
    const { runner, asked } = scripted([{ type: 'provider', info: AZURE }, text('A cat.'), done]);
    const { ai } = service({ chat: runner });
    const events: unknown[] = [];
    await ai.askAboutImage(
      { png: Buffer.from('png'), question: 'what is this?', streamId: 's' },
      new AbortController().signal,
      (e) => events.push(e),
    );
    expect(asked[0]?.options).toEqual({ needs: ['vision'] });
    expect(events).toEqual([
      { streamId: 's', delta: 'A cat.' },
      { streamId: 's', done: true },
    ]);
  });

  it('asks the router whether a question about a picture could be answered with what answering one asks of it, and a question of words with nothing', async () => {
    const isAvailable = vi.fn((_options?: RunOptions) => true);
    const { runner, asked } = scripted([text('x'), done]);
    const { ai } = service({ chat: { ...runner, isAvailable } });
    expect(ai.canAskAboutImage()).toBe(true);
    await ai.askAboutImage(
      { png: Buffer.from('png'), question: undefined, streamId: 's' },
      new AbortController().signal,
      () => undefined,
    );
    expect(asked[0]?.options).toEqual({ needs: ['vision'] });
    expect(isAvailable).toHaveBeenLastCalledWith(asked[0]?.options);
    expect(ai.isConfigured()).toBe(true);
    expect(isAvailable).toHaveBeenLastCalledWith();
  });
});

describe('AiService answers in the style the settings ask for', () => {
  const systemOf = (request: unknown): string => {
    const system = (request as ChatRequest).messages[0];
    return system?.role === 'system' ? system.content : '';
  };

  it('sends the personality and the standing instructions with every question, and follows a change from the next one', async () => {
    const { runner, asked } = scripted([text('x'), done]);
    const options: Parameters<typeof service>[0] = {
      chat: runner,
      ai: { personality: 'brief', instructions: 'Answer in French.' },
    };
    const { ai } = service(options);
    const ask = () =>
      ai.stream(
        { cardId: 'c', prompt: 'hi', turns: [] },
        new AbortController().signal,
        () => undefined,
      );

    await ask();
    expect(systemOf(asked[0]?.request)).toContain('one or two short sentences');
    expect(systemOf(asked[0]?.request)).toContain('Answer in French.');

    options.ai = { personality: 'formal', instructions: '' };
    await ask();
    expect(systemOf(asked[1]?.request)).toContain('professional tone');
    expect(systemOf(asked[1]?.request)).not.toContain('Standing instructions');
    expect(systemOf(asked[1]?.request)).not.toContain('Answer in French.');
  });

  it('asks the same way when nothing is chosen as before the choice existed', async () => {
    const { runner, asked } = scripted([text('x'), done]);
    const { ai } = service({ chat: runner });
    await ai.stream(
      { cardId: 'c', prompt: 'hi', turns: [] },
      new AbortController().signal,
      () => undefined,
    );
    expect(systemOf(asked[0]?.request)).toBe(textOf(buildMessages('hi', [])[0]?.content));
    expect(systemOf(asked[0]?.request)).not.toContain('Style:');
  });

  it('answers about a circled picture in the same style, and still only through a model that sees pictures', async () => {
    const { runner, asked } = scripted([text('A cat.'), done]);
    const { ai } = service({
      chat: runner,
      ai: { personality: 'teacher', instructions: 'Use simple words.' },
    });
    await ai.askAboutImage(
      { png: Buffer.from('png'), question: 'what is this?', streamId: 's' },
      new AbortController().signal,
      () => undefined,
    );
    expect(systemOf(asked[0]?.request)).toContain('step by step');
    expect(systemOf(asked[0]?.request)).toContain('Use simple words.');
    expect(asked[0]?.options).toEqual({ needs: ['vision'] });
  });
});

describe('AiService with the real models behind it', () => {
  const sse = (...payloads: unknown[]): Response => {
    const body = `${payloads.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('')}data: [DONE]\n\n`;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        },
      }),
      { status: 200 },
    );
  };

  it('answers through the Azure deployment with its key, and counts what it used', async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(
        sse(
          { choices: [{ delta: { content: 'Hel' }, finish_reason: null }] },
          { choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] },
          { choices: [], usage: { prompt_tokens: 40, completion_tokens: 2 } },
        ),
      ),
    );
    const { ai, store } = service({
      ai: FULL,
      keys: { openai: 'azure-key' },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const events: unknown[] = [];
    await ai.stream({ cardId: 'c', prompt: 'hi', turns: [] }, new AbortController().signal, (e) =>
      events.push(e),
    );
    expect(events).toEqual([
      { cardId: 'c', model: 'gpt-4o' },
      { cardId: 'c', delta: 'Hel' },
      { cardId: 'c', delta: 'lo' },
      { cardId: 'c', done: true },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/openai/deployments/gpt-4o/chat/completions');
    expect(init.headers).toMatchObject({ 'api-key': 'azure-key' });
    const month = Object.values(store.file.months)[0];
    expect(month?.['azure']).toMatchObject({ requests: 1, inputTokens: 40, outputTokens: 2 });
  });

  it('answers through a model on this PC while Azure is off, and sends it the style of the settings', async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(
        sse(
          { choices: [{ delta: { content: 'Bonjour' }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ),
      ),
    );
    const { ai } = service({
      ai: {
        useAzureOpenAi: false,
        llmProviders: [
          {
            id: 'ollama',
            label: 'Ollama',
            baseUrl: 'http://localhost:11434/v1',
            model: 'llama3.2',
            tier: 'fast',
            tools: true,
            vision: false,
            price: null,
            enabled: true,
          },
        ],
        personality: 'brief',
        instructions: 'Always answer in French.',
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(ai.isConfigured()).toBe(true);
    const events: unknown[] = [];
    await ai.stream({ cardId: 'c', prompt: 'hi', turns: [] }, new AbortController().signal, (e) =>
      events.push(e),
    );
    expect(events).toEqual([
      { cardId: 'c', model: 'llama3.2' },
      { cardId: 'c', delta: 'Bonjour' },
      { cardId: 'c', done: true },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    const body = JSON.parse(init.body as string) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages[0]?.role).toBe('system');
    expect(body.messages[0]?.content).toContain('Always answer in French.');
    expect(body.messages[0]?.content).toContain('one or two short sentences');
    expect(body.messages[1]).toEqual({ role: 'user', content: 'hi' });
  });

  it('is a refusal, and not an empty answer that went well, when the content filter of the model stopped it', async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(sse({ choices: [{ delta: {}, finish_reason: 'content_filter' }] })),
    );
    const { ai } = service({
      ai: FULL,
      keys: { openai: 'azure-key' },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const events: Array<Record<string, unknown>> = [];
    await ai.stream({ cardId: 'c', prompt: 'hi', turns: [] }, new AbortController().signal, (e) =>
      events.push(e as unknown as Record<string, unknown>),
    );
    expect(events.at(-1)).toMatchObject({ cardId: 'c' });
    expect(String(events.at(-1)?.['error'])).toMatch(/content filter/);
    expect(events.some((event) => event['done'] === true)).toBe(false);
  });

  it('says that an answer was cut off when the model ran out of room, and still shows what there is of it', async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(
        sse({ choices: [{ delta: { content: 'The first half of' }, finish_reason: 'length' }] }),
      ),
    );
    const { ai } = service({
      ai: FULL,
      keys: { openai: 'azure-key' },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const events: Array<Record<string, unknown>> = [];
    await ai.stream({ cardId: 'c', prompt: 'hi', turns: [] }, new AbortController().signal, (e) =>
      events.push(e as unknown as Record<string, unknown>),
    );
    expect(events).toContainEqual({ cardId: 'c', delta: 'The first half of' });
    expect(events.some((event) => String(event['notice']).includes('cut off'))).toBe(true);
    expect(events.at(-1)).toEqual({ cardId: 'c', done: true });
  });

  it('tells about a circled picture that the model in the cloud took over from the one on this PC that could not be reached: before the answer, and without a key, an address or the picture', async () => {
    const png = Buffer.from('the pixels of the circled picture');
    const fetchMock = vi.fn((url: string, _init: RequestInit) =>
      url.startsWith('http://localhost:11434/')
        ? Promise.reject(
            Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
          )
        : Promise.resolve(
            sse(
              { choices: [{ delta: { content: 'A ' }, finish_reason: null }] },
              { choices: [{ delta: { content: 'cat.' }, finish_reason: 'stop' }] },
            ),
          ),
    );
    const { ai } = service({
      ai: {
        ...FULL,
        llmProviders: [
          {
            id: 'eyes',
            label: 'Eyes',
            baseUrl: 'http://localhost:11434/v1',
            model: 'llava',
            tier: 'fast',
            tools: false,
            vision: true,
            price: null,
            enabled: true,
          },
        ],
      },
      keys: { openai: 'azure-key' },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const events: unknown[] = [];
    await ai.askAboutImage(
      { png, question: undefined, streamId: 's' },
      new AbortController().signal,
      (e) => events.push(e),
    );
    expect(events).toEqual([
      { streamId: 's', notice: 'Switched from Eyes to Azure OpenAI: it could not be reached.' },
      { streamId: 's', delta: 'A ' },
      { streamId: 's', delta: 'cat.' },
      { streamId: 's', done: true },
    ]);
    const [first, second] = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect(first?.[0]).toBe('http://localhost:11434/v1/chat/completions');
    expect(second?.[0]).toContain('/openai/deployments/gpt-4o/chat/completions');
    expect(second?.[1].body as string).toContain(png.toString('base64'));
    const told = JSON.stringify(events);
    for (const hidden of [
      'azure-key',
      'example.openai.azure.com',
      'localhost',
      'gpt-4o',
      'llava',
    ]) {
      expect(told).not.toContain(hidden);
    }
    expect(told).not.toContain(png.toString('base64'));
  });

  it('keeps going past thirty seconds: a long answer is not cut off by a total timeout', async () => {
    vi.useFakeTimers();
    try {
      let push: (text: string) => void = () => undefined;
      let close: () => void = () => undefined;
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          push = (value) => controller.enqueue(encoder.encode(value));
          close = () => controller.close();
        },
      });
      const { ai } = service({
        ai: FULL,
        keys: { openai: 'k' },
        fetch: () => Promise.resolve(new Response(body, { status: 200 })),
      });
      const events: Array<{ delta?: string; done?: boolean; error?: string }> = [];
      const run = ai.stream(
        { cardId: 'c', prompt: 'long', turns: [] },
        new AbortController().signal,
        (e) => events.push(e),
      );
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 4; i += 1) {
        push(
          `data: ${JSON.stringify({ choices: [{ delta: { content: `part${i} ` }, finish_reason: null }] })}\n\n`,
        );
        await vi.advanceTimersByTimeAsync(20_000);
      }
      push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      push('data: [DONE]\n\n');
      close();
      await run;
      expect(events.some((e) => e.error !== undefined)).toBe(false);
      expect(events.filter((e) => e.delta !== undefined)).toHaveLength(4);
      expect(events.at(-1)).toEqual({ cardId: 'c', done: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Azure Speech token', () => {
  const keys = { speech: 'speech-key-123' };

  it('issues and caches a token per key and region', async () => {
    let now = 1_000_000;
    const fetchMock = vi.fn(() => Promise.resolve(new Response('token-abc', { status: 200 })));
    const { ai } = service({
      ai: { speechRegion: 'westeurope' },
      keys,
      fetch: fetchMock,
      now: () => now,
    });
    const first = await ai.speechToken();
    expect(first).toMatchObject({ token: 'token-abc', region: 'westeurope' });
    await ai.speechToken();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://westeurope.api.cognitive.microsoft.com/sdk/token/issueToken');
    expect((init.headers as Record<string, string>)['Ocp-Apim-Subscription-Key']).toBe(
      'speech-key-123',
    );
    // The key goes to that one address and nowhere else: an answer that redirects is an error.
    expect(init.redirect).toBe('error');
    now += 9 * 60_000;
    await ai.speechToken();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is off without the toggle, key or a valid region', async () => {
    expect(
      await service({
        ai: { useAzureSpeech: false, speechRegion: 'westeurope' },
        keys,
      }).ai.speechToken(),
    ).toBeNull();
    expect(await service({ ai: { speechRegion: 'westeurope' } }).ai.speechToken()).toBeNull();
    const bad = await service({ env: { speechRegion: 'west europe' }, keys }).ai.test('speech');
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/region/i);
  });

  // c-adv 213635 F1: a request to Azure takes seconds, and the user can take the permission back in them. What is handed over is what is
  // allowed when it is handed over, and not what was allowed when the request was made.
  describe('when the permission is taken back while the token is asked for', () => {
    /** The answer of Azure, which the test gives when it wants; and the settings and the key, which it changes. */
    function pending() {
      let answer: (response: Response) => void = () => undefined;
      const response = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      const options = {
        ai: { speechRegion: 'westeurope' } as Partial<Settings['ai']>,
        keys: { ...keys } as Partial<Record<'speech' | 'openai', string>>,
      };
      const fetchMock = vi.fn(() => response);
      const { ai } = service({ ...options, fetch: fetchMock });
      return { ai, options, fetchMock, answer: (token: string) => answer(new Response(token)) };
    }

    it('hands over no token when the switch is turned off before it arrives', async () => {
      const { ai, options, fetchMock, answer } = pending();
      const asked = ai.speechToken();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      options.ai.useAzureSpeech = false;
      answer('token-abc');

      await expect(asked).resolves.toBeNull();
    });

    it('hands over no token when the key is deleted before it arrives', async () => {
      const { ai, options, answer } = pending();
      const asked = ai.speechToken();

      delete options.keys.speech;
      answer('token-abc');

      await expect(asked).resolves.toBeNull();
    });

    it('hands over the token when nothing was taken back, and when the switch was turned off and on again, which is what is allowed now', async () => {
      const { ai, options, answer } = pending();
      const asked = ai.speechToken();

      options.ai.useAzureSpeech = false;
      options.ai.useAzureSpeech = true;
      answer('token-abc');

      await expect(asked).resolves.toMatchObject({ token: 'token-abc', region: 'westeurope' });
    });
  });

  it('test() explains rejected keys and network failures', async () => {
    const rejected = service({
      ai: { speechRegion: 'westeurope' },
      keys,
      fetch: () => Promise.resolve(new Response('', { status: 401 })),
    });
    expect((await rejected.ai.test('speech')).message).toMatch(/rejected/);
    const offline = service({ ai: { speechRegion: 'westeurope' }, keys });
    expect((await offline.ai.test('speech')).message).toMatch(/could not reach/i);
    const ok = service({
      ai: { speechRegion: 'westeurope' },
      keys,
      fetch: () => Promise.resolve(new Response('t', { status: 200 })),
    });
    expect(await ok.ai.test('speech')).toMatchObject({ ok: true });
  });

  it('test("openai") delegates to the client once configured', async () => {
    const { ai, test } = service({ ai: FULL, keys: { openai: 'k' } });
    expect(await ai.test('openai')).toEqual({ ok: true, message: 'ok' });
    expect(test).toHaveBeenCalledOnce();
    expect((await service({}).ai.test('openai')).ok).toBe(false);
  });
});
