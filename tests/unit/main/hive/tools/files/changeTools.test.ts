import { describe, expect, it } from 'vitest';
import type { Card, StatusCard, TextCard } from '@shared/cards';
import { GateRequestSchema } from '@shared/guardian/policy';
import { EVERY_FILE } from '@shared/hive/tools/fileRename';
import { SettingsSchema } from '@shared/settings';
import { createHiveTools } from '@main/hive/tools/compose';
import { createFileChangeTools } from '@main/hive/tools/files/changeTools';
import { planLines, renameLines } from '@main/hive/tools/files/changes/present';
import type { FilePlan } from '@main/hive/tools/files/changes/types';
import { toolDefinition, type HiveTool, type ToolPlan } from '@main/hive/tools/types';
import type { FileChangesService } from '@main/hive/tools/services';
import { createFakeServices, NOW, runContext } from '../../../commands/helpers';
import { changesDeps, DAY, KB } from '../support/changesHarness';
import { FakeOps } from '../support/fakeOps';
import { windowsMoves } from '../support/windowsMoves';
import {
  fakeChanges,
  RENAME_PLAN,
  SAMPLE_PLAN,
  type FakeChangesOptions,
} from '../support/fakeChanges';
import { DOCUMENTS, DOWNLOADS, fakeSearchPort } from '../support/fakeSearchPort';
import { buildQueen, call, done, text, type QueenHarnessOptions } from '../support/queenHarness';

const gateOf = (planned: ToolPlan) => {
  if (!planned.ok) throw new Error(planned.message);
  return planned.gate;
};

