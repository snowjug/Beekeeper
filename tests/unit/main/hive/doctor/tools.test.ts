/**
 * The doctor's tools as the Queen has them: the real planner, tool runner and Guardian gate, a scripted model, a user that is a function, and a PC that is a
 * function of what is done to it. The scenario is the one that the phase ends in: a slow PC, the evidence, a fix that the user approves, and the verdict of a
 * second measurement. The rest is what must not happen: a made-up id, a program named by a model, a fix taken up twice, a no that is asked again, a switch that
 * is turned off, a PC that Guardian is not allowed to look at.
 */
import { describe, expect, it, vi } from 'vitest';
import { toolDefinition } from '@main/hive/tools/types';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { call, done, text } from '../tools/support/queenHarness';
import { gap, machine, setup, START, GIB, type Setup } from './support';
import { ALLOW_LOOK, queenFor, run, steps, toldAfter, toolNames } from './queenSupport';
import type { CloseOutcome } from '@main/hive/doctor/ports';
import { runContext } from '../../commands/helpers';

describe('the doctor, from a slow PC to a fix that was approved and a result that was measured', () => {
  it('ends in evidence, an approved fix and a verified result', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [
        text(
          'Chrome was using most of the memory, so I closed it: memory use fell from 93% to 32%.',
        ),
        done,
      ],
    ]);
    await run(built);

    // A fix cannot be asked for before a check has offered one; once it has, it is there.
    expect(toolNames(built, 0)).toContain('check_pc');
    expect(toolNames(built, 0)).not.toContain('apply_fix');
    expect(toolNames(built, 1)).toContain('apply_fix');

    // The user was asked twice: to let the PC be looked at, and about the fix that was made of the evidence.
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      ALLOW_LOOK,
      'Close chrome',
    ]);
    expect(built.approvals.asked[1]?.prompt.detail).toMatch(
      /Memory in use would come down by about/,
    );

    // The model was told the evidence, with the ids that it gives back, and what it may say of the result.
    const checked = toldAfter(built, 1);
    expect(checked).toContain('Memory is almost full');
    expect(checked).toContain('mem.used');
    expect(checked).toContain('prog.chrome');
    expect(checked).toContain('f1: Close chrome');
    expect(toldAfter(built, 2)).toContain('Memory in use went from 93% to 32%.');

    // What was changed is exactly what was measured: that program, those processes, asked politely.
    expect(s.world.closes).toEqual([
      {
        name: 'chrome',
        members: [
          { pid: 4100, startedAt: START - 3_600_000 },
          { pid: 4188, startedAt: START - 3_600_000 },
          { pid: 4202, startedAt: START - 3_600_000 },
        ],
        mode: 'polite',
      },
    ]);

    expect(steps(built).map((step) => [step.state, step.summary])).toEqual([
      ['done', 'Check this PC for what slows it down: 1 problem: memory is almost full'],
      ['done', 'Close chrome: done. Memory in use went from 93% to 32%.'],
    ]);
    expect(built.queen.manager.list()[0]).toMatchObject({ state: 'succeeded' });

    // The record says what kind of step it was, in fixed words: no program of the PC is named in it. The newest is first.
    const decisions = built.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => entry.kind).reverse()).toEqual(['system.inspect', 'app.close']);
    expect(JSON.stringify(built.audit.recent())).not.toMatch(/chrome/i);
  });

  it('is not offered at all while the doctor is switched off, which is how it is delivered', async () => {
    const s = setup();
    const off = queenFor(s, [[text('Done.'), done]], { settings: { doctor: { enabled: false } } });
    await run(off);
    expect(toolNames(off, 0)).not.toContain('check_pc');
    expect(toolNames(off, 0)).not.toContain('apply_fix');
    expect(s.world.reads).toEqual([]);

    const on = queenFor(setup(), [[text('Done.'), done]]);
    await run(on);
    expect(toolNames(on, 0)).toContain('check_pc');
  });

  it('takes the tools away on the very next call when it is switched off, and no offer survives it', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('I could not do that.'), done],
    ]);
    built.approvals.onAsk = (asked) => {
      asked.answer('approved');
      // The switch is turned off while the user was being asked about the check.
      s.state.enabled = false;
      built.settings.doctor.enabled = false;
      s.service.disable();
    };
    await run(built);
    expect(toolNames(built, 1)).not.toContain('apply_fix');
    expect(toldAfter(built, 2)).toContain('There is no tool called "apply_fix"');
    expect(s.world.closes).toEqual([]);
  });
});

