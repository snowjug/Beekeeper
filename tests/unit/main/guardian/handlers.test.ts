import { describe, expect, it, vi } from 'vitest';
import { GUARDIAN_INVOKE } from '@shared/ipc/areas/guardian.channels';
import { canInvoke, INVOKE_CHANNELS } from '@shared/ipc/channels';
import type { Decision } from '@shared/guardian/policy';
import { validateInvoke } from '@main/ipc/validate';
import { registerGuardianHandlers } from '@main/guardian/handlers';
import type { StopResult } from '@main/guardian/stop';

type Handler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

const ASK: Decision = {
  verdict: 'ask',
  code: 'ask-every-time',
  message: 'Your autonomy level is "Ask every time".',
  risk: 'medium',
  warnings: [],
};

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
  const preview = vi.fn((_input: { kind: string }): Decision => ASK);
  registerGuardianHandlers({ router: router as never, stop, preview });
  const call = (channel: string, role = 'settings', input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role, sender: { id: 1 } });
  };
  return { handlers, stop, preview, call };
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

describe('Guardian preview', () => {
  it('is for the settings window only', () => {
    expect(canInvoke('settings', 'guardian:preview')).toBe(true);
    for (const role of ['assistant', 'circle', 'onboarding', 'worker', 'studio', 'pin']) {
      expect(canInvoke(role as never, 'guardian:preview'), role).toBe(false);
    }
  });

  it('takes a catalogued kind and a target that holds nothing but what it describes', () => {
    expect(validateInvoke('guardian:preview', { kind: 'input.click' }).ok).toBe(true);
    expect(
      validateInvoke('guardian:preview', {
        kind: 'input.click',
        target: { app: 'notepad', title: 'Untitled', label: 'Save', passwordField: false },
      }).ok,
    ).toBe(true);
    for (const bad of [
      { kind: 'shell.run' },
      { kind: 'input.click', target: { exec: 'calc.exe' } },
      { kind: 'input.click', extra: true },
      { target: { app: 'notepad' } },
      { kind: 'file.read', target: { path: 'x'.repeat(1025) } },
      undefined,
    ]) {
      expect(validateInvoke('guardian:preview', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('asks the policy and hands the decision back as it is', () => {
    const { call, preview } = setup();
    expect(call('guardian:preview', 'settings', { kind: 'input.click' })).toBe(ASK);
    expect(preview).toHaveBeenCalledWith({ kind: 'input.click' });
    call('guardian:preview', 'settings', { kind: 'file.read', target: { path: 'C:\\a.txt' } });
    expect(preview).toHaveBeenLastCalledWith({
      kind: 'file.read',
      target: { path: 'C:\\a.txt' },
    });
  });
});
