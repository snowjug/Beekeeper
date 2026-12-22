import { describe, expect, it, vi, type Mock } from 'vitest';
import type { AuditRecord } from '@shared/guardian/audit';
import type { RollbackKind, RollbackDataByKind } from '@shared/guardian/rollback';
import { RollbackRegistry, type RollbackDeps, type UndoHandlers } from '@main/guardian/rollback';
import { EmergencyStop } from '@main/guardian/stop';
import { createFakeLogger } from '../commands/helpers';

const VOLUME: RollbackDataByKind['volume'] = {
  before: { percent: 65, muted: false },
  after: { percent: 40, muted: false },
};
const MOVED: RollbackDataByKind['file-moved'] = {
  from: 'C:\\Users\\me\\Documents\\a.txt',
  to: 'C:\\Users\\me\\Documents\\Sorted\\a.txt',
  size: 120,
  modifiedMs: 1_700_000_000_000,
};

type Verdict = 'as-left' | 'changed' | 'gone';
type VerifyFn = (data: unknown, signal: AbortSignal, own?: unknown) => Promise<Verdict>;
type UndoFn = (data: unknown, signal: AbortSignal) => Promise<void>;

interface Harness {
  registry: RollbackRegistry;
  records: AuditRecord[];
  clock: { now: number };
  volume: {
    verify: Mock<VerifyFn>;
    undo: Mock<UndoFn>;
    left: Mock<() => Promise<unknown>>;
  };
  state: { readOnly: boolean; isPrivate: boolean; protectedPaths: string[]; auditFails: boolean };
  stop: EmergencyStop;
  changes: number[];
}

function harness(
  options: { handlers?: (base: UndoHandlers) => UndoHandlers; max?: number } = {},
): Harness {
  const records: AuditRecord[] = [];
  const clock = { now: 1_000_000 };
  const state = {
    readOnly: false,
    isPrivate: false,
    protectedPaths: [] as string[],
    auditFails: false,
  };
  const volume = {
    verify: vi.fn<VerifyFn>(() => Promise.resolve('as-left')),
    undo: vi.fn<UndoFn>(() => Promise.resolve()),
    left: vi.fn(() => Promise.resolve<unknown>(undefined)),
  };
  const files = {
    verify: vi.fn<VerifyFn>(() => Promise.resolve('as-left')),
    undo: vi.fn<UndoFn>(() => Promise.resolve()),
  };
  const base: UndoHandlers = {
    volume,
    'file-moved': files,
    'note-added': {
      verify: () => Promise.resolve('as-left'),
      undo: () => Promise.resolve(),
    },
  };
  const stop = new EmergencyStop();
  let counter = 0;
  const changes: number[] = [];
  const deps: RollbackDeps = {
    handlers: () => (options.handlers === undefined ? base : options.handlers(base)),
    audit: () => ({
      append: (record) => {
        if (state.auditFails) throw new Error('ENOSPC');
        records.push(record);
      },
    }),
    readOnly: () => state.readOnly,
    protectedPaths: () => state.protectedPaths,
    isPrivate: () => state.isPrivate,
    stop,
    now: () => clock.now,
    newId: () => `r${(counter += 1)}`,
    logger: createFakeLogger(),
    ...(options.max === undefined ? {} : { max: options.max }),
  };
  const registry = new RollbackRegistry(deps);
  registry.onChange((list) => changes.push(list.length));
  return { registry, records, clock, volume, state, stop, changes };
}

