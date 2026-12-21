import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { taskScope } from '@main/hive/doctor/proposals';
import { createHiveTools } from '@main/hive/tools/compose';
import { setup } from '../doctor/support';
import { fakeSearchPort } from '../tools/support/fakeSearchPort';
import { asks, says, textOf } from './support/world';
import { queenWorld, type QueenWorldOptions } from './support/queen';

// The Doctor Bee, through the real Queen, the real runtime of the bees, the real gate and the real doctor over a PC that is a fake: it looks at what is wrong and says what it found, and it
// changes nothing. A fix that it found is the Queen's to put to the user, in the same request.

const ALLOW_LOOK =
  'Let Beekeeper look at the programs, startup items, services, network and error log of this PC for this task, and tell the AI model that plans it what it finds?';
const REQUEST = 'My computer is slow, find out why and fix it.';
const FOUND =
  'Memory is almost full. Chrome uses the most of it (mem.used, prog.chrome). One fix is offered: f1, close Chrome.';

type Turns = NonNullable<QueenWorldOptions['turns']>;

function world(
  turns: Turns,
  options: { doctor?: boolean; autoAnswer?: 'approved' | 'declined' } = {},
) {
  const pc = setup();
  const on = { doctor: options.doctor ?? true };
  const w = queenWorld({
    turns,
    ...(options.autoAnswer === undefined ? {} : { autoAnswer: options.autoAnswer }),
    families: [createDoctorTools({ service: pc.service, enabled: () => on.doctor })],
  });
  return { ...w, pc, on };
}

const toolsOf = (w: ReturnType<typeof world>, call: number): string[] =>
  w.requests[call]?.tools?.map((tool) => tool.name) ?? [];

describe('the Doctor Bee', () => {
  const scenario = (): Turns => [
    asks('delegate', { bee: 'doctor', note: 'Find out why the PC is slow and what can be done.' }),
    asks('check_pc', {}),
    says(FOUND),
    asks('apply_fix', { fix: 'f1' }),
    says('I closed Chrome: memory use fell from 93% to 32%.'),
  ];

  it('looks at the PC for the Queen, and the fix that it found is put to the user by the Queen, who carries it out', async () => {
    const w = world(scenario());

    const view = await w.say(REQUEST);

    expect(view.state).toBe('succeeded');
    expect(view.answer).toBe('I closed Chrome: memory use fell from 93% to 32%.');
    expect(view.agents).toMatchObject([
      { id: 'doctor-1', role: 'doctor', name: 'Doctor Bee', state: 'done', steps: 1 },
    ]);
    expect(view.steps.map((step) => [step.agent ?? 'queen', step.tool, step.state])).toEqual([
      ['queen', 'delegate', 'done'],
      ['doctor-1', 'check pc', 'done'],
      ['queen', 'apply fix', 'done'],
    ]);
    // The user was asked to let the PC be looked at, in the name of the bee, and then about the fix itself, by the Queen: nothing was closed on the word of a bee.
    expect(w.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      `Doctor Bee: ${ALLOW_LOOK}`,
      'Close chrome',
    ]);
    expect(w.pc.world.closes).toHaveLength(1);
    expect(w.pc.world.closes[0]).toMatchObject({ name: 'chrome', mode: 'polite' });
  });

  it('is shown the one tool that looks, and not the one that fixes; the Queen is shown the one that fixes only once something was offered', async () => {
    const w = world(scenario());

    await w.say(REQUEST);

    expect(toolsOf(w, 0)).toEqual(expect.arrayContaining(['delegate', 'check_pc']));
    expect(toolsOf(w, 0)).not.toContain('apply_fix');
    // The bee's own requests: its tools are `check_pc` and nothing else, and the fix is not among them even after it has found one.
    expect(toolsOf(w, 1)).toEqual(['check_pc']);
    expect(toolsOf(w, 2)).toEqual(['check_pc']);
    // The offers belong to the request: what the bee found is what the Queen may take up.
    expect(toolsOf(w, 3)).toContain('apply_fix');
    expect(toolsOf(w, 3)).toContain('check_pc');
  });

  it('is told what to do in the words of ours, and the Queen is told of it with the others', async () => {
    const w = world(scenario());

    await w.say(REQUEST);

    const system = (call: number): string => textOf(w.requests[call]?.messages[0]);
    expect(system(0)).toContain('doctor (Doctor Bee)');
    expect(system(1)).toContain('You are the Doctor Bee');
    expect(system(1)).toContain('check_pc');
    expect(system(1)).not.toContain('doctor (Doctor Bee)');
  });

  it('writes down who looked at the PC and who changed it: the bee for the look, the Queen for the fix', async () => {
    const w = world(scenario());

    await w.say(REQUEST);

    const decisions = w.audit
      .recent(200)
      .filter((entry) => entry.type === 'decision')
      .reverse()
      .map((entry) => `${entry.actor}:${entry.kind}`);
    expect(decisions).toEqual(['doctor:system.inspect', 'queen:app.close']);
    expect(JSON.stringify(w.audit.recent(200))).not.toMatch(/chrome/i);
  });

  it('cannot take a fix up itself: asked to, it is told that there is no such tool, nothing is asked of the user and nothing is closed', async () => {
    const w = world([
      asks('delegate', { bee: 'doctor', note: 'Find out why the PC is slow.' }),
      asks('check_pc', {}),
      asks('apply_fix', { fix: 'f1' }),
      says('I could not take the fix up.'),
      says('The doctor found a problem but could not fix it.'),
    ]);

    const view = await w.say(REQUEST);

    expect(view.state).toBe('succeeded');
    expect(w.pc.world.closes).toEqual([]);
    expect(w.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      `Doctor Bee: ${ALLOW_LOOK}`,
    ]);
    const told = textOf(w.requests[3]?.messages.at(-1));
    expect(told.toLowerCase()).toContain('apply_fix');
    expect(
      view.steps.filter((step) => step.agent === 'doctor-1').map((step) => step.state),
    ).toEqual(['done', 'refused']);
  });

  it('is not offered, and is refused when asked for, while the doctor is switched off', async () => {
    const w = world(
      [
        asks('delegate', { bee: 'doctor', note: 'Find out why the PC is slow.' }),
        says('I cannot ask the Doctor Bee, so I could not look at the PC.'),
      ],
      { doctor: false },
    );

    const view = await w.say(REQUEST);

    expect(toolsOf(w, 0)).not.toContain('check_pc');
    expect(textOf(w.requests[0]?.messages[0])).not.toContain('Doctor Bee');
    expect(view.agents ?? []).toEqual([]);
    expect(w.approvals.asked).toEqual([]);
    expect(w.pc.world.reads).toEqual([]);
  });

  it('is kept from the PC when the user says no to looking at it: it is told so, and nothing is read', async () => {
    const w = world(
      [
        asks('delegate', { bee: 'doctor', note: 'Find out why the PC is slow.' }),
        asks('check_pc', {}),
        says('The user did not let me look at the PC.'),
        says('I could not look at the PC, because you said no.'),
      ],
      { autoAnswer: 'declined' },
    );

    const view = await w.say(REQUEST);

    expect(view.state).toBe('succeeded');
    expect(w.pc.world.reads).toEqual([]);
    expect(
      view.steps.filter((step) => step.agent === 'doctor-1').map((step) => step.state),
    ).toEqual(['declined']);
  });
});

