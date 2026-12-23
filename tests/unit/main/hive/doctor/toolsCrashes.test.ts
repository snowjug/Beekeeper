/**
 * The doctor's check of the programs that crashed or froze (DO-05) as the Queen has it: a program that keeps crashing is taken as a task, the model asks for the check, Guardian asks the
 * user once to let the PC be looked at, and what is found (with the ids that it stands on) is told to the model with what was not read. Nothing is offered and nothing is changed.
 */
import { describe, expect, it } from 'vitest';
import { kitOfTool, QUEEN_ONLY_TOOLS } from '@shared/hive/agents/kits';
import { describeNotReadCrashes } from '@shared/hive/doctor/describe';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { call, done, text } from '../tools/support/queenHarness';
import { runContext } from '../../commands/helpers';
import { crashesReading, crashGroup, gap, setup, START, type Setup } from './support';
import { ALLOW_LOOK, queenFor, run, steps, toldAfter, toolNames } from './queenSupport';

function withCrashes(s: Setup): Setup {
  s.world.override = {
    crashes: { status: 'ok', data: crashesReading([crashGroup({ count: 5 })], {}, START) },
  };
  return s;
}

describe('a program that keeps crashing or freezing', () => {
  it('is taken as a task while the doctor is on, and not while it is off, or for another device', () => {
    const on = queenFor(setup(), []);
    for (const request of [
      'chrome keeps crashing',
      'why does word keep closing',
      'my games are freezing',
      'which programs crashed',
      'outlook is not responding',
      'check for crashed apps',
      // c-docs 070835 F1: the requests of the Windows checklist, step 9.
      'why does rundll32 keep crashing',
    ]) {
      expect(on.queen.port.takes(request), request).toBe(true);
    }
    for (const request of [
      'my phone apps keep crashing',
      'why does the stock market keep crashing',
      'why does the shop keep closing early',
    ]) {
      expect(on.queen.port.takes(request), request).toBe(false);
    }
    const off = queenFor(setup(), [], { settings: { doctor: { enabled: false } } });
    expect(off.queen.port.takes('chrome keeps crashing')).toBe(false);
  });

  it('is checked on request: asked once, read once, told with the evidence and what was not read, and nothing to approve', async () => {
    const s = withCrashes(setup());
    const built = queenFor(s, [
      [call('check_crashes', {}, 'a'), done],
      [text('Chrome keeps crashing.'), done],
    ]);
    await run(built, 'chrome keeps crashing');
    expect(toolNames(built, 0)).toContain('check_crashes');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(s.world.reads).toEqual(['crashes']);
    const told = toldAfter(built, 1);
    expect(told).toContain('Crash check: 1 warning or note.');
    expect(told).toContain('Warning: chrome keeps crashing.');
    expect(told).toContain('- ap.crash.1: chrome crashing: 5 crashes on 1 day');
    expect(told).toContain(describeNotReadCrashes());
    expect(told).not.toContain('Fixes that may be applied');
    expect(steps(built).map((step) => step.state)).toEqual(['done']);
  });

  it('has a gap and no quiet answer when the log could not be read', async () => {
    const s = setup();
    s.world.override = { crashes: gap('application-log', 'denied') };
    const built = queenFor(s, [
      [call('check_crashes', {}, 'a'), done],
      [text('I could not read it.'), done],
    ]);
    await run(built, 'which programs crashed');
    const told = toldAfter(built, 1);
    expect(told).toContain('Could not read: the application log (Windows did not allow it).');
    expect(told).not.toContain('no program that keeps crashing');
  });

  it('is the Queen’s alone, and no kit of a bee has it', () => {
    expect(QUEEN_ONLY_TOOLS).toContain('check_crashes');
    expect(kitOfTool('check_crashes')).toBeNull();
  });

  it('reads nothing when the doctor is switched off, and the command says so', async () => {
    const s = setup();
    const family = createDoctorTools({ service: s.service, enabled: () => true });
    const module = family.modules.find((one) => one.id === 'doctor-crashes');
    if (module === undefined) throw new Error('no module');
    s.state.enabled = false;
    const result = await module.run({}, runContext());
    expect(JSON.stringify(result.cards)).toContain('switched off');
    expect(s.world.reads).toEqual([]);
  });
});