describe('what a model may not do', () => {
  it('cannot take up an id that no check offered, and the user is not asked about it', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f9' }, 'b'), done],
      [text('That did not work.'), done],
    ]);
    await run(built);
    expect(toldAfter(built, 2)).toContain('There is no such fix in this task.');
    expect(built.approvals.asked).toHaveLength(1);
    expect(s.world.closes).toEqual([]);
  });

  it('cannot name a program, a process or a way: an id and nothing else is accepted', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'chrome' }, 'b'), done],
      [call('apply_fix', { fix: 'f1', program: 'explorer' }, 'c'), done],
      [call('apply_fix', { fix: 'f1', force: true }, 'd'), done],
      [text('I could not.'), done],
    ]);
    await run(built);
    for (const turn of [2, 3, 4])
      expect(toldAfter(built, turn)).toMatch(/bad arguments|not accepted/);
    expect(s.world.closes).toEqual([]);
    expect(built.approvals.asked).toHaveLength(1);
    expect(toolDefinition(built.family.tools[1]!).parameters).toMatchObject({
      properties: { fix: { pattern: '^f\\d{1,4}$' } },
      additionalProperties: false,
    });
  });

  it('cannot take up an offer that a newer check voided', async () => {
    const s = setup();
    // Between the two checks the user closed Chrome and started Edge, which uses as much: the second check offers another effect, so the first offer is not offered any more.
    let reads = 0;
    s.world.onRead = (part) => {
      if (part !== 'programs') return;
      reads += 1;
      if (reads === 2) {
        s.world.world = {
          ...s.world.world,
          programs: s.world.world.programs.map((one) =>
            one.name === 'chrome' ? { ...one, name: 'edge' } : one,
          ),
        };
      }
    };
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('check_pc', {}, 'b'), done],
      [call('apply_fix', { fix: 'f1' }, 'c'), done],
      [call('apply_fix', { fix: 'f2' }, 'd'), done],
      [text('Done.'), done],
    ]);
    await run(built);
    expect(toldAfter(built, 3)).toContain('not offered any more');
    // The offer of the second check is the one that works, and the user was asked only about that one.
    expect(toldAfter(built, 4)).toContain('Memory in use went from');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      ALLOW_LOOK,
      'Close edge',
    ]);
    expect(s.world.closes).toHaveLength(1);
  });

  // c-adv F3 (P1): the same effect keeps its offer, and its id, through a newer check: what the model was told stays true, and a "no" that was said to it is still the answer.
  it('can take up, by its id, an offer that a newer check offered again: it is the same effect, measured again', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('check_pc', {}, 'b'), done],
      [call('apply_fix', { fix: 'f1' }, 'c'), done],
      [text('Done.'), done],
    ]);
    await run(built);
    expect(toldAfter(built, 2)).toContain('- f1: Close chrome');
    expect(toldAfter(built, 3)).toContain('Memory in use went from');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      ALLOW_LOOK,
      'Close chrome',
    ]);
    expect(s.world.closes).toHaveLength(1);
  });

  it('cannot take an offer up twice', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('apply_fix', { fix: 'f1' }, 'c'), done],
      [text('Done.'), done],
    ]);
    await run(built);
    // No offer is left, so the way to take one up is not even shown any more.
    expect(toolNames(built, 2)).not.toContain('apply_fix');
    expect(toldAfter(built, 3)).toContain('There is no tool called "apply_fix"');
    expect(s.world.closes).toHaveLength(1);
  });

  it('is not asked again after the user said no, and nothing is closed', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('apply_fix', { fix: 'f1' }, 'c'), done],
      [text('I left it as it is.'), done],
    ]);
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title === 'Close chrome' ? 'declined' : 'approved');
    await run(built);
    expect(toldAfter(built, 2)).toContain('The user said no');
    expect(toldAfter(built, 3)).toContain('You already tried exactly this');
    expect(
      built.approvals.asked.filter((asked) => asked.prompt.title === 'Close chrome'),
    ).toHaveLength(1);
    expect(s.world.closes).toEqual([]);
    expect(steps(built)[1]).toMatchObject({ state: 'declined' });
  });

  // c-adv 021735 F2: a check that could not read the programs took the offers back, and what was measured next had other numbers: the question is the same question all the same.
  it('is not asked again, under a new id and with other numbers, after a check that could not read the programs', async () => {
    const s = setup();
    let reads = 0;
    s.world.onRead = (part) => {
      if (part !== 'programs') return;
      reads += 1;
      if (reads === 2) s.world.override = { programs: gap('programs', 'timeout') };
      else {
        s.world.override = {};
        if (reads === 3) {
          const [chrome, ...rest] = s.world.world.programs;
          if (chrome !== undefined) {
            s.world.world.programs = [
              { ...chrome, workingSetBytes: chrome.workingSetBytes + GIB / 2 },
              ...rest,
            ];
          }
        }
      }
    };
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('check_pc', {}, 'c'), done],
      [call('check_pc', {}, 'd'), done],
      [call('apply_fix', { fix: 'f2' }, 'e'), done],
      [text('I left it as it is.'), done],
    ]);
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title === 'Close chrome' ? 'declined' : 'approved');
    await run(built);
    expect(toldAfter(built, 4)).toContain('- f2: Close chrome.');
    expect(toldAfter(built, 5)).toContain('You already said no to this step for this request');
    expect(
      built.approvals.asked.filter((asked) => asked.prompt.title === 'Close chrome'),
    ).toHaveLength(1);
    expect(s.world.closes).toEqual([]);
  });

  it('does not look at the PC when the user does not allow it, and nothing is read', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('I could not look.'), done],
    ]);
    built.approvals.autoAnswer = 'declined';
    await run(built);
    expect(toldAfter(built, 1)).toContain('The user said no');
    expect(s.world.reads).toEqual([]);
  });

  it('is refused by Guardian when the permission to look is set to deny, without asking anybody', async () => {
    const s = setup();
    const built = queenFor(
      s,
      [
        [call('check_pc', {}, 'a'), done],
        [text('I could not look.'), done],
      ],
      { settings: { guardian: { diagnosticsAccess: 'deny' } } },
    );
    await run(built);
    expect(toldAfter(built, 1)).toMatch(/^.*Not allowed/s);
    expect(built.approvals.asked).toEqual([]);
    expect(s.world.reads).toEqual([]);
  });

  // c-wire F3 (P1): at an ordinary load no figure is over its limit and no finding cites a program: the check said nothing of which program uses the most, though that is what
  // "what is using my memory?" asks.
  it('tells which programs use the most also when nothing is wrong, and offers nothing', async () => {
    const s = setup(
      machine({
        baseBytes: 2 * GIB,
        programs: [
          {
            name: 'chrome',
            workingSetBytes: 1.5 * GIB,
            cpuPercent: 6,
            hasWindow: true,
            pids: [4100],
            startedAt: START - 3_600_000,
          },
          {
            name: 'Code',
            workingSetBytes: 0.9 * GIB,
            cpuPercent: 2,
            hasWindow: true,
            pids: [4300],
            startedAt: START - 3_600_000,
          },
        ],
      }),
    );
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('Chrome uses the most memory, 1.5 GB.'), done],
    ]);
    await run(built, 'what is using my memory');
    const told = toldAfter(built, 1);
    expect(told).toContain('PC check: nothing looks wrong.');
    expect(told).toContain('chrome: 1.5 GB in 1 process, 6% of the processors.');
    expect(told).toContain('Code: 922 MB in 1 process, 2% of the processors.');
    expect(toolNames(built, 1)).not.toContain('apply_fix');
    expect(s.world.closes).toEqual([]);
  });

  it('closes nothing in read-only mode, though the PC can still be looked at', async () => {
    const s = setup();
    const built = queenFor(
      s,
      [
        [call('check_pc', {}, 'a'), done],
        [call('apply_fix', { fix: 'f1' }, 'b'), done],
        [text('I can only look.'), done],
      ],
      { settings: { guardian: { readOnly: true } } },
    );
    await run(built);
    expect(toldAfter(built, 1)).toContain('Memory is almost full');
    expect(toldAfter(built, 2)).toMatch(/Not allowed/);
    expect(s.world.closes).toEqual([]);
  });

  it('keeps the offers of one task out of the next: an id is only good where it was made', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('Done looking.'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('I could not.'), done],
    ]);
    await run(built);
    expect(s.service.offered('task:id-1').length).toBeGreaterThan(0);

    // The next task is another scope: it is not shown the way to take up a fix, and an id that it makes up finds nothing.
    await run(built, 'tidy up');
    expect(toolNames(built, 2)).not.toContain('apply_fix');
    expect(toldAfter(built, 3)).toContain('There is no tool called "apply_fix"');
    expect(s.world.closes).toEqual([]);
  });
});

