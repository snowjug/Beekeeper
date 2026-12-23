/**
 * GU-18 end to end, with the real gate, the real executor, the real commands and the real register: a step of a tool that changes something that can be put back is asked about
 * with the words that say so, leaves its receipt when it was done, and is put back by the register, in a world that keeps what the commands do to it.
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { GuardianSchema, type GuardianSettings } from '@shared/guardian/policy';
import type { ToolCall } from '@main/ai/chat';
import { allCommands } from '@main/commands';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { RollbackRegistry } from '@main/guardian/rollback';
import { EmergencyStop } from '@main/guardian/stop';
import { createToolRunner } from '@main/hive/tools/executor';
import { COMMAND_TOOLS } from '@main/hive/tools/commandTools';
import { Toolbox } from '@main/hive/tools/toolbox';
import { defineTool, type ToolUndo } from '@main/hive/tools/types';
import { createUndoHandlers } from '@main/services/undoHandlers';
import { FakeApprovals } from '../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../guardian/support';
import { createFakeLogger, NOW } from '../../commands/helpers';
import { createWorld } from '../../../support/undoWorld';

const UNDO = 'You can undo this afterwards in Settings > Guardian.';

function setup(
  options: {
    guardian?: Partial<GuardianSettings>;
    withRegister?: boolean;
    tools?: Toolbox;
    privateMode?: () => boolean;
  } = {},
) {
  const storage = new MemoryAuditStorage();
  const audit = new AuditLog({ storage, now: () => NOW.getTime() });
  const stop = new EmergencyStop();
  const approvals = new FakeApprovals();
  const answers: Array<'approved' | 'declined'> = [];
  approvals.onAsk = (asked) => asked.answer(answers.shift() ?? 'approved');
  const state = { settings: GuardianSchema.parse(options.guardian ?? {}) };
  const guardian = new Guardian({
    settings: () => state.settings,
    audit,
    stop,
    approvals,
    privateMode: options.privateMode ?? (() => false),
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const world = createWorld(allCommands);
  const logger = createFakeLogger();
  let counter = 0;
  const registry = new RollbackRegistry({
    handlers: () =>
      createUndoHandlers(
        () => world.services,
        () => state.settings.readOnly,
      ),
    audit: () => audit,
    readOnly: () => state.settings.readOnly,
    protectedPaths: () => [],
    isPrivate: options.privateMode ?? (() => false),
    stop,
    now: () => NOW.getTime(),
    newId: () => `undo-${(counter += 1)}`,
    logger,
  });
  const run = createToolRunner({
    toolbox: options.tools ?? new Toolbox(COMMAND_TOOLS),
    modules: allCommands,
    services: () => world.services,
    settings: () => ({
      units: 'metric',
      weatherLocation: { mode: 'auto', city: '' },
      aiConfigured: false,
    }),
    readOnly: () => state.settings.readOnly,
    turns: () => [],
    logger,
    newId: () => `id-${(counter += 1)}`,
    now: () => NOW,
    ...(options.withRegister === false ? {} : { rollback: registry }),
  });
  const task = guardian.beginTask({ taskId: 'task-1', actor: 'queen' });
  const call = (name: string, args: unknown): ToolCall => ({
    id: `call-${(counter += 1)}`,
    name,
    arguments: JSON.stringify(args),
  });
  return { run, task, call, approvals, answers, registry, world, state, audit, logger, stop };
}

describe('a step of a tool that can be put back', () => {
  it('is asked about with the words that say so, is done, and is put back by the register', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    const outcome = await run(call('set_volume', { action: 'set', percent: 20 }), task);

    expect(outcome.status).toBe('done');
    expect(approvals.asked[0]?.prompt.detail).toContain(UNDO);
    expect(world.state.volume).toEqual({ percent: 20, muted: false });
    expect(registry.list()).toMatchObject([
      {
        kind: 'volume',
        label: 'The volume was changed from 40% to 20%',
        taskId: 'task-1',
        state: 'ready',
      },
    ]);

    const [entry] = registry.list();
    const undone = await registry.undo(entry?.id ?? '');
    expect(undone).toMatchObject({ ok: true, said: 'The volume was put back to 40%' });
    expect(world.state.volume).toEqual({ percent: 40, muted: false });
  });

  it('puts back what the volume was as the step began, though the user changed it while the question waited', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    approvals.onAsk = (asked) => {
      world.state.volume = { percent: 60, muted: false };
      asked.answer('approved');
    };

    await run(call('set_volume', { action: 'set', percent: 30 }), task);

    const [entry] = registry.list();
    expect(entry?.label).toBe('The volume was changed from 60% to 30%');
    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: true });
    expect(world.state.volume.percent).toBe(60);
  });

  // c-cor 032112 F1: the receipt read the volume after the step, and could take what a later task made of it for this step's change.
  it('puts back only what the step’s own call left, though the volume was changed before the receipt was made', async () => {
    const { run, task, call, registry, world } = setup();
    world.spies.setVolume.mockImplementationOnce((percent: number) => {
      // Another task, or the user, changes it before the receipt is made.
      world.state.volume = { percent: 80, muted: false };
      return Promise.resolve({ percent, muted: false });
    });

    await run(call('set_volume', { action: 'set', percent: 20 }), task);

    const [entry] = registry.list();
    expect(entry?.label).toBe('The volume was changed from 40% to 20%');
    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: false, reason: 'stale' });
    expect(world.state.volume.percent).toBe(80);
  });

  // A helper that is slow to answer kept a stopped task going until it did, up to its own time limit. What is read once the task was stopped may be of a later task, so nothing is kept of it.
  it('does not keep a stopped task waiting for the read behind a receipt, and keeps nothing that could be of a later change', async () => {
    const { run, task, call, registry, world, stop } = setup();
    // The call fails after it changed the volume, so what it left has to be read.
    world.spies.setVolume.mockImplementationOnce((percent: number) => {
      world.state.volume = { ...world.state.volume, percent };
      return Promise.reject(new Error('the mixer did not answer'));
    });
    let release: () => void = () => undefined;
    const read = world.spies.getVolume.getMockImplementation();
    let reads = 0;
    world.spies.getVolume.mockImplementation(() => {
      reads += 1;
      // Before the question, and as the step begins; the third is for the receipt.
      if (reads < 3 && read !== undefined) return read();
      return new Promise((resolve) => {
        release = () => resolve({ ...world.state.volume });
      });
    });
    const running = run(call('set_volume', { action: 'set', percent: 20 }), task);
    await vi.waitFor(() => expect(reads).toBe(3));

    stop.trigger('esc');
    await running;
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(registry.list()).toEqual([]);
  });

  it('leaves the thing alone when it was changed again since the step', async () => {
    const { run, task, call, registry, world } = setup();
    await run(call('set_volume', { action: 'set', percent: 20 }), task);
    world.state.volume = { percent: 75, muted: false };
    const [entry] = registry.list();
    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: false, reason: 'stale' });
    expect(world.state.volume.percent).toBe(75);
  });

  it('puts back a note that was added, only while it is the newest, and a timer that was set', async () => {
    const { run, task, call, registry, world } = setup();
    world.services.notes.add('first');
    await run(call('add_note', { text: 'buy milk' }), task);
    await run(call('start_timer', { seconds: 300 }), task);
    expect(world.state.notes.map((note) => note.text)).toEqual(['buy milk', 'first']);
    expect(world.state.timers).toHaveLength(1);
    expect(registry.list().map((view) => view.kind)).toEqual(['timer-started', 'note-added']);

    const results = await registry.undoTask('task-1');
    expect(results.map((result) => result.ok)).toEqual([true, true]);
    expect(world.state.notes.map((note) => note.text)).toEqual(['first']);
    expect(world.state.timers).toEqual([]);
  });

  it('puts back a note that was deleted, as a note with the same words', async () => {
    const { run, task, call, registry, world } = setup();
    world.services.notes.add('keep me');
    await run(call('delete_last_note', {}), task);
    expect(world.state.notes).toEqual([]);
    const [entry] = registry.list();
    expect(entry?.kind).toBe('note-removed');
    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: true });
    expect(world.state.notes.map((note) => note.text)).toEqual(['keep me']);
  });

  it('puts back the note that the step took away, and not the one that was the newest when it was asked about, when notes came in while the question waited', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    world.services.notes.add('original');
    approvals.onAsk = (asked) => {
      world.services.notes.add('middle');
      world.services.notes.add('actually deleted');
      asked.answer('approved');
    };

    expect((await run(call('delete_last_note', {}), task)).status).toBe('done');
    expect(world.state.notes.map((note) => note.text)).toEqual(['middle', 'original']);

    const [entry] = registry.list();
    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: true });
    expect(world.state.notes.map((note) => note.text)).toEqual([
      'actually deleted',
      'middle',
      'original',
    ]);
  });

  it('keeps a receipt for the note that went when one note came in while the question waited: the question promised that it can be undone', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    world.services.notes.add('original');
    approvals.onAsk = (asked) => {
      world.services.notes.add('newer');
      asked.answer('approved');
    };
    await run(call('delete_last_note', {}), task);
    expect(registry.list()).toMatchObject([{ kind: 'note-removed', state: 'ready' }]);
    const [entry] = registry.list();
    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: true });
    expect(world.state.notes.map((note) => note.text)).toEqual(['newer', 'original']);
  });

  it('leaves no receipt when the notes were all gone by the time the step ran', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    world.services.notes.add('original');
    approvals.onAsk = (asked) => {
      world.services.notes.clear();
      asked.answer('approved');
    };
    await run(call('delete_last_note', {}), task);
    expect(registry.list()).toEqual([]);
  });

  it('leaves no receipt for a step that was not asked about as one that can be undone, though a note came in while the question waited', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    approvals.onAsk = (asked) => {
      world.services.notes.add('came in meanwhile');
      asked.answer('approved');
    };
    expect((await run(call('delete_last_note', {}), task)).status).toBe('done');
    expect(approvals.asked[0]?.prompt.detail ?? '').not.toContain(UNDO);
    expect(world.state.notes).toEqual([]);
    expect(registry.list()).toEqual([]);
  });

  it('can be finished when a stop cut off the call that puts the volume back: what it left half way is taken for its own, and the second try finishes it', async () => {
    const { registry, world, stop } = setup();
    registry.record({
      kind: 'volume',
      data: { before: { percent: 65, muted: false }, after: { percent: 40, muted: true } },
    });
    world.state.volume = { percent: 40, muted: true };
    // A stop comes once the level is back, and the helper is ended before it unmutes.
    world.spies.restoreVolume.mockImplementationOnce((back) => {
      world.state.volume = { ...world.state.volume, percent: back.percent };
      stop.trigger('esc');
      return Promise.reject(new Error('aborted'));
    });
    const [entry] = registry.list();

    expect(await registry.undo(entry?.id ?? '')).toMatchObject({
      ok: false,
      reason: 'stopped',
      entry: { state: 'failed' },
    });
    expect(world.state.volume).toEqual({ percent: 65, muted: true });

    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: true });
    expect(world.state.volume).toEqual({ percent: 65, muted: false });
    expect(registry.list()[0]?.state).toBe('undone');
  });

  // c-docs 222911 F3, c-adv 192104 F6: without a try that was begun, a state half way back is the user's own.
  it('leaves a volume that only looks half way back, when no try was begun', async () => {
    const { registry, world } = setup();
    registry.record({
      kind: 'volume',
      data: { before: { percent: 65, muted: false }, after: { percent: 40, muted: true } },
    });
    world.state.volume = { percent: 65, muted: true };
    const [entry] = registry.list();

    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: false, reason: 'stale' });
    expect(world.state.volume).toEqual({ percent: 65, muted: true });
  });

  // c-cor 162212 F6: a try that changed nothing made a later, half-way-shaped change of the user's pass as its own.
  it('leaves the user’s own change after a try that failed before it changed anything', async () => {
    const { registry, world } = setup();
    registry.record({
      kind: 'volume',
      data: { before: { percent: 65, muted: false }, after: { percent: 40, muted: true } },
    });
    world.state.volume = { percent: 40, muted: true };
    world.spies.restoreVolume.mockRejectedValueOnce(new Error('the helper did not start'));
    const [entry] = registry.list();
    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: false, reason: 'failed' });

    world.state.volume = { percent: 65, muted: true };

    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: false, reason: 'stale' });
    expect(world.state.volume).toEqual({ percent: 65, muted: true });
  });

  it('puts back only the volume of the device that the step changed, and keeps nothing when the default device changed during the step', async () => {
    const { run, task, call, registry, world } = setup();
    world.state.volume = { percent: 40, muted: false, device: 'speakers' };
    await run(call('set_volume', { action: 'set', percent: 10 }), task);
    world.state.volume = { percent: 10, muted: false, device: 'headphones' };
    const [entry] = registry.list();

    expect(await registry.undo(entry?.id ?? '')).toMatchObject({ ok: false, reason: 'stale' });
    expect(world.spies.restoreVolume).not.toHaveBeenCalled();

    world.spies.setVolume.mockImplementationOnce((percent: number) => {
      world.state.volume = { percent, muted: false, device: 'speakers' };
      return Promise.resolve({ ...world.state.volume });
    });
    await run(call('set_volume', { action: 'set', percent: 70 }), task);
    expect(registry.list()).toHaveLength(1);
  });

  it('is refused by read-only mode when it came on while the volume was looked at, and nothing is put back', async () => {
    const { run, task, call, registry, world, state } = setup();
    await run(call('set_volume', { action: 'set', percent: 20 }), task);
    const [entry] = registry.list();
    const setBefore = world.spies.setVolume.mock.calls.length;
    const readBefore = world.spies.getVolume.mock.calls.length;
    let release: (value: { percent: number; muted: boolean }) => void = () => undefined;
    world.spies.getVolume.mockImplementationOnce(
      () =>
        new Promise<{ percent: number; muted: boolean }>((resolve) => {
          release = resolve;
        }),
    );

    const pending = registry.undo(entry?.id ?? '');
    await vi.waitFor(() =>
      expect(world.spies.getVolume.mock.calls.length).toBeGreaterThan(readBefore),
    );
    state.settings = { ...state.settings, readOnly: true };
    release({ percent: 20, muted: false });

    expect(await pending).toMatchObject({ ok: false, reason: 'read-only' });
    expect(world.state.volume).toEqual({ percent: 20, muted: false });
    expect(world.spies.setVolume.mock.calls.length).toBe(setBefore);
  });

  it('does not ask about a step that only reads, and keeps nothing of a step that changed nothing', async () => {
    const { run, task, call, approvals, registry } = setup();
    expect((await run(call('set_volume', { action: 'get' }), task)).status).toBe('done');
    // A look is not asked about, and it has no undo to promise.
    expect(approvals.asked).toHaveLength(0);
    // The volume is already 40: setting it to 40 changes nothing, so there is nothing to put back and no change is listed.
    expect((await run(call('set_volume', { action: 'set', percent: 40 }), task)).status).toBe(
      'done',
    );
    expect(registry.list()).toEqual([]);
  });

  it('keeps nothing of a step that the user said no to, or that Guardian refused', async () => {
    const { run, task, call, answers, registry, world, state } = setup();
    answers.push('declined');
    expect((await run(call('set_volume', { action: 'set', percent: 10 }), task)).status).toBe(
      'declined',
    );
    state.settings = GuardianSchema.parse({ readOnly: true });
    expect((await run(call('set_volume', { action: 'set', percent: 10 }), task)).status).toBe(
      'denied',
    );
    expect(registry.list()).toEqual([]);
    expect(world.state.volume.percent).toBe(40);
  });

  it('keeps nothing of a step that did not work and changed nothing, though it was asked about as one that can be undone', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    world.spies.setVolume.mockRejectedValue(new Error('the mixer is gone'));
    const outcome = await run(call('set_volume', { action: 'set', percent: 10 }), task);
    expect(outcome.status).toBe('failed');
    expect(approvals.asked[0]?.prompt.detail).toContain(UNDO);
    expect(registry.list()).toEqual([]);
  });

  it('keeps what a step changed before the command reported that it did not work, as what the state says it changed', async () => {
    const { run, task, call, registry, world } = setup();
    world.spies.setVolume.mockImplementation((percent: number) => {
      world.state.volume = { ...world.state.volume, percent };
      return Promise.reject(new Error('the mixer did not answer'));
    });
    const outcome = await run(call('set_volume', { action: 'set', percent: 10 }), task);
    expect(outcome.status).toBe('failed');
    expect(registry.list()).toMatchObject([
      { kind: 'volume', label: 'The volume was changed from 40% to 10%' },
    ]);
  });

  it('goes on when the receipt cannot be made: the step is done and nothing is kept', async () => {
    const before = vi.fn(() => Promise.resolve({ ok: true }));
    const receipt = vi.fn(() => Promise.reject(new Error('could not read it again')));
    const tool = defineTool({
      name: 'probe_note',
      description: 'A test tool that saves a note.',
      args: z.object({}).strict(),
      plan: () => ({
        ok: true,
        command: 'notes',
        slots: { action: 'add', text: 'probe' },
        gate: { kind: 'note.write', summary: 'Save a note' },
        undo: { before, receipt },
      }),
    });
    const { run, task, call, registry, world, logger } = setup({ tools: new Toolbox([tool]) });
    const outcome = await run(call('probe_note', {}), task);
    expect(outcome.status).toBe('done');
    expect(world.state.notes.map((note) => note.text)).toEqual(['probe']);
    expect(registry.list()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('is not said to be undoable when what it changes cannot be read, and goes on all the same', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    world.spies.getVolume.mockRejectedValue(new Error('no mixer'));
    const outcome = await run(call('set_volume', { action: 'set', percent: 20 }), task);
    expect(outcome.status).toBe('done');
    expect(approvals.asked[0]?.prompt.detail ?? '').not.toContain('undo');
    expect(registry.list()).toEqual([]);
  });

  it('is not said to be undoable on a display that has no brightness to put back', async () => {
    const { run, task, call, approvals, registry, world } = setup();
    world.state.brightness = null;
    await run(call('set_brightness', { action: 'set', percent: 10 }), task).catch(() => undefined);
    expect(approvals.asked[0]?.prompt.detail ?? '').not.toContain('undo');
    expect(registry.list()).toEqual([]);
  });

  it('reads nothing and keeps nothing without a register, and says nothing of undoing', async () => {
    const { run, task, call, approvals, registry, world } = setup({ withRegister: false });
    const outcome = await run(call('set_volume', { action: 'set', percent: 20 }), task);
    expect(outcome.status).toBe('done');
    expect(approvals.asked[0]?.prompt.detail ?? '').not.toContain('undo');
    expect(registry.list()).toEqual([]);
    // The volume was read once by nobody: the command itself does not ask the system for it.
    expect(world.spies.getVolume).not.toHaveBeenCalled();
  });

  it('keeps a step of a private session out of the list when the session ends', async () => {
    const privateNow = { on: true };
    const { run, task, call, registry } = setup({ privateMode: () => privateNow.on });
    await run(call('set_volume', { action: 'set', percent: 20 }), task);
    expect(registry.list()).toHaveLength(1);
    privateNow.on = false;
    registry.forgetPrivate();
    expect(registry.list()).toEqual([]);
  });

  it('keeps no receipt of a step that finishes after the private session that its task began in has ended: what it changed was to be forgotten with the session', async () => {
    const privateNow = { on: true };
    const { run, task, call, registry, world, audit } = setup({
      privateMode: () => privateNow.on,
    });
    world.services.notes.add('private words');
    // The session ends while the task is still under way, and the step finishes afterwards.
    privateNow.on = false;

    expect((await run(call('delete_last_note', {}), task)).status).toBe('done');

    expect(world.state.notes).toEqual([]);
    expect(registry.list()).toEqual([]);
    expect(JSON.stringify(audit.recent(100))).not.toContain('private words');
  });

  it('keeps no receipt of a step that began in a private session that has ended, though another private session is on when the question is answered', async () => {
    const session = { on: true };
    const { run, task, call, registry, world, approvals } = setup({
      privateMode: () => session.on,
    });
    world.services.notes.add('words of session A');
    // The user is asked in session A and answers in session B: A ends (what it kept is forgotten) and B begins while the question waits.
    approvals.onAsk = (asked) => {
      session.on = false;
      registry.forgetPrivate();
      session.on = true;
      asked.answer('approved');
    };

    expect((await run(call('delete_last_note', {}), task)).status).toBe('done');

    expect(world.state.notes).toEqual([]);
    expect(registry.list()).toEqual([]);

    // A step that begins in session B and ends in it is kept, and is forgotten when B ends: the refusal above is the generation, and not the mode.
    approvals.onAsk = (asked) => asked.answer('approved');
    world.services.notes.add('words of session B');
    expect((await run(call('delete_last_note', {}), task)).status).toBe('done');
    expect(registry.list()).toMatchObject([{ kind: 'note-removed', state: 'ready' }]);
    session.on = false;
    registry.forgetPrivate();
    expect(registry.list()).toEqual([]);
  });

  it('never lets a tool that has no undo claim one: the sentence is the tool\u2019s word and the kind has to be one that something puts back', async () => {
    const before = vi.fn(() => Promise.resolve({ ok: true }));
    const receipt = vi.fn(() => Promise.resolve(null));
    const undo: ToolUndo<{ ok: boolean }> = { before, receipt };
    const tool = defineTool({
      name: 'probe_note',
      description: 'A test tool that saves a note.',
      args: z.object({}).strict(),
      plan: () => ({
        ok: true,
        command: 'notes',
        slots: { action: 'add', text: 'probe' },
        gate: { kind: 'note.write', summary: 'Save a note' },
        undo,
      }),
    });
    const { run, task, call, approvals, registry } = setup({ tools: new Toolbox([tool]) });
    await run(call('probe_note', {}), task);
    // It read before, was asked about as undoable, and a receipt that cannot be made leaves nothing.
    expect(before).toHaveBeenCalledTimes(1);
    expect(receipt).toHaveBeenCalledTimes(1);
    expect(approvals.asked[0]?.prompt.detail).toContain(UNDO);
    expect(registry.list()).toEqual([]);
  });
});
