import { describe, expect, it, vi } from 'vitest';
import { GUARDIAN_EVENTS, GUARDIAN_INVOKE } from '@shared/ipc/areas/guardian.channels';
import { canInvoke, canReceive, EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc/channels';
import type { AuditEntry, AuditStatus, AuditVerification } from '@shared/guardian/audit';
import type { Decision } from '@shared/guardian/policy';
import type { RollbackView, UndoResult } from '@shared/guardian/rollback';
import { validateInvoke } from '@main/ipc/validate';
import { DEFAULT_AUDIT_ENTRIES, registerGuardianHandlers } from '@main/guardian/handlers';
import { PrivateSession } from '@main/guardian/privateSession';
import type { StopResult } from '@main/guardian/stop';

type Handler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

const ASK: Decision = {
  verdict: 'ask',
  code: 'ask-every-time',
  message: 'Your autonomy level is "Ask every time".',
  risk: 'medium',
  warnings: [],
};

const STATUS: AuditStatus = {
  entries: 2,
  files: 1,
  bytes: 512,
  lastSeq: 2,
  lastAt: '2026-12-18T10:00:00.000Z',
  healthy: true,
  problem: null,
};

const ENTRY: AuditEntry = {
  v: 1,
  seq: 2,
  ts: '2026-12-18T10:00:00.000Z',
  type: 'stop',
  prev: '0'.repeat(64),
  hash: '1'.repeat(64),
};

const VERIFIED: AuditVerification = { ok: true, entries: 2, files: 1, firstSeq: 1, lastSeq: 2 };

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
  const log = {
    recent: vi.fn((_limit?: number): AuditEntry[] => [ENTRY]),
    status: vi.fn(() => STATUS),
    verify: vi.fn(() => VERIFIED),
    clear: vi.fn(() => 3),
  };
  const audit = vi.fn(() => log);
  const privateSession = new PrivateSession();
  registerGuardianHandlers({ router: router as never, stop, preview, audit, privateSession });
  const call = (channel: string, role = 'settings', input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role, sender: { id: 1 } });
  };
  return { handlers, stop, preview, audit, log, privateSession, call };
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
    expect(call('guardian:stop', 'assistant')).toEqual({
      cancelled: 2,
      incomplete: false,
      durationMs: 3,
    });
    expect(stop.trigger).toHaveBeenCalledTimes(1);
    expect(stop.trigger).toHaveBeenCalledWith('ui');
  });

  it('answers a stop with nothing to stop', () => {
    const { call } = setup();
    expect(call('guardian:stop')).toEqual({ cancelled: 0, incomplete: false, durationMs: 0 });
  });

  // c-wire 222913 F2: an operation that could not wind down all that it reached (the programs of the screen engine, when what they started could not be
  // ended) is in `failed`, and the answer to the window must say so: what it reached was asked to stop, and some of it may run still.
  it.each([
    [
      'one that reached something and could not end all of it',
      { 'screen-engine': 1 },
      ['screen-engine'],
      1,
    ],
    ['one that threw before it could say what it reached', {}, ['speech'], 0],
    ['one among others that ended', { confirmations: 1, 'screen-engine': 2 }, ['screen-engine'], 3],
  ])('says that it is not all over when there is %s', (_what, cancelled, failed, reached) => {
    const { call } = setup({ cancelled, failed, durationMs: 4 });
    expect(call('guardian:stop')).toEqual({ cancelled: reached, incomplete: true, durationMs: 4 });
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

describe('Guardian audit channels', () => {
  const channels = ['guardian:audit', 'guardian:verifyAudit', 'guardian:clearAudit'] as const;

  it('are for the settings window only', () => {
    for (const channel of channels) {
      expect(canInvoke('settings', channel), channel).toBe(true);
      for (const role of ['assistant', 'circle', 'onboarding', 'worker', 'studio', 'pin']) {
        expect(canInvoke(role as never, channel), `${role} ${channel}`).toBe(false);
      }
    }
  });

  it('take a sensible limit for the viewer, and nothing else', () => {
    expect(validateInvoke('guardian:audit', {}).ok).toBe(true);
    expect(validateInvoke('guardian:audit', { limit: 30 }).ok).toBe(true);
    expect(validateInvoke('guardian:audit', { limit: 200 }).ok).toBe(true);
    for (const bad of [
      { limit: 0 },
      { limit: 201 },
      { limit: 1.5 },
      { limit: '5' },
      { all: true },
    ]) {
      expect(validateInvoke('guardian:audit', bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(validateInvoke('guardian:verifyAudit', undefined).ok).toBe(true);
    expect(validateInvoke('guardian:verifyAudit', {}).ok).toBe(false);
    expect(validateInvoke('guardian:clearAudit', undefined).ok).toBe(true);
    expect(validateInvoke('guardian:clearAudit', { confirm: true }).ok).toBe(false);
  });

  it('hand the newest entries and the health of the log to the viewer', () => {
    const { call, log } = setup();
    expect(call('guardian:audit', 'settings', { limit: 30 })).toEqual({
      entries: [ENTRY],
      status: STATUS,
    });
    expect(log.recent).toHaveBeenCalledWith(30);
    call('guardian:audit', 'settings', {});
    expect(log.recent).toHaveBeenLastCalledWith(DEFAULT_AUDIT_ENTRIES);
  });

  it('check the chain on request', () => {
    const { call, log } = setup();
    expect(call('guardian:verifyAudit')).toBe(VERIFIED);
    expect(log.verify).toHaveBeenCalledTimes(1);
  });

  it('clear the log only when asked, and say how many files went', () => {
    const { call, log } = setup();
    expect(log.clear).not.toHaveBeenCalled();
    expect(call('guardian:clearAudit')).toEqual({ removed: 3 });
    expect(log.clear).toHaveBeenCalledTimes(1);
  });

  it('open the log only when a window asks for it', () => {
    const { audit, call } = setup();
    expect(audit).not.toHaveBeenCalled();
    call('guardian:verifyAudit');
    expect(audit).toHaveBeenCalledTimes(1);
  });
});

describe('Guardian private session channels', () => {
  it('are for the bar and the settings window, and the state reaches the same two', () => {
    for (const channel of ['guardian:status', 'guardian:setPrivate'] as const) {
      for (const role of ['assistant', 'settings']) {
        expect(canInvoke(role as never, channel), `${role} ${channel}`).toBe(true);
      }
      for (const role of [
        'circle',
        'edgeGlow',
        'onboarding',
        'worker',
        'studio',
        'pin',
        'dictation',
      ]) {
        expect(canInvoke(role as never, channel), `${role} ${channel}`).toBe(false);
      }
    }
    expect(Object.keys(GUARDIAN_EVENTS).sort()).toEqual([
      'guardian:approval',
      'guardian:rollbacksChanged',
      'guardian:state',
    ]);
    for (const channel of Object.keys(GUARDIAN_EVENTS)) {
      expect(Object.keys(EVENT_CHANNELS)).toContain(channel);
    }
    for (const role of ['assistant', 'settings']) {
      expect(canReceive(role as never, 'guardian:state'), role).toBe(true);
    }
    for (const role of [
      'circle',
      'edgeGlow',
      'onboarding',
      'worker',
      'studio',
      'pin',
      'dictation',
    ]) {
      expect(canReceive(role as never, 'guardian:state'), role).toBe(false);
    }
  });

  it('send the question of an agent to the bar and to no other window', () => {
    expect(canReceive('assistant', 'guardian:approval')).toBe(true);
    for (const role of [
      'settings',
      'circle',
      'edgeGlow',
      'onboarding',
      'worker',
      'studio',
      'pin',
      'dictation',
    ]) {
      expect(canReceive(role as never, 'guardian:approval'), role).toBe(false);
    }
  });

  it('take nothing to ask the state and a plain on or off to change it', () => {
    expect(validateInvoke('guardian:status', undefined).ok).toBe(true);
    expect(validateInvoke('guardian:status', {}).ok).toBe(false);
    expect(validateInvoke('guardian:setPrivate', { on: true }).ok).toBe(true);
    expect(validateInvoke('guardian:setPrivate', { on: false }).ok).toBe(true);
    for (const bad of [{}, { on: 'yes' }, { on: 1 }, { on: true, keep: 'notes' }, undefined]) {
      expect(validateInvoke('guardian:setPrivate', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('say whether a session is on, and switch it on and off', () => {
    const { call, privateSession } = setup();
    expect(call('guardian:status', 'assistant')).toEqual({ privateSession: false });

    expect(call('guardian:setPrivate', 'assistant', { on: true })).toEqual({
      privateSession: true,
    });
    expect(privateSession.isOn()).toBe(true);
    expect(call('guardian:status', 'settings')).toEqual({ privateSession: true });

    expect(call('guardian:setPrivate', 'settings', { on: false })).toEqual({
      privateSession: false,
    });
    expect(privateSession.isOn()).toBe(false);
  });

  it('leave the session as it was when it is asked for what it already is', () => {
    const { call, privateSession } = setup();
    const heard = vi.fn();
    privateSession.onChange(heard);
    expect(call('guardian:setPrivate', 'assistant', { on: false })).toEqual({
      privateSession: false,
    });
    expect(heard).not.toHaveBeenCalled();
    call('guardian:setPrivate', 'assistant', { on: true });
    call('guardian:setPrivate', 'assistant', { on: true });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

// GU-18: what an agent changed and can be put back, and the undo, which is the user's: the settings window asks for it, and nothing else does.
describe('Guardian rollback channels', () => {
  const VIEW: RollbackView = {
    id: 'r1',
    kind: 'volume',
    label: 'The volume was changed from 65% to 40%',
    taskId: 't1',
    at: 1,
    expiresAt: 2,
    state: 'ready',
  };

  function withRegister() {
    const handlers = new Map<string, Handler>();
    const router = {
      handle: (channel: string, handler: Handler) => {
        handlers.set(channel, handler);
      },
    };
    const rollback = {
      list: vi.fn((): RollbackView[] => [VIEW]),
      undo: vi.fn((id: string): Promise<UndoResult> =>
        Promise.resolve({
          ok: true,
          entry: { ...VIEW, id, state: 'undone' },
          said: 'The volume was put back to 65%',
        }),
      ),
    };
    registerGuardianHandlers({
      router: router as never,
      stop: { trigger: vi.fn() as never },
      preview: vi.fn() as never,
      audit: vi.fn() as never,
      privateSession: new PrivateSession(),
      rollback,
    });
    const call = (channel: string, input?: unknown): unknown =>
      handlers.get(channel)?.(input, { role: 'settings', sender: { id: 1 } });
    return { rollback, call };
  }

  it('are for the settings window only, as a request and as an event', () => {
    expect(canInvoke('settings', 'guardian:rollbacks')).toBe(true);
    expect(canInvoke('settings', 'guardian:undo')).toBe(true);
    expect(canReceive('settings', 'guardian:rollbacksChanged')).toBe(true);
    for (const role of [
      'assistant',
      'circle',
      'edgeGlow',
      'onboarding',
      'worker',
      'studio',
      'pin',
    ]) {
      expect(canInvoke(role as never, 'guardian:rollbacks'), role).toBe(false);
      expect(canInvoke(role as never, 'guardian:undo'), role).toBe(false);
      expect(canReceive(role as never, 'guardian:rollbacksChanged'), role).toBe(false);
    }
    expect(Object.keys(GUARDIAN_EVENTS)).toContain('guardian:rollbacksChanged');
    expect(Object.keys(EVENT_CHANNELS)).toContain('guardian:rollbacksChanged');
  });

  it('take nothing to ask the list, and nothing but the id of one change to put it back', () => {
    expect(validateInvoke('guardian:rollbacks', undefined).ok).toBe(true);
    expect(validateInvoke('guardian:rollbacks', {}).ok).toBe(false);
    expect(validateInvoke('guardian:undo', { id: 'r1' }).ok).toBe(true);
    for (const bad of [
      {},
      { id: '' },
      { id: 'x'.repeat(121) },
      { id: 7 },
      { id: 'r1', force: true },
      { id: 'r1', kind: 'volume', data: {} },
      undefined,
    ]) {
      expect(validateInvoke('guardian:undo', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('lists what can be put back, and puts one change back and says how it went', async () => {
    const { call, rollback } = withRegister();
    expect(call('guardian:rollbacks')).toEqual([VIEW]);
    await expect(call('guardian:undo', { id: 'r1' })).resolves.toMatchObject({
      ok: true,
      said: 'The volume was put back to 65%',
    });
    expect(rollback.undo).toHaveBeenCalledWith('r1');
  });

  it('answers with an empty list, and with a refusal, where no register is wired', () => {
    const { call } = setup();
    expect(call('guardian:rollbacks')).toEqual([]);
    expect(call('guardian:undo', 'settings', { id: 'r1' })).toMatchObject({
      ok: false,
      reason: 'unavailable',
    });
  });
});