describe('recording what can be put back', () => {
  it('keeps a change with its words, its task and its time, and lists it', () => {
    const { registry, clock } = harness();
    const view = registry.record({ kind: 'volume', data: VOLUME, taskId: 'task-1' });
    expect(view).toEqual({
      id: 'r1',
      kind: 'volume',
      label: 'The volume was changed from 65% to 40%',
      taskId: 'task-1',
      at: clock.now,
      expiresAt: clock.now + 60 * 60 * 1000,
      state: 'ready',
    });
    expect(registry.list()).toEqual([view]);
  });

  it('lists the newest first and keeps only as many as it may', () => {
    const { registry, clock } = harness({ max: 3 });
    for (let index = 0; index < 5; index += 1) {
      clock.now += 1000;
      registry.record({ kind: 'note-added', data: { noteId: `n${index}` } });
    }
    expect(registry.list().map((view) => view.id)).toEqual(['r5', 'r4', 'r3']);
  });

  it('refuses data that is not the data of its kind, and a kind that nothing can put back', () => {
    const { registry } = harness({
      handlers: (base) => ({ volume: base.volume, 'file-moved': base['file-moved'] }),
    });
    expect(registry.record({ kind: 'volume', data: { before: 1 } as never })).toBeNull();
    expect(registry.record({ kind: 'note-added', data: { noteId: 'n1' } })).toBeNull();
    expect(registry.record({ kind: 'nothing' as RollbackKind, data: {} as never })).toBeNull();
    expect(registry.list()).toEqual([]);
  });

  it('never keeps the words of a task or the data in what it lists', () => {
    const { registry } = harness();
    registry.record({ kind: 'file-moved', data: MOVED, taskId: 't' });
    const listed = JSON.stringify(registry.list());
    expect(listed).not.toContain('Documents');
    expect(listed).not.toContain('a.txt');
  });

  it('drops what a private session recorded when it asks to, and nothing else', () => {
    const { registry, state } = harness();
    registry.record({ kind: 'note-added', data: { noteId: 'public' } });
    state.isPrivate = true;
    registry.record({ kind: 'note-added', data: { noteId: 'private' } });
    state.isPrivate = false;
    registry.forgetPrivate();
    expect(registry.list().map((view) => view.id)).toEqual(['r1']);
  });

  it('keeps nothing of a change that a private session made when the session is over by the time that it is recorded: it was to be forgotten with it', () => {
    const { registry, state } = harness();
    // A task that began in the private session and finishes a step after the session has ended.
    expect(
      registry.record({ kind: 'note-added', data: { noteId: 'late' }, taskId: 't', private: true }),
    ).toBeNull();
    expect(registry.list()).toEqual([]);
    // While the session lasts it is kept (and forgotten when the session ends), as before.
    state.isPrivate = true;
    expect(
      registry.record({ kind: 'note-added', data: { noteId: 'now' }, taskId: 't', private: true }),
    ).toMatchObject({ state: 'ready' });
    state.isPrivate = false;
    registry.forgetPrivate();
    expect(registry.list()).toEqual([]);
  });

  it('knows where a change that is being admitted comes from: whether a private session is on, and how many have ended', () => {
    const { registry, state } = harness();
    expect(registry.origin()).toEqual({ private: false, ended: 0 });
    state.isPrivate = true;
    expect(registry.origin()).toEqual({ private: true, ended: 0 });
    state.isPrivate = false;
    registry.forgetPrivate();
    expect(registry.origin()).toEqual({ private: false, ended: 1 });
    // Only the end of a private session counts: clearing the list does not.
    registry.clear();
    expect(registry.origin().ended).toBe(1);
  });

  it('keeps nothing of a change that began in a private session that has ended, though another private session is on by the time that it is recorded', () => {
    const { registry, state } = harness();
    state.isPrivate = true;
    const first = registry.origin();
    // Session A ends and session B begins while the step is under way.
    state.isPrivate = false;
    registry.forgetPrivate();
    state.isPrivate = true;

    expect(
      registry.record({
        kind: 'note-added',
        data: { noteId: 'of-a' },
        taskId: 'a',
        private: true,
        origin: first,
      }),
    ).toBeNull();
    expect(registry.list()).toEqual([]);

    // What began in B is kept, and forgotten with B.
    expect(
      registry.record({
        kind: 'note-added',
        data: { noteId: 'of-b' },
        taskId: 'b',
        private: true,
        origin: registry.origin(),
      }),
    ).toMatchObject({ state: 'ready' });
    state.isPrivate = false;
    registry.forgetPrivate();
    expect(registry.list()).toEqual([]);
  });

  it('keeps a change that began where no private session was, whatever sessions came and went after', () => {
    const { registry, state } = harness();
    const first = registry.origin();
    state.isPrivate = true;
    registry.forgetPrivate();
    state.isPrivate = false;
    expect(
      registry.record({
        kind: 'note-added',
        data: { noteId: 'public' },
        taskId: 'a',
        origin: first,
      }),
    ).toMatchObject({ state: 'ready' });
  });
});