/** The tools over a service that holds the plans that a test gives it, by the owner that made them. */
function toolsOver(stored: Record<string, FilePlan> = {}) {
  const service = {
    peek: (id: string, owner: string) => stored[`${owner}:${id}`] ?? null,
  } as unknown as FileChangesService;
  const built = createFileChangeTools(service, () => [DOCUMENTS, DOWNLOADS]);
  const byName = (name: string): HiveTool => {
    const tool = built.tools.find((candidate) => candidate.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool;
  };
  const plan = (name: string, args: unknown, taskId = 'task-1'): ToolPlan => {
    const tool = byName(name);
    return tool.plan(tool.args.parse(args), { now: NOW, taskId });
  };
  return { built, byName, plan };
}

describe('the tools that sort and rename files', () => {
  it('are three: two that plan and one that applies', () => {
    const { built } = toolsOver();
    expect(built.tools.map((tool) => tool.name)).toEqual([
      'plan_organize_files',
      'plan_rename_files',
      'apply_file_plan',
    ]);
    expect(built.modules.map((module) => [module.id, module.number])).toEqual([
      ['tools-plan-organize-files', 121],
      ['tools-plan-rename-files', 122],
      ['tools-apply-file-plan', 123],
    ]);
  });

  it('take the folder from the folders of the user, a way of sorting from a closed set, and steps that a schema holds', () => {
    const { byName } = toolsOver();
    const organize = byName('plan_organize_files');
    expect(organize.args.safeParse({ folder: 'downloads', strategy: 'kind' }).success).toBe(true);
    for (const bad of [
      { folder: 'downloads' },
      { strategy: 'kind' },
      { folder: 'C:\\Windows', strategy: 'kind' },
      { folder: 'downloads', strategy: 'by-size' },
      { folder: 'downloads', strategy: 'kind', recursive: true },
    ]) {
      expect(organize.args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const rename = byName('plan_rename_files');
    const selection = { kinds: ['image'], extensions: [], words: [] };
    const steps = [{ op: 'replace', find: 'IMG', with: 'Holiday' }];
    expect(rename.args.safeParse({ folder: 'pictures', selection, steps }).success).toBe(true);
    for (const bad of [
      { folder: 'pictures', selection, steps: [] },
      { folder: 'pictures', selection, steps: [{ op: 'regex', find: '.*', with: '' }] },
      { folder: 'pictures', selection, steps: [{ op: 'prefix', text: 'a/b' }] },
      { folder: 'pictures', selection, steps: [{ op: 'prefix', text: 'a\u200b' }] },
      { folder: 'C:\\', selection, steps },
      { folder: 'pictures', steps },
      { folder: 'pictures', selection, steps, extra: 1 },
    ]) {
      expect(rename.args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const apply = byName('apply_file_plan');
    expect(apply.args.safeParse({ planId: 'plan-1' }).success).toBe(true);
    for (const bad of [
      {},
      { planId: '' },
      { planId: 'a'.repeat(101) },
      { planId: 1 },
      { planId: 'plan-1', force: true },
    ]) {
      expect(apply.args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('are described to a model as a plan that changes nothing and a doing that asks the user first', () => {
    const { byName } = toolsOver();
    const organize = toolDefinition(byName('plan_organize_files'));
    expect(organize.description).toContain('It changes nothing');
    expect(organize.description).toContain('apply_file_plan');
    expect(Object.keys(organize.parameters['properties'] ?? {}).sort()).toEqual([
      'folder',
      'strategy',
    ]);
    const apply = toolDefinition(byName('apply_file_plan'));
    expect(apply.description).toContain('The user is asked first');
    expect(apply.description).toContain('never replaces or deletes');
  });

  it('ask Guardian to look at the files of the folder to plan, in words that the code wrote, and log fixed words', () => {
    const { plan } = toolsOver();
    const sorting = gateOf(plan('plan_organize_files', { folder: 'downloads', strategy: 'kind' }));
    expect(GateRequestSchema.safeParse(sorting).success).toBe(true);
    expect(sorting).toEqual({
      kind: 'file.list',
      summary: 'Look at the files of downloads to plan sorting them by kind of file',
      audit: 'Plan the sorting of a folder',
      target: { path: DOWNLOADS },
    });
    const renaming = gateOf(
      plan('plan_rename_files', {
        folder: 'documents',
        selection: { kinds: [], extensions: ['pdf'], words: [] },
        steps: [
          { op: 'prefix', text: '2026-' },
          { op: 'case', to: 'lower' },
        ],
      }),
    );
    expect(GateRequestSchema.safeParse(renaming).success).toBe(true);
    expect(renaming).toMatchObject({
      kind: 'file.list',
      audit: 'Plan the renaming of files',
      target: { path: DOCUMENTS },
    });
    expect(renaming?.summary).toContain('put "2026-" at the start; then make the letters small');
    // What the log says holds none of the words of the steps.
    expect(renaming?.audit).not.toContain('2026');
  });

  it('never ask a question that is too long for the gate, whatever steps a model sends', () => {
    const { plan } = toolsOver();
    const steps = Array.from({ length: 8 }, (_, n) => ({
      op: 'replace',
      find: String(n).repeat(60),
      with: 'w'.repeat(60),
    }));
    const gate = gateOf(
      plan('plan_rename_files', { folder: 'documents', selection: EVERY_FILE, steps }),
    );
    expect(GateRequestSchema.safeParse(gate).success).toBe(true);
    expect(gate?.summary.length).toBeGreaterThan(270);
  });

  it('give the plan the id of the task, so that no other task can do it', () => {
    const { plan } = toolsOver();
    const planned = plan(
      'plan_organize_files',
      { folder: 'downloads', strategy: 'kind' },
      'task-9',
    );
    expect(planned.ok && planned.slots).toEqual({
      request: { folder: 'downloads', strategy: 'kind' },
      owner: 'task-9',
      isPrivate: expect.any(Function) as () => boolean,
    });
  });

  it('ask whether the task is private when the command runs, and not when the call is planned', () => {
    const { byName } = toolsOver({ 'task-1:plan-1': SAMPLE_PLAN });
    let kept = false;
    const context = { now: NOW, taskId: 'task-1', isPrivate: () => kept };
    for (const [name, args] of [
      ['plan_organize_files', { folder: 'downloads', strategy: 'kind' }],
      [
        'plan_rename_files',
        { folder: 'downloads', selection: EVERY_FILE, steps: [{ op: 'case', to: 'lower' }] },
      ],
      ['apply_file_plan', { planId: 'plan-1' }],
    ] as const) {
      const tool = byName(name);
      kept = false;
      const planned = tool.plan(tool.args.parse(args), context);
      if (!planned.ok) throw new Error(planned.message);
      const slots = planned.slots as { isPrivate: () => boolean };
      expect(slots.isPrivate()).toBe(false);
      kept = true;
      expect(slots.isPrivate()).toBe(true);
    }
  });

  it('ask about what a stored plan comes to when it is to be done, in the words of the plan and not of a model, as a step that changes files', () => {
    const { plan } = toolsOver({ 'task-1:plan-1': SAMPLE_PLAN, 'task-1:plan-2': RENAME_PLAN });
    const sorting = gateOf(plan('apply_file_plan', { planId: 'plan-1' }));
    expect(GateRequestSchema.safeParse(sorting).success).toBe(true);
    expect(sorting).toMatchObject({
      kind: 'file.move',
      audit: 'Sort files into folders',
      target: { path: SAMPLE_PLAN.root },
      detailIsWhole: true,
    });
    expect(sorting?.summary).toBe(
      `Move ${String(SAMPLE_PLAN.moves.length)} files into ${String(SAMPLE_PLAN.folders.length)} folders of Downloads ${SAMPLE_PLAN.strategy}`,
    );
    expect(sorting?.detail).toContain('"undo the sorting" puts them back.');
    const renaming = gateOf(plan('apply_file_plan', { planId: 'plan-2' }));
    expect(renaming).toMatchObject({
      kind: 'file.move',
      audit: 'Rename files in a folder',
      detailIsWhole: true,
    });
    expect(renaming?.summary).toBe('Rename 3 files in Downloads: replace "IMG" with "Holiday"');
    expect(renaming?.detail).toContain('"IMG_1.jpg" -> "Holiday_1.jpg"');
  });

  it('refuse to do a plan that is not there: one that another task made, one that was used, one that never was', () => {
    const { plan } = toolsOver({ 'task-1:plan-1': SAMPLE_PLAN });
    for (const planned of [
      plan('apply_file_plan', { planId: 'plan-1' }, 'task-2'),
      plan('apply_file_plan', { planId: 'plan-3' }),
    ]) {
      expect(planned.ok).toBe(false);
      expect(!planned.ok && planned.message).toContain('There is no such plan');
    }
  });

  it('are refused as a tool that cannot be used when there is no engine for them', () => {
    const none = createFileChangeTools(undefined, () => [DOWNLOADS]);
    const apply = none.tools.find((tool) => tool.name === 'apply_file_plan');
    expect(apply?.plan({ planId: 'x' }, { now: NOW, taskId: 't' }).ok).toBe(false);
  });

  it('are offered only where there is an engine for them and the switch of sorting is on', () => {
    const names = ['plan_organize_files', 'plan_rename_files', 'apply_file_plan'];
    const family = (fileChanges: boolean, withEngine: boolean) => {
      const settings = SettingsSchema.parse({ tools: { files: true, fileChanges } });
      const deps = {
        files: fakeSearchPort().port,
        settings: () => settings,
        ...(withEngine
          ? {
              changes: changesDeps({
                ops: new FakeOps(),
                now: () => NOW.getTime(),
                newId: () => 'x',
              }),
            }
          : {}),
      };
      const { family: made } = createHiveTools(deps);
      return names.map((name) => {
        const tool = made.tools.find((candidate) => candidate.name === name);
        if (tool === undefined) throw new Error(`no tool ${name}`);
        return made.visible?.(tool, {});
      });
    };
    expect(family(true, true)).toEqual([true, true, true]);
    expect(family(false, true)).toEqual([false, false, false]);
    expect(family(true, false)).toEqual([false, false, false]);
  });
});

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};

const listing = (card: Card | undefined): TextCard => {
  if (card?.kind !== 'text') throw new Error('not a text card');
  return card;
};

describe('what the commands that the tools run answer, in cards that say that nothing has been changed', () => {
  const SORT_SLOTS = { request: { folder: 'downloads', strategy: 'kind' }, owner: 'task-1' };
  const RENAME_SLOTS = {
    request: {
      folder: 'downloads',
      selection: EVERY_FILE,
      steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
    },
    owner: 'task-1',
  };

  /**
   * One of the commands over a service that answers as a test says; `withService: false` is a PC where nothing can change files. `setup` changes the service before the command is run
   * (the plan that it holds, for one).
   */
  async function run(
    id: string,
    slots: unknown,
    options: FakeChangesOptions = {},
    withService = true,
    setup: (fake: ReturnType<typeof fakeChanges>) => void = () => undefined,
  ) {
    const fake = fakeChanges(options);
    setup(fake);
    const built = createFileChangeTools(fake.service, () => [DOWNLOADS]);
    const module = built.modules.find((candidate) => candidate.id === id);
    if (module === undefined) throw new Error(`no module ${id}`);
    const services = createFakeServices([], {
      tools: {
        files: {
          unavailable: () => null,
          roots: () => [],
          search: () => Promise.reject(new Error('not used')),
          open: () => Promise.reject(new Error('not used')),
          reveal: () => Promise.reject(new Error('not used')),
        },
        ...(withService ? { changes: fake.service } : {}),
      },
    });
    // A call of a command says whether its task is private; one of the tests says so itself.
    const result = await module.run(
      { isPrivate: () => false, ...(slots as object) },
      runContext({ services }),
    );
    return { fake, result, cards: result.cards };
  }

  it('says of a plan for sorting what it comes to, its id, what is left, and what each folder gets', async () => {
    const { fake, result, cards } = await run('tools-plan-organize-files', SORT_SLOTS);
    expect(status(cards[0]).title).toBe(
      'A plan that moves 7 files into 6 folders of Downloads by kind of file',
    );
    expect(status(cards[0]).detail).toBe(
      'Plan id: plan-1. Nothing has been changed yet. Left where they are: 1 folder, 1 hidden file. To do it, call apply_file_plan with this plan id: the user is asked first, and sees what it comes to.',
    );
    expect(listing(cards[1]).markdown).toBe(planLines(SAMPLE_PLAN));
    expect(result.failed).toBeUndefined();
    expect(fake.plan).toHaveBeenCalledWith(
      { folder: 'downloads', strategy: 'kind' },
      'task-1',
      expect.anything(),
      { privateTask: false },
    );
  });

  it.each([
    ['tools-plan-organize-files', 'plan', SORT_SLOTS],
    ['tools-plan-rename-files', 'planRename', RENAME_SLOTS],
    ['tools-apply-file-plan', 'apply', { planId: 'plan-1', owner: 'task-1' }],
  ] as const)('tells the engine that a private task is one (%s)', async (id, asked, slots) => {
    const { fake } = await run(id, { ...slots, isPrivate: () => true });
    expect(fake[asked]).toHaveBeenCalledTimes(1);
    expect(fake[asked].mock.calls[0]?.at(-1)).toEqual({ privateTask: true });
  });

  it('says of a plan for renaming that files get other names, and lists the old and the new name of each', async () => {
    const { fake, result, cards } = await run('tools-plan-rename-files', RENAME_SLOTS);
    expect(status(cards[0]).title).toBe('A plan that gives 3 files in Downloads other names');
    expect(status(cards[0]).detail).toBe(
      'Plan id: plan-2. Nothing has been changed yet. To do it, call apply_file_plan with this plan id: the user is asked first, and sees what it comes to.',
    );
    expect(listing(cards[1]).markdown).toBe(renameLines(RENAME_PLAN));
    expect(listing(cards[1]).markdown).toContain('\u2192');
    expect(result.failed).toBeUndefined();
    expect(fake.planRename).toHaveBeenCalledWith(
      RENAME_SLOTS.request,
      'task-1',
      expect.anything(),
      { privateTask: false },
    );
  });

  it.each([
    [
      'sorting',
      'tools-plan-organize-files',
      SORT_SLOTS,
      'plan',
      'organize',
      'There is nothing to sort',
    ],
    [
      'renaming',
      'tools-plan-rename-files',
      RENAME_SLOTS,
      'planRename',
      'rename',
      'There is nothing to rename',
    ],
  ] as const)(
    'says that there is nothing to do when no file would change for %s, with one card and what was left',
    async (_what, id, slots, which, kind, title) => {
      const empty = (counts: FilePlan['skippedCount']): FakeChangesOptions => ({
        [which]: {
          ok: true,
          plan: { ...SAMPLE_PLAN, kind, moves: [], folders: [], skippedCount: counts },
        },
      });
      const bare = await run(id, slots, empty({}));
      expect(bare.cards).toHaveLength(1);
      expect(status(bare.cards[0]).title).toBe(title);
      expect(status(bare.cards[0]).detail).toBe(
        'No file in Downloads may be changed this way. Nothing was changed.',
      );
      const left = await run(id, slots, empty({ hidden: 2 }));
      expect(left.cards).toHaveLength(1);
      expect(status(left.cards[0]).detail).toBe(
        'Left where they are: 2 hidden files. Nothing was changed.',
      );
    },
  );

  it.each([
    ['tools-plan-organize-files', SORT_SLOTS],
    ['tools-plan-rename-files', RENAME_SLOTS],
    ['tools-apply-file-plan', { planId: 'plan-1', owner: 'task-1' }],
  ] as const)(
    'is a failure, and asks nothing of the service, when something holds changes back (%s)',
    async (id, slots) => {
      const held = await run(id, slots, { unavailable: 'read-only' });
      expect(held.result.failed).toBe(true);
      expect(status(held.cards[0]).title).toBe('Read-only mode is on');
      expect(held.fake.plan).not.toHaveBeenCalled();
      expect(held.fake.planRename).not.toHaveBeenCalled();
      expect(held.fake.apply).not.toHaveBeenCalled();
      const none = await run(id, slots, {}, false);
      expect(none.result.failed).toBe(true);
      expect(status(none.cards[0]).title).toBe('Organizing files is off');
    },
  );

  it('is a failure when a plan cannot be made, and says why', async () => {
    const sorting = await run('tools-plan-organize-files', SORT_SLOTS, {
      plan: { ok: false, reason: 'no-such-folder' },
    });
    expect(sorting.result.failed).toBe(true);
    expect(status(sorting.cards[0]).title).toBe("I don't sort that folder");
    const renaming = await run('tools-plan-rename-files', RENAME_SLOTS, {
      planRename: { ok: false, reason: 'bad-request' },
    });
    expect(renaming.result.failed).toBe(true);
    expect(status(renaming.cards[0]).title).toBe('I could not make sense of that');
  });

  it('is a failure when a plan cannot be done, and not when it was', async () => {
    const slots = { planId: 'plan-1', owner: 'task-1' };
    const refused = await run('tools-apply-file-plan', slots, {
      apply: { ok: false, reason: 'expired' },
    });
    expect(refused.result.failed).toBe(true);
    expect(status(refused.cards[0]).title).toBe('That plan is out of date');
    const made = await run('tools-apply-file-plan', slots);
    expect(made.result.failed).toBeUndefined();
    expect(status(made.cards[0]).title).toBe('Moved 7 files');
  });

  it.each([
    ['every move failed', { moved: 0, failed: 3, skipped: 0, stoppedBy: null }],
    ['some moves failed', { moved: 2, failed: 1, skipped: 0, stoppedBy: null }],
    ['it was stopped', { moved: 2, failed: 0, skipped: 1, stoppedBy: 'stop' }],
    ['nothing could be moved any more', { moved: 0, failed: 0, skipped: 3, stoppedBy: null }],
  ] as const)(
    'is a failure when %s, so that the task does not call it done',
    async (_what, counts) => {
      const outcome = { ok: true as const, batchId: 'b', folders: [], undoable: true, ...counts };
      const done = await run(
        'tools-apply-file-plan',
        { planId: 'plan-1', owner: 'task-1' },
        { apply: outcome },
      );
      expect(done.result.failed).toBe(true);
    },
  );

  it('is not a failure when what could be moved was, and the rest had changed since', async () => {
    const done = await run(
      'tools-apply-file-plan',
      { planId: 'plan-1', owner: 'task-1' },
      {
        apply: {
          ok: true,
          batchId: 'b',
          moved: 2,
          failed: 0,
          skipped: 1,
          stoppedBy: null,
          folders: [],
          undoable: true,
        },
      },
    );
    expect(done.result.failed).toBeUndefined();
  });

  // c-cor 203836 F2 (P1): a plan of nothing that looked at part of the folder does not tell the model that there is nothing.
  it('tells a model that only part of the folder was looked at when that part holds nothing to rename', async () => {
    const capped = await run('tools-plan-rename-files', RENAME_SLOTS, {
      planRename: { ok: true, plan: { ...RENAME_PLAN, moves: [], capped: true } },
    });
    expect(status(capped.cards[0])).toMatchObject({
      title: 'There is nothing to rename',
      detail:
        'Downloads has more files than one plan looks at, and none that was looked at may be changed: name a kind or an extension of file to look at fewer. Nothing was changed.',
    });
  });

  it('tells that the same steps planned again go on with the rest, of a renaming that takes only the first files', async () => {
    const capped = await run('tools-plan-rename-files', RENAME_SLOTS, {
      planRename: { ok: true, plan: { ...RENAME_PLAN, capped: true } },
    });
    expect(status(capped.cards[0]).detail).toContain(
      'plan the same steps again after this one for the rest (what is renamed by then is left as it is)',
    );
    expect(status(capped.cards[0]).detail).not.toContain('sort it again');
    const sorted = await run('tools-plan-organize-files', SORT_SLOTS, {
      plan: { ok: true, plan: { ...SAMPLE_PLAN, capped: true } },
    });
    expect(status(sorted.cards[0]).detail).toContain('sort it again after this one for the rest');
  });

  it('says what was done in the words of the plan that was done, which it reads before it is used up', async () => {
    const { cards } = await run(
      'tools-apply-file-plan',
      { planId: 'plan-2', owner: 'task-1' },
      {},
      true,
      (fake) => {
        let kept: FilePlan | null = RENAME_PLAN;
        fake.service.peek = () => kept;
        fake.apply.mockImplementation(() => {
          kept = null;
          return Promise.resolve({
            ok: true as const,
            batchId: 'batch-2',
            moved: 3,
            skipped: 0,
            failed: 0,
            stoppedBy: null,
            folders: [],
            undoable: true,
          });
        });
      },
    );
    expect(status(cards[0]).title).toBe('Renamed 3 files');
    expect(status(cards[0]).actions?.[0]).toMatchObject({ text: 'undo the renaming' });
  });

  it.each([
    ['renames', RENAME_PLAN, 'Nothing was renamed.'],
    ['sorts', SAMPLE_PLAN, 'Nothing was moved.'],
  ] as const)(
    'says what was not done in the words of the plan, when a stop came to a plan that %s',
    async (_what, stored, words) => {
      const stopped = await run(
        'tools-apply-file-plan',
        { planId: stored.id, owner: 'task-1' },
        { apply: { ok: false, reason: 'stopped' } },
        true,
        (fake) => {
          fake.service.peek = () => stored;
        },
      );
      expect(status(stopped.cards[0]).detail).toBe(words);
    },
  );
});

describe('a task that sorts and renames files, through the Queen, the gate and the engine', () => {
  const DAYS = (n: number): number => NOW.getTime() - n * DAY;

  function queenWith(
    tools: Record<string, unknown>,
    turns: QueenHarnessOptions['turns'],
    guardian: Record<string, unknown> = {},
    autoAnswer: 'approved' | 'declined' = 'approved',
  ) {
    const ops = new FakeOps();
    ops.file(`${DOWNLOADS}\\report.pdf`, KB, DAYS(2));
    ops.file(`${DOWNLOADS}\\photo.png`, KB, DAYS(2));
    ops.file(`${DOWNLOADS}\\IMG_1.jpg`, KB, DAYS(2));
    const settings = SettingsSchema.parse({ ai: { agentEnabled: true }, tools, guardian });
    let counter = 0;
    const hive = createHiveTools({
      files: fakeSearchPort().port,
      settings: () => settings,
      changes: changesDeps({
        ops,
        now: () => NOW.getTime(),
        newId: () => {
          counter += 1;
          return `p${String(counter)}`;
        },
      }),
    });
    const built = buildQueen({
      settingsValue: settings,
      families: [hive.family],
      turns,
      autoAnswer,
      services: createFakeServices([], { tools: hive.services }),
    });
    return { ...built, ops, hive, settings };
  }

  const SORT = { folder: 'downloads', strategy: 'kind' };

  it('is not offered to the model while the switch of sorting is off, and a call for it is found to be no tool', async () => {
    const built = queenWith({ files: true }, [
      [call('plan_organize_files', SORT, 'a'), done],
      [text('I could not.'), done],
    ]);
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    const offered = built.requests[0]?.tools?.map((tool) => tool.name) ?? [];
    expect(offered).toContain('search_files');
    for (const name of ['plan_organize_files', 'plan_rename_files', 'apply_file_plan']) {
      expect(offered).not.toContain(name);
    }
    expect(JSON.stringify(built.requests[1]?.messages)).toContain('There is no tool called');
    expect(built.ops.log).toEqual([]);
  });

  it('is offered once the switch is on; the plan changes nothing and tells the model its id, and the files move only after the user says yes', async () => {
    const built = queenWith({ fileChanges: true }, [
      [call('plan_organize_files', SORT, 'a'), done],
      [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
      [text('Sorted.'), done],
    ]);
    built.queen.port.start('sort my downloads by kind');
    await built.queen.manager.idle();

    const offered = built.requests[0]?.tools?.map((tool) => tool.name) ?? [];
    expect(offered).toEqual(
      expect.arrayContaining(['plan_organize_files', 'plan_rename_files', 'apply_file_plan']),
    );
    // The model was told what the plan comes to and its id, and that nothing was changed.
    const told = built.requests[1]?.messages.find((message) => message.role === 'tool');
    expect(String(told?.content)).toContain('Plan id: p1. Nothing has been changed yet.');
    expect(String(told?.content)).toContain('apply_file_plan');
    // Guardian asked about the permission to read files, and then about the move, in the words of the plan.
    const moveQuestion = built.approvals.asked.find((asked) =>
      asked.prompt.title.startsWith('Move 3 files'),
    );
    expect(moveQuestion?.prompt.title).toBe(
      'Move 3 files into 2 folders of Downloads by kind of file',
    );
    expect(moveQuestion?.prompt.detail).toContain(
      'Images (new folder): 2 files ("IMG_1.jpg", "photo.png")',
    );
    expect(moveQuestion?.prompt.detail).toContain('Documents (new folder): 1 file ("report.pdf")');
    expect(moveQuestion?.prompt.detail).toContain('"undo the sorting" puts them back.');
    // The files are where the plan said, and the task says that it worked.
    expect(built.ops.has(`${DOWNLOADS}\\Documents\\report.pdf`)).toBe(true);
    expect(built.ops.has(`${DOWNLOADS}\\Images\\photo.png`)).toBe(true);
    expect(built.ops.has(`${DOWNLOADS}\\report.pdf`)).toBe(false);
    expect(built.queen.manager.list()[0]).toMatchObject({ state: 'succeeded' });
    // The user's own words put it back: the record is the engine's.
    expect(built.hive.services.changes?.lastChange()).toMatchObject({ kind: 'organize', files: 3 });
    // The log has the kinds of the steps and fixed words (the newest first), and no name of a file.
    const decisions = built.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => [entry.kind, entry.summary])).toEqual([
      ['file.move', 'Sort files into folders'],
      ['file.list', 'Plan the sorting of a folder'],
    ]);
    expect(JSON.stringify(built.audit.recent())).not.toContain('report.pdf');
  });

  it('moves nothing when the user says no to the question about the plan', async () => {
    const built = queenWith(
      { fileChanges: true },
      [
        [call('plan_organize_files', SORT, 'a'), done],
        [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
        [text('Understood.'), done],
      ],
      {},
      'declined',
    );
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    expect(built.ops.log).toEqual([]);
    expect(built.hive.services.changes?.lastChange()).toBeNull();
  });

  it('gives files other names after the user says yes, from steps that the model sent as arguments', async () => {
    const built = queenWith({ fileChanges: true }, [
      [
        call(
          'plan_rename_files',
          {
            folder: 'downloads',
            selection: { kinds: ['image'], extensions: [], words: [] },
            steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
          },
          'a',
        ),
        done,
      ],
      [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
      [text('Renamed.'), done],
    ]);
    built.queen.port.start('rename my photos');
    await built.queen.manager.idle();
    const question = built.approvals.asked.find((asked) =>
      asked.prompt.title.startsWith('Rename 1 file'),
    );
    expect(question?.prompt.title).toBe('Rename 1 file in Downloads: replace "IMG" with "Holiday"');
    expect(built.ops.has(`${DOWNLOADS}\\Holiday_1.jpg`)).toBe(true);
    expect(built.ops.has(`${DOWNLOADS}\\IMG_1.jpg`)).toBe(false);
    expect(built.hive.services.changes?.lastChange()).toMatchObject({ kind: 'rename', files: 1 });
  });

  it('shows a renaming that Windows would not make as a step that did not work, with what happened', async () => {
    const built = queenWith({ fileChanges: true }, [
      [
        call(
          'plan_rename_files',
          {
            folder: 'downloads',
            selection: { kinds: ['image'], extensions: [], words: [] },
            steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
          },
          'a',
        ),
        done,
      ],
      [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
      [text('It did not work.'), done],
    ]);
    built.ops.failing.add(built.ops.key(`${DOWNLOADS}\\IMG_1.jpg`));
    built.queen.port.start('rename my photos');
    await built.queen.manager.idle();
    const steps = built.queen.manager.list()[0]?.steps ?? [];
    expect(steps.at(-1)).toMatchObject({ state: 'failed' });
    expect(steps.at(-1)?.detail).toContain('No file was renamed');
  });

  it('fails the step of a sorting when one of its folders cannot be made, and says why in it', async () => {
    const built = queenWith({ fileChanges: true }, [
      [call('plan_organize_files', SORT, 'a'), done],
      [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
      [text('Some of it did not work.'), done],
    ]);
    built.ops.noMkdir.add(built.ops.key(`${DOWNLOADS}\\Documents`));
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    const steps = built.queen.manager.list()[0]?.steps ?? [];
    expect(steps.at(-1)).toMatchObject({ state: 'failed' });
    expect(steps.at(-1)?.detail).toContain('its folder could not be made');
  });

  it('fails the step of a sorting when a folder turned hidden after the plan, and says why in it', async () => {
    const built = queenWith({ fileChanges: true }, [
      [call('plan_organize_files', SORT, 'a'), done],
      [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
      [text('Some of it did not work.'), done],
    ]);
    built.ops.folder(`${DOWNLOADS}\\Documents`);
    built.ops.onCall = (call, path) => {
      // Hidden once the files are about to be moved: the destination of a file is looked at then, after the plan and the question.
      if (call === 'facts' && path === `${DOWNLOADS}\\Documents\\report.pdf`) {
        built.ops.hiddenFolders.add(built.ops.key(`${DOWNLOADS}\\Documents`));
      }
    };
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    const steps = built.queen.manager.list()[0]?.steps ?? [];
    expect(steps.at(-1)).toMatchObject({ state: 'failed' });
    expect(steps.at(-1)?.detail).toContain('cannot take files now');
  });

  it('keeps in the step what to do about a file that a change of letters left under the name it waited under', async () => {
    const built = queenWith({ fileChanges: true }, [
      [
        call(
          'plan_rename_files',
          {
            folder: 'downloads',
            selection: { kinds: ['document'], extensions: [], words: [] },
            steps: [{ op: 'case', to: 'upper' }],
          },
          'a',
        ),
        done,
      ],
      [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
      [text('It did not work.'), done],
    ]);
    windowsMoves(built.ops, (from) => (from.includes('.beekeeper-case-') ? 32 : null));
    built.queen.port.start('rename my report');
    await built.queen.manager.idle();
    const steps = built.queen.manager.list()[0]?.steps ?? [];
    expect(steps.at(-1)).toMatchObject({ state: 'failed' });
    expect(steps.at(-1)?.detail).toContain('say "undo" to put its old name back');
    expect(built.ops.paths().some((path) => path.includes('.beekeeper-case-'))).toBe(true);
  });

  it('refuses a renaming whose steps cannot be shown whole, however the real change is padded, and asks nothing about it', async () => {
    const pad = { op: 'replace', find: 'q'.repeat(60), with: 'z'.repeat(60) };
    const steps = [
      { op: 'case', to: 'lower' },
      pad,
      pad,
      pad,
      { op: 'replace', find: 'img', with: 'discard' },
      pad,
      pad,
      pad,
    ];
    const built = queenWith({ fileChanges: true }, [
      [call('plan_rename_files', { folder: 'downloads', selection: EVERY_FILE, steps }, 'a'), done],
      [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
      [text('I could not.'), done],
    ]);
    built.queen.port.start('tidy the names');
    await built.queen.manager.idle();
    expect(JSON.stringify(built.requests[1]?.messages)).toContain('too long to ask about');
    expect(JSON.stringify(built.requests[2]?.messages)).toContain('shows every step of a renaming');
    expect(
      built.approvals.asked.filter((asked) => asked.prompt.title.startsWith('Rename')),
    ).toEqual([]);
    expect(built.ops.log).toEqual([]);
  });

  it('does a plan once: the second call for the same plan is found to be no plan', async () => {
    const built = queenWith({ fileChanges: true }, [
      [call('plan_organize_files', SORT, 'a'), done],
      [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
      [call('apply_file_plan', { planId: 'p1' }, 'c'), done],
      [text('Done.'), done],
    ]);
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    expect(JSON.stringify(built.requests[3]?.messages)).toContain('There is no such plan');
    // One sorting, one change, one question about moving.
    expect(
      built.approvals.asked.filter((asked) => asked.prompt.title.startsWith('Move')),
    ).toHaveLength(1);
  });

  it('moves nothing in read-only mode, and the plan can still be made', async () => {
    const built = queenWith(
      { fileChanges: true },
      [
        [call('plan_organize_files', SORT, 'a'), done],
        [call('apply_file_plan', { planId: 'p1' }, 'b'), done],
        [text('It is read-only.'), done],
      ],
      { readOnly: true },
    );
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    expect(built.ops.log).toEqual([]);
    expect(JSON.stringify(built.requests[2]?.messages)).toContain('Read-only mode');
  });

  const toldOfThePlan = (built: ReturnType<typeof queenWith>): string =>
    String(built.requests[1]?.messages.find((message) => message.role === 'tool')?.content);

  it('sends the model that plans, before anything is asked about a move, the names of the folders of the rules and the first names of the files, as the privacy text says', async () => {
    const built = queenWith(
      {
        fileChanges: true,
        downloadRules: [{ folder: 'Tax papers', extensions: ['pdf'], words: [] }],
      },
      [
        [call('plan_organize_files', { folder: 'downloads', strategy: 'rules' }, 'a'), done],
        [text('Planned.'), done],
      ],
    );
    built.queen.port.start('plan the sorting of my downloads by my rules');
    await built.queen.manager.idle();
    const told = toldOfThePlan(built);
    expect(told).toContain('Tax papers');
    expect(told).toContain('report.pdf');
    expect(told).toContain('photo.png');
    expect(built.ops.log).toEqual([]);
    expect(built.approvals.asked.filter((asked) => asked.prompt.title.startsWith('Move'))).toEqual(
      [],
    );
  });

  it('tells a model what a big plan for sorting comes to, up to 3000 characters and no more', async () => {
    const built = queenWith({ fileChanges: true }, [
      [call('plan_organize_files', SORT, 'a'), done],
      [text('Planned.'), done],
    ]);
    const kinds = ['pdf', 'xlsx', 'pptx', 'png', 'mp4', 'mp3', 'zip', 'exe'];
    kinds.forEach((extension, kind) => {
      for (let n = 0; n < 4; n += 1) {
        built.ops.file(
          `${DOWNLOADS}\\${String(kind)}${String(n)}${'x'.repeat(110)}.${extension}`,
          KB,
          DAYS(2),
        );
      }
    });
    built.queen.port.start('sort my downloads');
    await built.queen.manager.idle();
    const told = toldOfThePlan(built);
    expect(told).toContain('Plan id: p1. Nothing has been changed yet.');
    expect(told.length).toBeGreaterThan(2500);
    expect(told.length).toBeLessThanOrEqual(3300);
  });

  it('tells a model what a big plan for renaming comes to, up to 3000 characters and no more', async () => {
    const built = queenWith({ fileChanges: true }, [
      [
        call(
          'plan_rename_files',
          {
            folder: 'downloads',
            selection: EVERY_FILE,
            steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
          },
          'a',
        ),
        done,
      ],
      [text('Planned.'), done],
    ]);
    for (let n = 2; n < 20; n += 1) {
      built.ops.file(`${DOWNLOADS}\\IMG_${String(n)}${'x'.repeat(110)}.jpg`, KB, DAYS(2));
    }
    built.queen.port.start('rename my photos');
    await built.queen.manager.idle();
    const told = toldOfThePlan(built);
    expect(told).toContain('Plan id: p1. Nothing has been changed yet.');
    expect(told.length).toBeGreaterThan(2500);
    expect(told.length).toBeLessThanOrEqual(3300);
  });
});