describe('a fix that does not work', () => {
  const stubborn = (s: Setup): void => {
    s.world.closeBehaviour = () => Promise.resolve<CloseOutcome>({ status: 'still-running' });
  };

  it('is told as it was, and the way to force it is a new offer that the user decides on', async () => {
    const s = setup();
    stubborn(s);
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('apply_fix', { fix: 'f2' }, 'c'), done],
      [text('I tried to close it.'), done],
    ]);
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title.startsWith('Force') ? 'declined' : 'approved');
    await run(built);

    expect(toldAfter(built, 2)).toContain('it did not work');
    expect(toldAfter(built, 2)).toContain('f2: Force chrome to close');
    expect(steps(built)[1]).toMatchObject({ state: 'failed' });
    expect(steps(built)[1]?.detail).toMatch(/it did not work/);
    // The user was asked about the force as a step of its own, and said no: it was not done.
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      ALLOW_LOOK,
      'Close chrome',
      'Force chrome to close',
    ]);
    expect(s.world.closes.map((request) => request.mode)).toEqual(['polite']);
    // The newest is first.
    const kinds = built.audit
      .recent()
      .filter((entry) => entry.type === 'decision')
      .map((entry) => entry.kind)
      .reverse();
    expect(kinds).toEqual(['system.inspect', 'app.close', 'app.forceClose']);
  });

  // c-win F2, c-cor F1 (P1): some of the processes of the program ended and some did not: the model is told that part of it closed, and the user is not told that nothing was done.
  it('is told as a program that was closed in part when some of its processes ended and some did not, with the way to force the rest', async () => {
    const s = setup();
    s.world.closeBehaviour = () =>
      Promise.resolve<CloseOutcome>({ status: 'still-running', ended: 2 });
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('Part of chrome closed.'), done],
    ]);
    await run(built);
    const told = toldAfter(built, 2);
    expect(told).toContain('Close chrome: part of it closed, but it is still running.');
    expect(told).not.toContain('it did not work');
    expect(told).toContain('f2: Force chrome to close');
    expect(steps(built)[1]).toMatchObject({ state: 'failed' });
    expect(steps(built)[1]?.detail).toMatch(/part of it closed/);
  });

  it('is forced only when the user approves that, and only that program', async () => {
    const s = setup();
    let first = true;
    s.world.closeBehaviour = (request) => {
      if (first) {
        first = false;
        return Promise.resolve<CloseOutcome>({ status: 'still-running' });
      }
      s.world.world = {
        ...s.world.world,
        programs: s.world.world.programs.filter((one) => one.name !== request.name),
      };
      return Promise.resolve<CloseOutcome>({ status: 'closed' });
    };
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('apply_fix', { fix: 'f2' }, 'c'), done],
      [text('It is closed now.'), done],
    ]);
    await run(built);
    expect(s.world.closes.map((request) => [request.name, request.mode])).toEqual([
      ['chrome', 'polite'],
      ['chrome', 'force'],
    ]);
    expect(toldAfter(built, 3)).toContain('Memory in use went from 93% to 32%.');
  });

  it('is not claimed to have helped when the program had already gone', async () => {
    const s = setup();
    s.world.closeBehaviour = () => Promise.resolve<CloseOutcome>({ status: 'not-running' });
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('It had already closed.'), done],
    ]);
    await run(built);
    expect(toldAfter(built, 2)).toContain('it had already ended');
    expect(toldAfter(built, 2)).toContain('I cannot say that closing it helped');
    expect(steps(built)[1]).toMatchObject({ state: 'done' });
  });

  it('is told as one that may be done in part when Windows did not say how it went', async () => {
    const s = setup();
    s.world.closeBehaviour = () => Promise.resolve<CloseOutcome>({ status: 'unknown' });
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('I could not tell.'), done],
    ]);
    await run(built);
    expect(toldAfter(built, 2)).toMatch(/may have been done in part/);
    expect(steps(built)[1]).toMatchObject({ state: 'failed' });
  });
});