describe('putting a change back', () => {
  it('checks that it is as it was left, puts it back, says so in the log, and does it once', async () => {
    const { registry, volume, records, clock } = harness();
    registry.record({ kind: 'volume', data: VOLUME, taskId: 't1' });
    const result = await registry.undo('r1');
    expect(result).toMatchObject({
      ok: true,
      said: 'The volume was put back to 65%',
      entry: { id: 'r1', state: 'undone' },
    });
    expect(volume.verify).toHaveBeenCalledWith(VOLUME, expect.any(AbortSignal), undefined);
    expect(volume.undo).toHaveBeenCalledWith(VOLUME, expect.any(AbortSignal));
    expect(volume.verify.mock.invocationCallOrder[0]).toBeLessThan(
      volume.undo.mock.invocationCallOrder[0] ?? 0,
    );
    expect(records).toEqual([
      {
        type: 'system',
        actor: 'undo',
        kind: 'system.volume',
        note: 'You asked to undo: The volume was changed from 65% to 40%',
      },
      {
        type: 'result',
        actor: 'undo',
        kind: 'system.volume',
        outcome: 'ok',
        durationMs: 0,
        note: 'The volume was put back to 65%',
      },
    ]);
    clock.now += 10;
    const again = await registry.undo('r1');
    expect(again).toMatchObject({ ok: false, reason: 'already-undone' });
    expect(volume.undo).toHaveBeenCalledTimes(1);
  });

  it('leaves what was changed again since as it is, and says so', async () => {
    const { registry, volume, records } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    volume.verify.mockResolvedValueOnce('changed');
    const result = await registry.undo('r1');
    expect(result).toMatchObject({
      ok: false,
      reason: 'stale',
      message: 'It was changed again since, so it was left as it is.',
      entry: { state: 'stale', note: 'It was changed again since, so it was left as it is.' },
    });
    expect(volume.undo).not.toHaveBeenCalled();
    expect(records.at(-1)).toMatchObject({ type: 'result', outcome: 'failed' });
    // A change that is stale is not tried again: what is there now is not what was recorded.
    expect(await registry.undo('r1')).toMatchObject({ ok: false, reason: 'stale' });
    expect(volume.verify).toHaveBeenCalledTimes(1);
  });

  it('says what is gone when the thing is not there any more', async () => {
    const { registry, volume } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    volume.verify.mockResolvedValueOnce('gone');
    expect(await registry.undo('r1')).toMatchObject({
      ok: false,
      reason: 'stale',
      message: 'It is not there any more.',
    });
  });

  it('does not put back a change that is too old', async () => {
    const { registry, volume, clock } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    clock.now += 60 * 60 * 1000;
    expect(registry.list()[0]?.state).toBe('expired');
    expect(await registry.undo('r1')).toMatchObject({
      ok: false,
      reason: 'expired',
      message: 'That change is too old to be undone.',
    });
    expect(volume.verify).not.toHaveBeenCalled();
  });

  it('is refused while read-only mode is on, as every change is, and works once it is off', async () => {
    const { registry, volume, state, records } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    state.readOnly = true;
    expect(await registry.undo('r1')).toMatchObject({
      ok: false,
      reason: 'read-only',
      message: 'Read-only mode is on, so nothing was changed.',
    });
    expect(volume.verify).not.toHaveBeenCalled();
    expect(records).toEqual([]);
    expect(registry.list()[0]?.state).toBe('ready');
    state.readOnly = false;
    expect(await registry.undo('r1')).toMatchObject({ ok: true });
  });

  it('is refused when read-only mode was switched on while it waited for the undo before it', async () => {
    const { registry, volume, state, records, stop } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    registry.record({ kind: 'note-added', data: { noteId: 'n1' } });
    let release: () => void = () => undefined;
    volume.undo.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = registry.undo('r1');
    const second = registry.undo('r2');
    await vi.waitFor(() => expect(volume.undo).toHaveBeenCalled());
    state.readOnly = true;
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: false, reason: 'read-only' });
    expect(registry.list().find((view) => view.id === 'r2')?.state).toBe('ready');
    // Only the change that began before the mode was switched on was written to the log.
    expect(records.filter((record) => record.type === 'system')).toHaveLength(1);
    // No stop is left holding on to an undo that is over, whichever way it ended.
    expect(stop.pending).toBe(0);
  });

  it('is refused when read-only mode was switched on while the change was looked at, and nothing is changed', async () => {
    const { registry, volume, state, records } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    let release: (verdict: Verdict) => void = () => undefined;
    volume.verify.mockImplementationOnce(
      () =>
        new Promise<Verdict>((resolve) => {
          release = resolve;
        }),
    );
    const asked = registry.undo('r1');
    await vi.waitFor(() => expect(volume.verify).toHaveBeenCalled());
    state.readOnly = true;
    release('as-left');
    expect(await asked).toMatchObject({
      ok: false,
      reason: 'read-only',
      message: 'Read-only mode is on, so nothing was changed.',
      entry: { state: 'ready' },
    });
    expect(volume.undo).not.toHaveBeenCalled();
    // The log says that it was asked for and that it was not done.
    expect(records.filter((record) => record.type === 'result')).toMatchObject([
      { outcome: 'cancelled' },
    ]);
    state.readOnly = false;
    expect(await registry.undo('r1')).toMatchObject({ ok: true });
  });

  it('says that it was stopped part of the way when read-only mode came on while it was being put back', async () => {
    const { registry, volume, state, records } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    volume.undo.mockImplementationOnce(() => {
      state.readOnly = true;
      return Promise.reject(new Error('Read-only mode is on.'));
    });
    expect(await registry.undo('r1')).toMatchObject({
      ok: false,
      reason: 'read-only',
      message:
        'Read-only mode came on while it was being put back. Part of it may be back: look at how it stands.',
      entry: { state: 'failed' },
    });
    expect(records.filter((record) => record.type === 'result')).toMatchObject([
      { outcome: 'cancelled' },
    ]);
    expect(JSON.stringify(records)).not.toContain('Read-only mode is on.');
  });

  it('refuses a move whose places Beekeeper protects, before it looks at anything', async () => {
    const { registry, state } = harness();
    registry.record({ kind: 'file-moved', data: MOVED });
    state.protectedPaths = ['C:\\Users\\me\\Documents\\Sorted'];
    const result = await registry.undo('r1');
    expect(result).toMatchObject({
      ok: false,
      reason: 'protected',
      message: 'This location belongs to Beekeeper or Windows and is protected.',
    });
  });

  it('refuses a move whose recorded place is not a path of a file of the user', () => {
    const { registry } = harness({});
    // A path that is relative cannot have been recorded: the schema refuses it first.
    expect(
      registry.record({
        kind: 'file-moved',
        data: { from: 'a.txt', to: 'b.txt' } as never,
      }),
    ).toBeNull();
  });

  it('says that it could not be done when the handler fails, never with the words of the failure, and may be tried again', async () => {
    const { registry, volume, records } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    volume.undo.mockRejectedValueOnce(new Error('EPERM: C:\\secret\\path'));
    volume.left.mockResolvedValueOnce('half way');
    const result = await registry.undo('r1');
    expect(result).toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'It could not be put back.',
      entry: { state: 'failed' },
    });
    expect(JSON.stringify([result, records])).not.toContain('secret');
    expect(await registry.undo('r1')).toMatchObject({ ok: true, entry: { state: 'undone' } });
    // The second try is given what the first was found to have left; nothing was read back before it.
    expect(volume.verify.mock.calls.map((call) => call[2])).toEqual([undefined, 'half way']);
    expect(volume.left).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a record in the log: no audit, no action', async () => {
    const { registry, volume, state } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    state.auditFails = true;
    expect(await registry.undo('r1')).toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'The audit log could not be written, so nothing was changed.',
    });
    expect(volume.undo).not.toHaveBeenCalled();
    expect(registry.list()[0]?.state).toBe('ready');
  });

  it('is stopped by the emergency stop and leaves a change it did not touch as it was', async () => {
    const { registry, volume, stop } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    volume.verify.mockImplementationOnce(
      (_data: unknown, signal: AbortSignal) =>
        new Promise<Verdict>((resolve) => {
          stop.trigger('esc');
          expect(signal.aborted).toBe(true);
          resolve('as-left');
        }),
    );
    const result = await registry.undo('r1');
    expect(result).toMatchObject({ ok: false, reason: 'stopped', entry: { state: 'ready' } });
    expect(volume.undo).not.toHaveBeenCalled();
  });

  it('says that a change that was stopped half way is for the user to look at', async () => {
    const { registry, volume, stop } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    volume.undo.mockImplementationOnce(() => {
      stop.trigger('esc');
      return Promise.reject(new Error('aborted'));
    });
    expect(await registry.undo('r1')).toMatchObject({
      ok: false,
      reason: 'stopped',
      entry: { state: 'failed' },
    });
  });

  it('is stopped while it waits for the undo before it, and does nothing when its turn comes', async () => {
    const note = {
      verify: vi.fn<VerifyFn>(() => Promise.resolve('as-left')),
      undo: vi.fn<UndoFn>(() => Promise.resolve()),
    };
    const { registry, volume, stop, records } = harness({
      handlers: (base) => ({ ...base, 'note-added': note }),
    });
    registry.record({ kind: 'volume', data: VOLUME });
    registry.record({ kind: 'note-added', data: { noteId: 'n1' } });
    let release: (verdict: Verdict) => void = () => undefined;
    volume.verify.mockImplementationOnce(
      () =>
        new Promise<Verdict>((resolve) => {
          release = resolve;
        }),
    );
    const first = registry.undo('r1');
    const second = registry.undo('r2');
    await vi.waitFor(() => expect(volume.verify).toHaveBeenCalled());

    stop.trigger('esc');
    release('as-left');

    expect(await first).toMatchObject({ ok: false, reason: 'stopped', entry: { state: 'ready' } });
    expect(await second).toMatchObject({ ok: false, reason: 'stopped', entry: { state: 'ready' } });
    expect(volume.undo).not.toHaveBeenCalled();
    expect(note.verify).not.toHaveBeenCalled();
    expect(note.undo).not.toHaveBeenCalled();
    // An undo that never began is not written to the log, and no stop is left holding on to either.
    expect(records.filter((record) => record.type === 'system')).toHaveLength(1);
    expect(stop.pending).toBe(0);
    // Both are as they were, and can be asked for again.
    expect(await registry.undo('r2')).toMatchObject({ ok: true });
  });

  it('does not go on to the next change of a task once it was stopped', async () => {
    const stopHere = vi.fn<VerifyFn>(() => Promise.resolve('as-left'));
    const later = harness({
      handlers: (base) => ({
        ...base,
        'note-added': { verify: stopHere, undo: () => Promise.resolve() },
      }),
    });
    stopHere.mockImplementationOnce(() => {
      later.stop.trigger('esc');
      return Promise.resolve('as-left');
    });
    later.registry.record({ kind: 'volume', data: VOLUME, taskId: 't' });
    later.registry.record({ kind: 'note-added', data: { noteId: 'n1' }, taskId: 't' });

    // The last change is put back first: it is stopped, and the one before it is not even looked at.
    const results = await later.registry.undoTask('t');

    expect(results).toMatchObject([{ ok: false, reason: 'stopped' }]);
    expect(later.volume.verify).not.toHaveBeenCalled();
    expect(later.volume.undo).not.toHaveBeenCalled();
    expect(later.registry.list().map((view) => view.state)).toEqual(['ready', 'ready']);
  });

  it('does not go on either when the stop came between two changes of a task: the whole of it is held by the stop', async () => {
    const world = harness();
    world.registry.record({ kind: 'volume', data: VOLUME, taskId: 't' });
    world.registry.record({ kind: 'note-added', data: { noteId: 'n1' }, taskId: 't' });
    world.registry.onChange((list) => {
      if (list.some((view) => view.state === 'undone')) world.stop.trigger('esc');
    });

    const results = await world.registry.undoTask('t');

    expect(results).toMatchObject([{ ok: true }, { ok: false, reason: 'stopped' }]);
    expect(world.volume.verify).not.toHaveBeenCalled();
    expect(world.registry.list().map((view) => view.state)).toEqual(['undone', 'ready']);
    expect(world.stop.pending).toBe(0);
  });

  it('puts back one change at a time, in the order that it was asked', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { registry } = harness({
      handlers: () => ({
        volume: {
          verify: () => {
            order.push('verify volume');
            return Promise.resolve('as-left');
          },
          undo: async () => {
            order.push('undo volume');
            await first;
            order.push('volume done');
          },
        },
        'note-added': {
          verify: () => {
            order.push('verify note');
            return Promise.resolve('as-left');
          },
          undo: () => {
            order.push('undo note');
            return Promise.resolve();
          },
        },
      }),
    });
    registry.record({ kind: 'volume', data: VOLUME });
    registry.record({ kind: 'note-added', data: { noteId: 'n1' } });
    const one = registry.undo('r1');
    const two = registry.undo('r2');
    await vi.waitFor(() => expect(order).toEqual(['verify volume', 'undo volume']));
    release();
    await Promise.all([one, two]);
    expect(order).toEqual([
      'verify volume',
      'undo volume',
      'volume done',
      'verify note',
      'undo note',
    ]);
  });

  it('forgets a private change whose undo waits for its turn or is under way when the session ends, as soon as that undo is over, however it ends', async () => {
    const note = {
      verify: vi.fn<VerifyFn>(() => Promise.resolve('as-left')),
      undo: vi.fn<UndoFn>(() => Promise.resolve()),
    };
    const { registry, volume, state, stop } = harness({
      handlers: (base) => ({ ...base, 'note-added': note }),
    });
    registry.record({ kind: 'note-added', data: { noteId: 'public' } });
    state.isPrivate = true;
    registry.record({ kind: 'volume', data: VOLUME });
    registry.record({ kind: 'note-added', data: { noteId: 'private' } });
    state.isPrivate = false;
    let release: (verdict: Verdict) => void = () => undefined;
    volume.verify.mockImplementationOnce(
      () =>
        new Promise<Verdict>((resolve) => {
          release = resolve;
        }),
    );
    const running = registry.undo('r2');
    const waiting = registry.undo('r3');
    await vi.waitFor(() => expect(volume.verify).toHaveBeenCalled());

    // The private session ends while the one is looked at and the other waits: neither is taken from under the undo, and both are to go.
    registry.forgetPrivate();
    expect(registry.list().map((view) => [view.id, view.state])).toEqual([
      ['r3', 'undoing'],
      ['r2', 'undoing'],
      ['r1', 'ready'],
    ]);
    stop.trigger('esc');
    release('as-left');
    expect(await running).toMatchObject({ ok: false, reason: 'stopped' });
    expect(await waiting).toMatchObject({ ok: false, reason: 'stopped' });

    // Neither stays on the list, and nothing of it can be asked for again; a change that was not private is as it was.
    expect(registry.list().map((view) => view.id)).toEqual(['r1']);
    expect(await registry.undo('r3')).toMatchObject({ ok: false, reason: 'unknown' });
    expect(note.undo).not.toHaveBeenCalled();
  });

  it('forgets a private change that is put back after its session has ended: it is not left on the list as undone', async () => {
    const { registry, volume, state } = harness();
    state.isPrivate = true;
    registry.record({ kind: 'volume', data: VOLUME });
    state.isPrivate = false;
    let release: () => void = () => undefined;
    volume.undo.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const running = registry.undo('r1');
    await vi.waitFor(() => expect(volume.undo).toHaveBeenCalled());
    registry.forgetPrivate();
    release();

    expect(await running).toMatchObject({ ok: true });
    expect(registry.list()).toEqual([]);
  });

  it('leaves a change that is not private on the list when an undo of it is under way as the session ends', async () => {
    const { registry, volume } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    let release: () => void = () => undefined;
    volume.undo.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const running = registry.undo('r1');
    await vi.waitFor(() => expect(volume.undo).toHaveBeenCalled());
    registry.forgetPrivate();
    release();

    expect(await running).toMatchObject({ ok: true });
    expect(registry.list().map((view) => [view.id, view.state])).toEqual([['r1', 'undone']]);
  });

  it('says that the same change is not put back twice at once', async () => {
    const { registry, volume } = harness();
    registry.record({ kind: 'volume', data: VOLUME });
    let release: () => void = () => undefined;
    volume.undo.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = registry.undo('r1');
    await vi.waitFor(() => expect(volume.undo).toHaveBeenCalled());
    expect(await registry.undo('r1')).toMatchObject({ ok: false, reason: 'busy' });
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(volume.undo).toHaveBeenCalledTimes(1);
  });

  it('knows no change that is not on its list', async () => {
    const { registry } = harness();
    expect(await registry.undo('nope')).toMatchObject({
      ok: false,
      reason: 'unknown',
      message: 'That change is not on the list any more.',
    });
  });

  it('keeps the words of a private session out of the log', async () => {
    const { registry, records, state } = harness();
    state.isPrivate = true;
    registry.record({ kind: 'volume', data: VOLUME });
    await registry.undo('r1');
    expect(records).toEqual([
      { type: 'system', actor: 'undo', kind: 'system.volume' },
      { type: 'result', actor: 'undo', kind: 'system.volume', outcome: 'ok', durationMs: 0 },
    ]);
  });

  it('tells its listeners at every change, and a listener that throws changes nothing', async () => {
    const { registry, changes } = harness();
    registry.onChange(() => {
      throw new Error('a listener that fails');
    });
    registry.record({ kind: 'volume', data: VOLUME });
    await registry.undo('r1');
    registry.clear();
    expect(changes.length).toBeGreaterThanOrEqual(4);
    expect(changes.at(-1)).toBe(0);
  });
});

