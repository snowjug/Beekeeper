import { describe, expect, it, vi } from 'vitest';
import { emptyUsage, type UsageSummary } from '@shared/ai/usage';
import { SettingsSchema } from '@shared/settings';
import type { SettingsView } from '@shared/settings';
import { canInvoke } from '@shared/ipc/channels';
import { validateInvoke } from '@main/ipc/validate';
import { registerAiHandlers, type AiHandlerDeps } from '@main/ipc/circleHandlers';
import type { SecretName } from '@main/services/secureKeys';

type Handler = (input: unknown) => unknown;

function summaryOf(requests: number): UsageSummary {
  return {
    month: '2026-12',
    total: { ...emptyUsage(), requests },
    byProvider: requests === 0 ? [] : [{ id: 'ollama', counts: { ...emptyUsage(), requests } }],
    limitUsd: null,
    remainingUsd: null,
    stored: requests > 0,
  };
}

function setup() {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const view: SettingsView = {
    ...SettingsSchema.parse({}),
    secrets: { speechKey: null, openAiKey: null, elevenLabsKey: null, llmKeys: {} },
  };
  const set = vi.fn((_name: SecretName, _value: string) => Promise.resolve());
  const remove = vi.fn((_name: SecretName) => Promise.resolve());
  const broadcast = vi.fn();
  const ai = {
    test: vi.fn((service: string) => Promise.resolve({ ok: true, message: `tested ${service}` })),
    testProvider: vi.fn((id: string) => Promise.resolve({ ok: true, message: `tested ${id}` })),
    speechToken: vi.fn(() => Promise.resolve(null)),
  };
  const counted = { requests: 3 };
  const usage = {
    summary: vi.fn(() => summaryOf(counted.requests)),
    clear: vi.fn(() => {
      counted.requests = 0;
    }),
  };
  const testElevenLabs = vi.fn(() => Promise.resolve({ ok: true, message: 'tested elevenlabs' }));
  registerAiHandlers(router as never, {
    ai: ai as unknown as AiHandlerDeps['ai'],
    usage,
    keys: { set, delete: remove },
    settingsView: () => view,
    windows: { broadcast } as unknown as AiHandlerDeps['windows'],
    testElevenLabs,
  });
  const call = (channel: string, input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input);
  };
  return { handlers, call, set, remove, broadcast, ai, usage, testElevenLabs, view };
}

describe('the AI handlers', () => {
  it('answer every AI channel, and only those', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([
      'ai:clearKey',
      'ai:clearUsage',
      'ai:setKey',
      'ai:speechToken',
      'ai:test',
      'ai:testProvider',
      'ai:usage',
    ]);
  });

  it('keep the key of a language-model provider with the others, and tell every window afterwards', async () => {
    const { call, set, broadcast, view } = setup();
    await expect(call('ai:setKey', { name: 'llm:ollama', value: 'long-enough-key' })).resolves.toBe(
      view,
    );
    expect(set).toHaveBeenCalledWith('llm:ollama', 'long-enough-key');
    expect(broadcast).toHaveBeenCalledWith('settings:changed', view);
  });

  it('forget the key of a provider that was removed, and tell every window', async () => {
    const { call, remove, broadcast, view } = setup();
    await expect(call('ai:clearKey', { name: 'llm:ollama' })).resolves.toBe(view);
    expect(remove).toHaveBeenCalledWith('llm:ollama');
    expect(broadcast).toHaveBeenCalledWith('settings:changed', view);
  });

  it('test one provider by its id', async () => {
    const { call, ai } = setup();
    await expect(call('ai:testProvider', { id: 'ollama' })).resolves.toEqual({
      ok: true,
      message: 'tested ollama',
    });
    expect(ai.testProvider).toHaveBeenCalledWith('ollama');
  });

  it('keep testing the services Beekeeper connects to by itself, ElevenLabs apart from the rest', async () => {
    const { call, ai, testElevenLabs } = setup();
    await call('ai:test', { service: 'openai' });
    expect(ai.test).toHaveBeenCalledWith('openai');
    await call('ai:test', { service: 'elevenlabs' });
    expect(testElevenLabs).toHaveBeenCalledTimes(1);
    expect(ai.test).toHaveBeenCalledTimes(1);
  });

  it('report what was used this month, and forget it on request, answering with the emptied summary', () => {
    const { call, usage } = setup();
    expect(call('ai:usage')).toEqual(summaryOf(3));
    expect(usage.clear).not.toHaveBeenCalled();

    expect(call('ai:clearUsage')).toEqual(summaryOf(0));
    expect(usage.clear).toHaveBeenCalledTimes(1);
    expect(call('ai:usage')).toEqual(summaryOf(0));
  });

  it('are for the settings window only, and take a provider id and nothing else', () => {
    expect(canInvoke('settings', 'ai:testProvider')).toBe(true);
    for (const role of ['assistant', 'circle', 'worker', 'onboarding', 'studio', 'pin']) {
      expect(canInvoke(role as never, 'ai:testProvider'), role).toBe(false);
    }
    expect(validateInvoke('ai:testProvider', { id: 'ollama' }).ok).toBe(true);
    // Whatever else is sent never reaches the handler.
    expect(validateInvoke('ai:testProvider', { id: 'ollama', url: 'http://evil' })).toEqual({
      ok: true,
      data: { id: 'ollama' },
    });
    expect(validateInvoke('ai:testProvider', { id: 'Not An Id' }).ok).toBe(false);
  });

  it('show and clear the usage to the settings window only, and take no input', () => {
    for (const channel of ['ai:usage', 'ai:clearUsage'] as const) {
      expect(canInvoke('settings', channel), channel).toBe(true);
      for (const role of ['assistant', 'circle', 'worker', 'onboarding', 'studio', 'pin']) {
        expect(canInvoke(role as never, channel), `${role} ${channel}`).toBe(false);
      }
      expect(validateInvoke(channel, undefined).ok, channel).toBe(true);
      expect(validateInvoke(channel, { month: '2026-12' }).ok, channel).toBe(false);
    }
  });
});