describe('a complaint about the PC', () => {
  it('is taken as a task while the doctor is on, though it is no order, and is not while it is off', () => {
    const on = queenFor(setup(), []);
    for (const text of [
      'my computer is slow',
      'why is my pc so slow',
      'what is using all my memory',
      'check my pc',
    ]) {
      expect(on.queen.port.takes(text), text).toBe(true);
    }
    expect(on.queen.port.takes('what is the capital of France')).toBe(false);
    expect(on.queen.port.takes('my phone is slow')).toBe(false);

    const off = queenFor(setup(), [], { settings: { doctor: { enabled: false } } });
    expect(off.queen.port.takes('my computer is slow')).toBe(false);
    expect(off.queen.port.takes('why is my pc so slow')).toBe(false);
    // What the list of the Queen takes is taken whatever the doctor says.
    expect(off.queen.port.takes('open notepad')).toBe(true);
  });

  // c-wire F2: `system-info` is sure of "what is using my memory" (0.95), and a request that a command is sure of is not the Queen's unless a family claims it.
  it('claims "what is using my memory" from system-info while the doctor is on, and no question of a figure, and nothing while it is off', () => {
    const on = queenFor(setup(), []);
    for (const words of [
      'what is using my memory',
      "what's using all my ram",
      'which program is eating my memory',
      'which app uses the most memory',
    ]) {
      expect(on.queen.port.claims(words, 'system-info'), words).toBe(true);
    }
    for (const words of [
      'how much RAM do I have',
      "what's my cpu usage",
      'system info',
      'check my pc',
      'my computer is slow',
    ]) {
      expect(on.queen.port.claims(words, 'system-info'), words).toBe(false);
    }
    // Only the command that knows the whole PC is asked about: another command that is sure of such words keeps them.
    expect(on.queen.port.claims('what is using my memory', 'notes-add')).toBe(false);

    const off = queenFor(setup(), [], { settings: { doctor: { enabled: false } } });
    expect(off.queen.port.claims('what is using my memory', 'system-info')).toBe(false);
  });

  it('is not taken when tasks are off, or when no model could plan it, whatever it says', () => {
    const tasksOff = queenFor(setup(), [], { settings: { ai: { agentEnabled: false } } });
    expect(tasksOff.queen.port.takes('my computer is slow')).toBe(false);
    const noModel = queenFor(setup(), [], { available: false });
    expect(noModel.queen.port.takes('my computer is slow')).toBe(false);
  });

  it('runs the whole journey from the words of the complaint: taken, looked at, a fix that the user allowed, the figures after', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('I closed chrome, and memory in use went from 93% to 32%.'), done],
    ]);
    expect(built.queen.port.takes('my computer is slow')).toBe(true);
    await run(built, 'my computer is slow');
    expect(built.queen.manager.list()[0]).toMatchObject({
      instruction: 'my computer is slow',
      state: 'succeeded',
    });
    expect(toldAfter(built, 2)).toContain('Memory in use went from 93% to 32%.');
    expect(s.world.closes).toHaveLength(1);
  });
});

