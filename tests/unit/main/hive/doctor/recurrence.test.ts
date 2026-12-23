/**
 * What the doctor remembers (DO-16): written when a task ends and not before, said when a kind of problem comes back on another day, and nothing of a private task or session,
 * of a switch that is off, or of what was forgotten meanwhile.
 */
import { describe, expect, it, vi } from 'vitest';
import { localDay } from '@shared/hive/doctor/history';
import { createHistoryStore } from '@main/doctor/historyStore';
import type { CloseOutcome } from '@main/hive/doctor/ports';
import { taskScope } from '@main/hive/doctor/proposals';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { createFakeLogger } from '../../commands/helpers';
import { queenWorld } from '../agents/support/queen';
import { asks, says, textOf } from '../agents/support/world';
import { FakeFiles } from '../extras/support/fakes';
import { GIB, machine, setup } from './support';

const DAY = 24 * 60 * 60_000;
const SAFE = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text, 'utf8'),
  decryptString: (sealed: Buffer) => sealed.toString('utf8'),
};
const signal = (): AbortSignal => new AbortController().signal;

function world() {
  const state = { on: true, private: false };
  const store = createHistoryStore({
    dir: 'unused',
    secret: SAFE,
    enabled: () => state.on,
    isPrivate: () => state.private,
    logger: createFakeLogger(),
    files: new FakeFiles(),
  });
  const s = setup(machine(), { history: store });
  /** A check of a task as the tools make it: what is said of it, and what is noted for its end. */
  const check = async (task: string, isPrivate: () => boolean = () => false): Promise<string> => {
    const result = await s.service.diagnose(taskScope(task), signal());
    if (!result.ok) throw new Error(result.reason);
    const told = s.service.recall(result.diagnosis, isPrivate() || state.private);
    s.service.noteSeen(taskScope(task), result.diagnosis, isPrivate);
    return told.findings.find((finding) => finding.rule === 'memory-full')?.summary ?? '';
  };
  const end = async (task: string): Promise<void> => {
    s.service.forget(taskScope(task));
    await store.idle();
  };
  const seen = () => store.view().value.seen;
  return { s, store, state, check, end, seen };
}

