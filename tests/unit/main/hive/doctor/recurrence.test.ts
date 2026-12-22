/**
 * What the doctor remembers (DO-16): written when a task ends and not before, said when a kind of problem comes back on another day, and nothing of a private task or session,
 * of a switch that is off, or of what was forgotten meanwhile.
 */
import { describe, expect, it } from 'vitest';
import { createHistoryStore } from '@main/doctor/historyStore';
import { taskScope } from '@main/hive/doctor/proposals';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { createFakeLogger } from '../../commands/helpers';
import { queenWorld } from '../agents/support/queen';
import { asks, says, textOf } from '../agents/support/world';
import { FakeFiles } from '../extras/support/fakes';
import { machine, setup } from './support';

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
});