describe('the offers of the doctor', () => {
  it('belong to the request that was made, whichever of its tasks made them', () => {
    expect(taskScope('task-1/doctor-1')).toBe(taskScope('task-1'));
    expect(taskScope('task-1')).toBe('task:task-1');
    expect(taskScope('task-10')).not.toBe(taskScope('task-1'));
    expect(taskScope('task-2/doctor-1')).not.toBe(taskScope('task-1'));
  });
});

describe('the tools that the families of the app bring, in the hands of the bees', () => {
  /** The Queen with the tools of this PC, whose switch is the settings' own. */
  function withFiles(files: boolean, turns: Turns) {
    const settings = SettingsSchema.parse({ tools: { files } });
    const hive = createHiveTools({ files: fakeSearchPort().port, settings: () => settings });
    return queenWorld({ turns, families: [hive.family], settings: { tools: { files } } });
  }

  it('are given to the Worker Bee that their kit names, while the switch of their feature is on', async () => {
    const w = withFiles(true, [
      asks('delegate', { bee: 'worker', note: 'Find the tax return.' }),
      asks('search_files', { query: 'tax return' }),
      says('It is in Documents.'),
      says('Found: Documents.'),
    ]);

    const view = await w.say('Where is my tax return?');

    expect(view.state).toBe('succeeded');
    expect(w.requests[1]?.tools?.map((tool) => tool.name)).toContain('search_files');
    expect(view.steps.filter((step) => step.agent === 'worker-1').map((step) => step.tool)).toEqual(
      ['search files'],
    );
  });

  it('are not in the hands of a bee while the switch of their feature is off: it does not see them, and could not call them', async () => {
    const w = withFiles(false, [
      asks('delegate', { bee: 'worker', note: 'Find the tax return.' }),
      asks('search_files', { query: 'tax return' }),
      says('I could not look for it.'),
      says('I could not look for the file.'),
    ]);

    const view = await w.say('Where is my tax return?');

    expect(w.requests[1]?.tools?.map((tool) => tool.name)).not.toContain('search_files');
    expect(w.requests[1]?.tools?.map((tool) => tool.name)).toContain('calculate');
    expect(
      view.steps.filter((step) => step.agent === 'worker-1').map((step) => step.state),
    ).toEqual(['refused']);
    expect(w.approvals.asked).toEqual([]);
  });
});