describe('what the doctor remembers', () => {
  it('is written when the task ends, and said when the same kind of problem is found on another day', async () => {
    const w = world();
    expect(await w.check('t1')).not.toContain('arlier check');
    expect(w.seen()).toEqual([]);
    await w.end('t1');
    expect(w.seen().map((entry) => entry.rule)).toContain('memory-full');

    w.s.clock.advance(DAY);
    expect(await w.check('t2')).toContain('An earlier check on another day of the last month');
    await w.end('t2');

    w.s.clock.advance(DAY);
    expect(await w.check('t3')).toContain('Earlier checks on 2 other days of the last month');
    // The health view of the settings says it too, and writes nothing.
    const looked = await w.s.service.look(signal());
    expect(looked.ok && looked.diagnosis.findings.map((f) => f.summary).join()).toContain(
      'Earlier checks on 2 other days',
    );
  });

  it('keeps nothing of a private task, or of a task that ends in a private session', async () => {
    const w = world();
    let secret = false;
    await w.check('t1', () => secret);
    secret = true;
    await w.end('t1');
    await w.check('t2');
    w.state.private = true;
    await w.end('t2');
    w.state.private = false;
    expect(w.seen()).toEqual([]);
  });

  it('writes nothing that was noted before the user forgot, or switched it off', async () => {
    const w = world();
    await w.check('t1');
    await w.store.forgetAll();
    await w.end('t1');
    await w.check('t2');
    w.state.on = false;
    w.store.modeChanged();
    w.state.on = true;
    w.store.modeChanged();
    await w.end('t2');
    expect(w.seen()).toEqual([]);

    w.state.on = false;
    await w.check('t3');
    await w.end('t3');
    expect(w.seen()).toEqual([]);
  });

  // ME-06: what is remembered of a fix is the closing of a program that was measured to help, and nothing else.
  it('remembers, when the task ends, a program whose closing was measured to help, and says it when the problem comes back', async () => {
    const w = world();
    await w.check('t1');
    const applied = await w.s.service.apply(taskScope('t1'), 'f1', {
      signal: signal(),
      isPrivate: () => false,
    });
    expect(applied).toMatchObject({ ok: true, fix: { verify: { outcome: 'improved' } } });
    expect(w.store.view().value.helped).toEqual([]);
    await w.end('t1');
    expect(w.store.view().value.helped).toEqual([
      {
        rule: 'memory-full',
        kind: 'close-app',
        program: 'chrome',
        day: localDay(w.s.clock.read()),
      },
    ]);

    // It runs again the next day, and so does the problem.
    w.s.world.world = machine();
    w.s.clock.advance(DAY);
    expect(await w.check('t2')).toContain(
      'Before, it got better after chrome was closed (yesterday).',
    );
  });

  it('remembers no fix of a private task, none that changed nothing, and none whose privacy it was not told', async () => {
    const w = world();
    const apply = async (task: string, isPrivate?: () => boolean): Promise<void> => {
      w.s.world.world = machine();
      await w.check(task);
      const result = await w.s.service.apply(taskScope(task), 'f1', {
        signal: signal(),
        ...(isPrivate === undefined ? {} : { isPrivate }),
      });
      expect(result.ok).toBe(true);
      await w.end(task);
    };
    await apply('t1', () => true);
    await apply('t2');
    // The program ends, and the memory is not given back.
    w.s.world.closeBehaviour = (request) => {
      w.s.world.world = {
        ...w.s.world.world,
        baseBytes: w.s.world.world.baseBytes + 9.8 * GIB,
        programs: w.s.world.world.programs.filter((one) => one.name !== request.name),
      };
      return Promise.resolve<CloseOutcome>({ status: 'closed' });
    };
    await apply('t3', () => false);
    expect(w.store.view().value.helped).toEqual([]);
  });

  it('is noted by the checks of a task, and said to its model, only outside a private session', async () => {
    const w = world();
    const run = async (isPrivate: boolean): Promise<string> => {
      const built = queenWorld({
        turns: [asks('check_pc', {}), says('Done.')],
        isPrivate,
        families: [createDoctorTools({ service: w.s.service, enabled: () => true })],
      });
      const view = await built.say('why is my pc slow');
      await w.end(view.id);
      return built.requests.at(-1)?.messages.map(textOf).join('\n') ?? '';
    };
    await run(true);
    expect(w.seen()).toEqual([]);
    await run(false);
    w.s.clock.advance(DAY);
    expect(await run(false)).toContain('An earlier check on another day');
    expect(await run(true)).not.toContain('An earlier check');
  });

  // Security gate 2026-12-22: the Queen's task stays public when a private session opens and closes while the doctor is at work, so the doctor itself keeps the request private from then on.
  it('keeps and saves nothing of a request during which a private session came and went while a program was closing', async () => {
    const w = world();
    const save = vi.fn(() => Promise.resolve<string | null>('report.md'));
    const made = createDoctorTools({
      service: w.s.service,
      enabled: () => true,
      privateNow: () => w.state.private,
      reports: { folder: () => 'C:\\Users\\ana\\Documents\\Beekeeper\\Reports', save },
    });
    const built = queenWorld({
      turns: [
        asks('check_pc', {}),
        asks('apply_fix', { fix: 'f1' }),
        asks('save_report', {}),
        says('Done.'),
      ],
      families: [made],
    });
    w.s.world.closeBehaviour = (request) => {
      // As the app tells the doctor of a session that begins.
      w.state.private = true;
      w.s.service.privateBegan();
      w.state.private = false;
      w.s.world.world = {
        ...w.s.world.world,
        programs: w.s.world.world.programs.filter((one) => one.name !== request.name),
      };
      return Promise.resolve<CloseOutcome>({ status: 'closed' });
    };
    const view = await built.say('my pc is slow, check it, fix it and save a report');
    await w.end(view.id);

    expect(w.s.world.closes).toHaveLength(1);
    expect(save).not.toHaveBeenCalled();
    expect(w.seen()).toEqual([]);
    expect(w.store.view().value.helped).toEqual([]);
  });

  // c-adv 100525 F8: a task that waits over midnight.
  it('dates what a check saw by the check, and not by when its task ended', async () => {
    const w = world();
    w.s.clock.now = new Date(2026, 11, 21, 23, 59).getTime();
    const day = localDay(w.s.clock.read());
    await w.check('t1');
    w.s.clock.advance(120_000);
    await w.end('t1');
    expect(w.seen()).toContainEqual({ rule: 'memory-full', day });
  });

  // c-adv 100525 F4, c-cor 094732 F3, c-wire 095747 F3.
  it('takes what is older than it is kept out of the file when it is used, also with nothing new to note', async () => {
    const w = world();
    await w.check('t1');
    await w.end('t1');
    w.s.clock.advance(91 * DAY);
    w.s.world.world.baseBytes = 0;
    await w.s.service.look(signal());
    await w.store.idle();
    expect(w.seen()).toEqual([]);
  });

  // c-adv 100525 F2, F3: the words were copied into the task's conversation and into a report.
  it('forgets what was told out of it, and takes it out of a report, once it is forgotten', async () => {
    const w = world();
    await w.check('t1');
    await w.end('t1');
    w.s.clock.advance(DAY);

    const scope = taskScope('t2');
    const forgetting = w.s.service.forgettingFor(scope);
    const found = await w.s.service.diagnose(scope, signal());
    if (!found.ok) throw new Error(found.reason);
    const { diagnosis, changed } = w.s.service.withMemory(found.diagnosis, true, false);
    if (changed === undefined) throw new Error('nothing was said out of the memory');
    w.s.service.noteCheck(scope, {
      subject: 'pc',
      topic: '',
      at: diagnosis.takenAt,
      diagnosis,
      memory: { changed, plain: found.diagnosis },
    });
    const over = forgetting();
    const snapshot = w.s.service.snapshotOf(scope);
    expect(JSON.stringify(snapshot.content)).toContain('An earlier check');
    expect([over(), snapshot.stands()]).toEqual([false, true]);

    await w.store.forgetAll();

    expect([over(), snapshot.stands()]).toEqual([true, false]);
    expect(JSON.stringify(w.s.service.reportOf(scope))).not.toContain('arlier check');
    expect(w.s.service.reportOf(scope).checks).toHaveLength(1);
  });

  it('lets a report stand only while the doctor is as it was and nothing in it is over', async () => {
    const w = world();
    const scope = taskScope('t1');
    const found = await w.s.service.diagnose(scope, signal());
    if (!found.ok) throw new Error(found.reason);
    w.s.service.noteCheck(scope, {
      subject: 'pc',
      topic: '',
      at: found.diagnosis.takenAt,
      diagnosis: found.diagnosis,
    });
    const first = w.s.service.snapshotOf(scope);
    w.s.clock.advance(31 * 60_000);
    expect(first.stands()).toBe(false);

    w.s.service.noteCheck(scope, {
      subject: 'pc',
      topic: '',
      at: w.s.clock.read(),
      diagnosis: found.diagnosis,
    });
    const second = w.s.service.snapshotOf(scope);
    expect(second.stands()).toBe(true);
    w.s.service.revoke();
    expect(second.stands()).toBe(false);
    expect(w.s.service.reportOf(scope).checks).toEqual([]);
  });
});