describe('a PC that is fine', () => {
  it('is told as fine, with the figures that were looked at, and no fix is offered', async () => {
    const s = setup(
      machine({
        baseBytes: 2 * GIB,
        programs: [
          {
            name: 'Code',
            workingSetBytes: 1 * GIB,
            cpuPercent: 1,
            hasWindow: true,
            pids: [5100],
            startedAt: START - 7_200_000,
          },
        ],
      }),
    );
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('Nothing looks wrong.'), done],
    ]);
    await run(built);
    expect(toldAfter(built, 1)).toContain('PC check: nothing looks wrong.');
    expect(toolNames(built, 1)).not.toContain('apply_fix');
    expect(steps(built)[0]?.summary).toBe(
      'Check this PC for what slows it down: nothing looks wrong',
    );
  });

  it('is not called fine when it could not be read', async () => {
    const s = setup();
    s.world.override = {
      health: { status: 'gap', gap: { part: 'health', code: 'denied' } },
      programs: { status: 'gap', gap: { part: 'programs', code: 'timeout' } },
    };
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('I could not read the PC.'), done],
    ]);
    await run(built);
    expect(toldAfter(built, 1)).toContain('I could not read everything');
    expect(toldAfter(built, 1)).not.toContain('nothing looks wrong');
  });
});

