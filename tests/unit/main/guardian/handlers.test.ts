import { describe, expect, it, vi } from 'vitest';
import { GUARDIAN_INVOKE } from '@shared/ipc/areas/guardian.channels';
import { canInvoke, INVOKE_CHANNELS } from '@shared/ipc/channels';
import { validateInvoke } from '@main/ipc/validate';
import { registerGuardianHandlers } from '@main/guardian/handlers';
import type { StopResult } from '@main/guardian/stop';

type Handler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

function setup(result: Partial<StopResult> = {}) {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const stop = {
    trigger: vi.fn((source: StopResult['source']): StopResult => ({
      source,
      cancelled: {},
      failed: [],
      operations: 0,
      durationMs: 0,
      ...result,
    })),
  };
  registerGuardianHandlers({ router: router as never, stop });
  const call = (channel: string, role = 'settings', input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role, sender: { id: 1 } });
  };
  return { handlers, stop, call };
}

describe('Guardian IPC handlers', () => {
  it('registers a handler for every Guardian channel, and for nothing else', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(Object.keys(GUARDIAN_INVOKE).sort());
    for (const channel of Object.keys(GUARDIAN_INVOKE)) {
      expect(Object.keys(INVOKE_CHANNELS)).toContain(channel);
    }
  });

  it('lets only the bar and the settings window press the stop', () => {
    expect(canInvoke('assistant', 'guardian:stop')).toBe(true);
    expect(canInvoke('settings', 'guardian:stop')).toBe(true);
    for (const role of [
      'circle',
      'edgeGlow',
      'onboarding',
      'worker',
      'studio',
      'pin',
      'dictation',
    ]) {
      expect(canInvoke(role as never, 'guardian:stop'), role).toBe(false);
    }
  });

  it('takes no payload', () => {
    expect(validateInvoke('guardian:stop', undefined).ok).toBe(true);
    expect(validateInvoke('guardian:stop', { source: 'esc' }).ok).toBe(false);
  });

  it('stops everything and reports what it reached', () => {
    const { call, stop } = setup({
      cancelled: { confirmations: 1, 'task:7f3a': 1, speech: 0 },
      durationMs: 3,
    });
    expect(call('guardian:stop', 'assistant')).toEqual({ cancelled: 2, durationMs: 3 });
    expect(stop.trigger).toHaveBeenCalledTimes(1);
    expect(stop.trigger).toHaveBeenCalledWith('ui');
  });

  it('answers a stop with nothing to stop', () => {
    const { call } = setup();
    expect(call('guardian:stop')).toEqual({ cancelled: 0, durationMs: 0 });
  });
});