describe('putting back everything that a task changed', () => {
  it('goes from the last change to the first, goes past one that cannot be put back, and leaves other tasks alone', async () => {
    const order: string[] = [];
    const { registry, stop } = harness({
      handlers: () => ({
        'note-added': {
          verify: (data) => {
            order.push(`verify ${data.noteId}`);
            return Promise.resolve(data.noteId === 'n2' ? 'changed' : 'as-left');
          },
          undo: (data) => {
            order.push(`undo ${data.noteId}`);
            return Promise.resolve();
          },
        },
      }),
    });
    registry.record({ kind: 'note-added', data: { noteId: 'n1' }, taskId: 'run-1' });
    registry.record({ kind: 'note-added', data: { noteId: 'n2' }, taskId: 'run-1' });
    registry.record({ kind: 'note-added', data: { noteId: 'n3' }, taskId: 'run-1' });
    registry.record({ kind: 'note-added', data: { noteId: 'other' }, taskId: 'run-2' });
    const results = await registry.undoTask('run-1');
    expect(results.map((result) => (result.ok ? 'ok' : result.reason))).toEqual([
      'ok',
      'stale',
      'ok',
    ]);
    expect(order).toEqual(['verify n3', 'undo n3', 'verify n2', 'verify n1', 'undo n1']);
    expect(registry.list().find((view) => view.taskId === 'run-2')?.state).toBe('ready');
    // The stop no longer holds on to the task when all of it is done.
    expect(stop.pending).toBe(0);
  });

  it('can be told to stop at the first change that cannot be put back', async () => {
    const { registry } = harness({
      handlers: () => ({
        'note-added': {
          verify: (data) => Promise.resolve(data.noteId === 'n2' ? 'changed' : 'as-left'),
          undo: () => Promise.resolve(),
        },
      }),
    });
    for (const noteId of ['n1', 'n2', 'n3']) {
      registry.record({ kind: 'note-added', data: { noteId }, taskId: 'run-1' });
    }
    const results = await registry.undoTask('run-1', { stopAtRefusal: true });
    expect(results.map((result) => (result.ok ? 'ok' : result.reason))).toEqual(['ok', 'stale']);
    expect(registry.list().find((view) => view.id === 'r1')?.state).toBe('ready');
  });

  it('forgets what a task changed when asked to', () => {
    const { registry } = harness();
    registry.record({ kind: 'volume', data: VOLUME, taskId: 'a' });
    registry.record({ kind: 'volume', data: VOLUME, taskId: 'b' });
    registry.forgetTask('a');
    expect(registry.list().map((view) => view.taskId)).toEqual(['b']);
  });

  it('counts what the bees of a task changed as the task’s own, from the last change to the first, and leaves a task whose id only begins alike', async () => {
    const order: string[] = [];
    const { registry } = harness({
      handlers: () => ({
        'note-added': {
          verify: () => Promise.resolve('as-left'),
          undo: (data) => {
            order.push(data.noteId);
            return Promise.resolve();
          },
        },
      }),
    });
    registry.record({ kind: 'note-added', data: { noteId: 'queen' }, taskId: 'run-1' });
    registry.record({ kind: 'note-added', data: { noteId: 'bee' }, taskId: 'run-1/worker-1' });
    registry.record({ kind: 'note-added', data: { noteId: 'near' }, taskId: 'run-10' });
    registry.record({
      kind: 'note-added',
      data: { noteId: 'near-bee' },
      taskId: 'run-10/worker-1',
    });
    const results = await registry.undoTask('run-1');
    expect(results.map((result) => result.ok)).toEqual([true, true]);
    expect(order).toEqual(['bee', 'queen']);
    expect(
      registry
        .list()
        .filter((view) => view.state === 'ready')
        .map((view) => view.taskId),
    ).toEqual(['run-10/worker-1', 'run-10']);
  });

  it('forgets what the bees of a task changed with the task, and what one bee changed does not take the task’s own with it', () => {
    const { registry } = harness();
    registry.record({ kind: 'volume', data: VOLUME, taskId: 'a' });
    registry.record({ kind: 'volume', data: VOLUME, taskId: 'a/worker-1' });
    registry.record({ kind: 'volume', data: VOLUME, taskId: 'ab' });
    registry.forgetTask('a/worker-1');
    expect(registry.list().map((view) => view.taskId)).toEqual(['ab', 'a']);
    registry.record({ kind: 'volume', data: VOLUME, taskId: 'a/worker-2' });
    registry.forgetTask('a');
    expect(registry.list().map((view) => view.taskId)).toEqual(['ab']);
  });
});