describe('the tools and their modules, one by one', () => {
  const ctx = { now: new Date(START), taskId: 'task-1' } as const;

  function family(s: Setup) {
    return createDoctorTools({ service: s.service, enabled: () => s.state.enabled });
  }

  const planOf = (s: Setup, name: string, args: unknown) => {
    const tool = family(s).tools.find((candidate) => candidate.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.plan(tool.args.parse(args), ctx);
  };

  // c-adv 100525 F1, c-cor 094732 F1: sibling bees share the request, and the first result took the other's word away.
  it('keeps both parallel checks of a private request private after the private session is over', async () => {
    const s = setup();
    const made = family(s);
    const tool = made.tools.find((candidate) => candidate.name === 'check_pc');
    const module = made.modules.find((candidate) => candidate.id === 'doctor-check');
    if (tool === undefined || module === undefined) throw new Error('no check');
    const isPrivate = (): boolean => true;
    const plans = [0, 1].map(() => tool.plan({}, { ...ctx, isPrivate }));
    const recalled = vi.spyOn(s.service, 'withMemory');
    const noted = vi.spyOn(s.service, 'noteSeen');

    for (const planned of plans) {
      if (!planned.ok) throw new Error(planned.message);
      await module.run(planned.slots, runContext({ now: new Date(START) }));
    }

    expect(recalled.mock.calls.map(([, , secret]) => secret)).toEqual([true, true]);
    expect(noted.mock.calls.map(([, , secret]) => secret())).toEqual([true, true]);
    s.service.forget('task:task-1');
    expect(s.service.privacyOf('task:task-1')()).toBe(false);
  });

  it('makes the question of a fix out of the offer: the kind it is, the program it is done to, and fixed words for the record', async () => {
    const s = setup();
    await s.service.diagnose('task:task-1', new AbortController().signal);
    const planned = planOf(s, 'apply_fix', { fix: 'f1' });
    expect(planned).toMatchObject({
      ok: true,
      command: 'doctor-apply',
      slots: { scope: 'task:task-1', id: 'f1', kind: 'close-app', name: 'chrome' },
      gate: {
        kind: 'app.close',
        summary: 'Close chrome',
        audit: 'Close a program that the PC doctor found using a lot of the PC',
        target: { programs: ['chrome'] },
      },
    });
  });

  it('does not plan anything outside a task, or while it is switched off, or for an offer that is not there', async () => {
    const s = setup();
    const tool = family(s).tools[1];
    expect(tool?.plan({ fix: 'f1' }, { now: ctx.now })).toMatchObject({
      ok: false,
      message: 'The PC doctor can only be used inside a task.',
    });
    expect(planOf(s, 'apply_fix', { fix: 'f1' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('There is no such fix') as string,
    });
    await s.service.diagnose('task:task-1', new AbortController().signal);
    s.state.enabled = false;
    expect(planOf(s, 'apply_fix', { fix: 'f1' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('switched off') as string,
    });
    expect(planOf(s, 'check_pc', {})).toMatchObject({
      ok: false,
      message: expect.stringContaining('switched off') as string,
    });
  });

  it('asks nobody about a fix while another one is being applied, and says so', async () => {
    const s = setup();
    const signal = new AbortController().signal;
    await s.service.diagnose('task:other', signal);
    let release: (outcome: CloseOutcome) => void = () => undefined;
    s.world.closeBehaviour = () =>
      new Promise<CloseOutcome>((resolve) => {
        release = resolve;
      });
    const pending = s.service.apply('task:other', 'f1', { signal });
    await s.service.diagnose('task:task-1', signal);
    expect(planOf(s, 'apply_fix', { fix: 'f1' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('Another fix is being applied') as string,
    });
    release({ status: 'closed' });
    await pending;
  });

  it('does a fix only to the program that was put to the user, whatever the step says it is', async () => {
    const s = setup();
    await s.service.diagnose('task:task-1', new AbortController().signal);
    const apply = family(s).modules.find((module) => module.id === 'doctor-apply');
    if (apply === undefined) throw new Error('no module');
    for (const slots of [
      { scope: 'task:task-1', id: 'f1', kind: 'close-app', name: 'Code' },
      { scope: 'task:task-1', id: 'f1', kind: 'force-close-app', name: 'chrome' },
    ]) {
      const result = await apply.run(slots, runContext());
      expect(result).toMatchObject({ failed: true });
      expect(JSON.stringify(result.cards)).toContain('not offered any more');
    }
    expect(s.world.closes).toEqual([]);
    // The offer itself is untouched: the right step still takes it up.
    const right = await apply.run(
      { scope: 'task:task-1', id: 'f1', kind: 'close-app', name: 'chrome' },
      runContext(),
    );
    expect(right).not.toHaveProperty('failed');
    expect(s.world.closes).toHaveLength(1);
  });

  it('is told, with the last word of the step, that a no after the question stops it before anything is closed', async () => {
    const s = setup();
    await s.service.diagnose('task:task-1', new AbortController().signal);
    const apply = family(s).modules.find((module) => module.id === 'doctor-apply');
    if (apply === undefined) throw new Error('no module');
    const result = await apply.run(
      { scope: 'task:task-1', id: 'f1', kind: 'close-app', name: 'chrome' },
      { ...runContext(), beforeHandoff: () => Promise.resolve(false) },
    );
    expect(result).toMatchObject({ failed: true });
    expect(JSON.stringify(result.cards)).toContain('read-only mode may be on');
    expect(s.world.closes).toEqual([]);
  });

  it('asks the task for the hold of the helper as the fix begins, gives the helper the signal that it makes and lets it go (c-sec F1)', async () => {
    const s = setup();
    await s.service.diagnose('task:task-1', new AbortController().signal);
    const apply = family(s).modules.find((module) => module.id === 'doctor-apply');
    if (apply === undefined) throw new Error('no module');
    const events: string[] = [];
    const mode = new AbortController();
    s.world.closeBehaviour = (_request, given) => {
      events.push(given === mode.signal ? 'helper, held to the mode' : 'helper, not held');
      return Promise.resolve<CloseOutcome>({ status: 'closed' });
    };
    const result = await apply.run(
      { scope: 'task:task-1', id: 'f1', kind: 'close-app', name: 'chrome' },
      {
        ...runContext(),
        holdEffect: () => {
          events.push('hold');
          return {
            signal: mode.signal,
            endedByMode: () => false,
            release: () => {
              events.push('release');
            },
          };
        },
      },
    );
    expect(result).not.toHaveProperty('failed');
    expect(events).toEqual(['hold', 'helper, held to the mode', 'release']);
  });

  it('ends the helper of an approved fix when read-only mode is switched on after it was handed the job and before it closed anything, and says that it may be done in part (c-sec F1)', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('It was stopped.'), done],
    ]);
    let closed = false;
    let given: AbortSignal | undefined;
    s.world.closeBehaviour = (_request, signalOfHelper) => {
      given = signalOfHelper;
      return new Promise<CloseOutcome>((resolve, reject) => {
        // The user switches read-only mode on while PowerShell starts: nothing has been closed yet.
        built.settings.guardian.readOnly = true;
        // A helper that is not ended goes on to close the program a moment later.
        const timer = setTimeout(() => {
          closed = true;
          resolve({ status: 'closed' });
        }, 500);
        signalOfHelper.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(signalOfHelper.reason as Error);
          },
          { once: true },
        );
      });
    };
    await run(built);

    expect(given?.aborted).toBe(true);
    expect(closed).toBe(false);
    expect(s.world.closes).toHaveLength(1);
    expect(toldAfter(built, 2)).toContain('may have been done in part');
    expect(steps(built)[1]).toMatchObject({ state: 'failed' });
    // It is not tried again.
    expect(s.service.proposal('task:id-1', 'f1')?.status).toBe('unknown');
  });

  // c-wire F1 (P1): Guardian does not wait for a step when everything is stopped (a stop is not to be delayed), so what the doctor says of a fix that it was cut in the middle of was
  // thrown away with the step, and the user was told only that the task was stopped. The step that was being done when the stop came is told as one that may be done in part.
  it('tells the user, when everything is stopped while a fix is being carried out, that it may be done in part, and the model that it is not to be tried again', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
    ]);
    let given: AbortSignal | undefined;
    s.world.closeBehaviour = (_request, signalOfHelper) => {
      given = signalOfHelper;
      return new Promise<CloseOutcome>((_resolve, reject) => {
        // Esc is pressed while the helper is closing the program.
        built.stop.trigger('esc');
        signalOfHelper.addEventListener('abort', () => reject(signalOfHelper.reason as Error), {
          once: true,
        });
        if (signalOfHelper.aborted) reject(signalOfHelper.reason as Error);
      });
    };
    await run(built);

    expect(given?.aborted).toBe(true);
    expect(s.world.closes).toHaveLength(1);
    const step = steps(built)[1];
    expect(step?.state).toBe('stopped');
    expect(step?.summary).toBe(
      'Close chrome: stopped while it was being done, so it may be done in part',
    );
    expect(s.service.proposal('task:id-1', 'f1')?.status).toBe('unknown');
  });

  it('says only that the task was stopped when everything is stopped before a fix was begun', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
    ]);
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) => {
      if (asked.prompt.title === 'Close chrome') built.stop.trigger('esc');
      else asked.answer('approved');
    };
    await run(built);
    expect(s.world.closes).toEqual([]);
    expect(steps(built)[1]?.summary).toBe('Close chrome: stopped');
  });
});
