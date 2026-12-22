/**
 * A task that began in a private session stays private when the session is over (c-cor 045824 F1): what it does to files is never written to the disk, and once no private session is on it may
 * not look at or change files at all, since whatever it changed then would be written down as the change of no session.
 */
import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { createHiveTools } from '@main/hive/tools/compose';
import type { RunEvent } from '@main/ai/fallback';
import { createFakeServices, NOW } from '../../../commands/helpers';
import { changesDeps, changesWorld, DAY, KB } from '../support/changesHarness';
import { FakeOps } from '../support/fakeOps';
import { DOWNLOADS, fakeSearchPort } from '../support/fakeSearchPort';
import { memoryStorage } from '../support/memoryJournal';
import { buildQueen, call, done, text, type QueenHarnessOptions } from '../support/queenHarness';

const SORT = { folder: 'downloads', strategy: 'kind' };

/** The Queen over the real engine and a disk in memory; `onRequest` runs as the model is asked (with the number of the request), before what it answers is done. */
function world(onRequest: (request: number, session: { on: boolean; end: () => void }) => void) {
  const ops = new FakeOps();
  ops.file(`${DOWNLOADS}\\secret plan.pdf`, KB, NOW.getTime() - 2 * DAY);
  ops.file(`${DOWNLOADS}\\photo.png`, KB, NOW.getTime() - 2 * DAY);
  const privacy = { on: true };
  const storage = memoryStorage();
  const settings = SettingsSchema.parse({
    ai: { agentEnabled: true },
    tools: { fileChanges: true },
  });
  let counter = 0;
  const hive = createHiveTools({
    files: fakeSearchPort().port,
    settings: () => settings,
    changes: changesDeps({
      ops,
      storage: storage.storage,
      isPrivate: () => privacy.on,
      now: () => NOW.getTime(),
      newId: () => {
        counter += 1;
        return `p${String(counter)}`;
      },
    }),
  });
  const session = {
    get on() {
      return privacy.on;
    },
    set on(value: boolean) {
      privacy.on = value;
    },
    end: () => {
      privacy.on = false;
      hive.endPrivateSession();
    },
  };
  const script: RunEvent[][] = [
    [call('plan_organize_files', SORT, 'a'), done],
    [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
    [text('Done.'), done],
  ];
  let asked = 0;
  const options: QueenHarnessOptions = {
    settingsValue: settings,
    families: [hive.family],
    services: createFakeServices([], { tools: hive.services }),
    get isPrivate() {
      return privacy.on;
    },
    get turns() {
      asked += 1;
      onRequest(asked, session);
      return script;
    },
  };
  const built = buildQueen(options);
  const told = (request: number): string =>
    String(
      built.requests[request]?.messages.filter((message) => message.role === 'tool').at(-1)
        ?.content,
    );
  return { ...built, ops, storage, hive, told };
}

describe('the file tools of a private task, after its private session has ended', () => {
  it('make no plan and change nothing, however late the model comes to them, and nothing is written', async () => {
    const built = world((request, session) => {
      if (request === 1) session.end();
    });
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    expect(built.told(1)).toContain('The private session ended');
    expect(built.told(1)).not.toContain('secret plan.pdf');
    expect(built.told(2)).toContain('There is no such plan');
    expect(built.ops.log).toEqual([]);
    expect(built.storage.state.file.batches).toEqual([]);
    expect(built.storage.state.flushes).toBe(0);
  });

  it('lose a plan made while the session was on, so that nothing can be done with it after', async () => {
    const built = world((request, session) => {
      if (request === 2) session.end();
    });
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    expect(built.told(1)).toContain('Plan id: p1.');
    expect(built.told(2)).toContain('There is no such plan');
    expect(built.ops.log).toEqual([]);
    expect(built.storage.state.file.batches).toEqual([]);
  });

  it('keep what they change in memory only when a later private session is on, and write nothing', async () => {
    const built = world((request, session) => {
      if (request === 1) {
        session.end();
        session.on = true;
      }
    });
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    expect(built.ops.has(`${DOWNLOADS}\\Documents\\secret plan.pdf`)).toBe(true);
    expect(built.storage.state.file.batches).toEqual([]);
    expect(built.storage.state.flushes).toBe(0);
    expect(built.hive.services.changes?.lastChange()).toMatchObject({ files: 2 });
  });
});

describe('the engine, asked by a private task', () => {
  const task = { privateTask: true } as const;

  it('refuses to plan and to apply once no private session is on', async () => {
    const made = changesWorld();
    made.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW.getTime() - DAY);
    expect(
      await made.changes.plan({ folder: 'downloads', strategy: 'kind' }, 't', made.signal, task),
    ).toEqual({ ok: false, reason: 'session-ended' });
    expect(
      await made.changes.planRename(
        {
          folder: 'downloads',
          selection: { kinds: [], extensions: [], words: [] },
          steps: [{ op: 'case', to: 'upper' }],
        },
        't',
        made.signal,
        task,
      ),
    ).toEqual({ ok: false, reason: 'session-ended' });
    const planned = await made.changes.plan(
      { folder: 'downloads', strategy: 'kind' },
      't',
      made.signal,
    );
    if (!planned.ok) throw new Error(planned.reason);
    expect(await made.changes.apply(planned.plan.id, 't', made.signal, task)).toEqual({
      ok: false,
      reason: 'session-ended',
    });
    expect(made.ops.log).toEqual([]);
    // The plan is not used up by the refusal: a task that is not private may still do it.
    expect(await made.changes.apply(planned.plan.id, 't', made.signal)).toMatchObject({ ok: true });
  });

  it('plans and applies while a private session is on, and keeps the record in memory', async () => {
    const made = changesWorld();
    made.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW.getTime() - DAY);
    made.privateSession.on = true;
    const planned = await made.changes.plan(
      { folder: 'downloads', strategy: 'kind' },
      't',
      made.signal,
      task,
    );
    if (!planned.ok) throw new Error(planned.reason);
    expect(await made.changes.apply(planned.plan.id, 't', made.signal, task)).toMatchObject({
      ok: true,
      moved: 1,
    });
    expect(made.storage.state.file.batches).toEqual([]);
  });
});
