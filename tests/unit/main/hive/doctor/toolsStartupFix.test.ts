/**
 * Turning off what starts with Windows as the Queen has it (DO-08, the fix): the check offers to turn off the programs of a closed table that start from the user's own list, the model takes
 * an offer up by its id and by nothing else, Guardian asks the user about the change as a setting of Windows (always), the helper is asked for the identity that was read and no more, and
 * what the model is told of the result is what was verified. What must not happen: a program, an entry or a name that a model makes up, an offer of another check or task, a no that is
 * asked again, a rule of the user for the program that is not held, and a word of what an entry said of itself in what is said or kept.
 */
import { describe, expect, it } from 'vitest';
import { toolDefinition } from '@main/hive/tools/types';
import type { StartupOutcome } from '@main/hive/doctor/ports';
import { call, done, text } from '../tools/support/queenHarness';
import { identityOf, setup, startupItem, startupOf, type Setup } from './support';
import { ALLOW_LOOK, queenFor, run, steps, toldAfter, toolNames } from './queenSupport';

const TURN_OFF_SPOTIFY = 'Turn off Spotify when Windows starts';
const SPOTIFY = identityOf('Spotify');
const STEAM = identityOf('Steam', { valueKind: 'expand', prior: '020000000000000000000000' });

/** Spotify and Steam start from the user's own list and have an identity; OneDrive has one too and is not in the table. */
function withEntries(s: Setup): Setup {
  s.world.override = {
    startup: {
      status: 'ok',
      data: startupOf([
        startupItem('Spotify', { identity: SPOTIFY }),
        startupItem('Steam', { identity: STEAM }),
        startupItem('OneDrive', { identity: identityOf('OneDrive') }),
      ]),
    },
  };
  return s;
}

describe('a startup entry that the user turns off, from the check to the result that is told', () => {
  it('ends in an offer made of the reading, a question made of that offer, the change that was approved and the words of what was verified', async () => {
    const s = withEntries(setup());
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('Spotify no longer starts by itself.'), done],
    ]);
    await run(built, 'my pc takes forever to boot');

    // The way to take an offer up is there once a check has made one, and not before.
    expect(toolNames(built, 0)).toContain('check_startup');
    expect(toolNames(built, 0)).not.toContain('apply_fix');
    expect(toolNames(built, 1)).toContain('apply_fix');

    // The model was told what is offered, with the ids that it gives back, and what the user is asked.
    const checked = toldAfter(built, 1);
    expect(checked).toContain('Fix f1, f2: Turn off Spotify when Windows starts; Turn off Steam');
    expect(checked).toContain('Fixes that may be applied (the user is asked first):');
    expect(checked).toContain(`- f1: ${TURN_OFF_SPOTIFY}. Turns off the entry of Spotify`);
    // OneDrive is not in the table: it is told as what starts, and nothing is offered for it.
    expect(checked).not.toContain('f3:');
    // Nothing of the identity of an entry is said to the model: not the name in hex, not the fingerprint of the command, not how it was approved.
    for (const secret of [SPOTIFY.hexName, SPOTIFY.fingerprint, STEAM.fingerprint, STEAM.prior]) {
      expect(JSON.stringify(built.requests), secret).not.toContain(secret);
    }

    // The user was asked twice: to let the PC be looked at, and about the change, which is made of the offer.
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      ALLOW_LOOK,
      TURN_OFF_SPOTIFY,
    ]);
    // The question carries what Guardian says of a setting of Windows (that Beekeeper does not put it back) and then the offer, which says that the user can.
    const detail = built.approvals.asked[1]?.prompt.detail ?? '';
    expect(detail).toContain('A setting of Windows is not put back by Beekeeper.');
    expect(detail).toContain('Turns off the entry of Spotify in your startup list');
    expect(detail).toContain('but you can: it is the switch that Task Manager (Startup apps)');
    expect(detail).toContain('Another entry or another way of starting may still start it.');

    // What was changed is the identity of the entry that was read, and nothing more: no program, no path, no word of the doctor.
    expect(s.world.startups).toEqual([
      {
        source: 'run-user',
        hexName: SPOTIFY.hexName,
        valueKind: 'string',
        fingerprint: SPOTIFY.fingerprint,
        prior: 'none',
      },
    ]);
    // There was nothing to wait for and nothing to measure, and no program was closed.
    expect(s.world.closes).toEqual([]);
    expect(s.sleeps).toEqual([]);
    expect(s.world.reads).toEqual(['startup']);

    // The model is told what was verified, and what was not.
    const result = toldAfter(built, 2);
    expect(result).toContain(
      `${TURN_OFF_SPOTIFY}: done. That entry of your startup list is turned off, so Windows will not start it from there when you sign in.`,
    );
    expect(result).toContain('It does not close the program if it is open now');
    expect(result).toContain('Another entry or another way of starting may still start it');
    expect(result).toContain('I cannot measure what this does to the next sign-in.');
    expect(result).toContain('Task Manager > Startup apps, or Settings > Apps > Startup');
    expect(result).not.toMatch(/no longer starts|keeps running|faster/i);

    expect(steps(built).map((step) => [step.state, step.summary])).toEqual([
      ['done', expect.stringMatching(/^Check what starts with Windows on this PC: 1 warning/)],
      ['done', `${TURN_OFF_SPOTIFY}: the entry is turned off`],
    ]);
    expect(built.queen.manager.list()[0]).toMatchObject({ state: 'succeeded' });

    // The record says what kind of step it was, in fixed words: the program is not named in it. The newest is first.
    const decisions = built.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => entry.kind).reverse()).toEqual([
      'system.inspect',
      'system.setting',
    ]);
    expect(JSON.stringify(built.audit.recent())).not.toMatch(/spotify|steam/i);
  });

  it('asks the user about it as a setting of Windows whatever the level of autonomy is, and whatever the rule of the user for the program says', async () => {
    const s = withEntries(setup());
    const built = queenFor(
      s,
      [
        [call('check_startup', {}, 'a'), done],
        [call('apply_fix', { fix: 'f1' }, 'b'), done],
        [text('Done.'), done],
      ],
      {
        settings: {
          guardian: { autonomy: 'allow-list', appRules: [{ app: 'spotify', access: 'allow' }] },
        },
      },
    );
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title === TURN_OFF_SPOTIFY ? 'declined' : 'approved');
    await run(built, 'my pc takes forever to boot');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      ALLOW_LOOK,
      TURN_OFF_SPOTIFY,
    ]);
    expect(s.world.startups).toEqual([]);
  });

  it('holds the rule of the user for the program: one that says never makes the offer of that program a step that is refused, and the user is not asked', async () => {
    const s = withEntries(setup());
    const built = queenFor(
      s,
      [
        [call('check_startup', {}, 'a'), done],
        [call('apply_fix', { fix: 'f2' }, 'b'), done],
        [text('I could not.'), done],
      ],
      { settings: { guardian: { appRules: [{ app: 'steam', access: 'never' }] } } },
    );
    await run(built, 'my pc takes forever to boot');
    expect(toldAfter(built, 2)).toContain('This app is on the never-touch list.');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(s.world.startups).toEqual([]);
  });

  it('holds the rule of the user for the table key of the program, which is what Windows calls it, and not for its label', async () => {
    const s = setup();
    s.world.override = {
      startup: {
        status: 'ok',
        data: startupOf([
          startupItem('EpicGamesLauncher', { identity: identityOf('EpicGamesLauncher') }),
        ]),
      },
    };
    const built = queenFor(
      s,
      [
        [call('check_startup', {}, 'a'), done],
        [call('apply_fix', { fix: 'f1' }, 'b'), done],
        [text('I could not.'), done],
      ],
      { settings: { guardian: { appRules: [{ app: 'epicgameslauncher', access: 'never' }] } } },
    );
    await run(built, 'my pc takes forever to boot');
    expect(toldAfter(built, 1)).toContain('Turn off Epic Games Launcher when Windows starts');
    expect(toldAfter(built, 2)).toContain('This app is on the never-touch list.');
    expect(s.world.startups).toEqual([]);
  });
});

describe('what a model may not do with the offers of the startup check', () => {
  it('cannot name an entry, a program, a key or a name: an id and nothing else is accepted', async () => {
    const s = withEntries(setup());
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('apply_fix', { fix: 'Spotify' }, 'b'), done],
      [call('apply_fix', { fix: 'f1', name: 'Updater' }, 'c'), done],
      [call('apply_fix', { fix: 'f1', source: 'run-machine' }, 'd'), done],
      [call('apply_fix', { fix: 'f1', path: 'HKLM\\Software\\Microsoft' }, 'e'), done],
      [text('I could not.'), done],
    ]);
    await run(built, 'my pc takes forever to boot');
    for (const turn of [2, 3, 4, 5]) {
      expect(toldAfter(built, turn), `turn ${turn.toString()}`).toMatch(
        /bad arguments|not accepted/,
      );
    }
    expect(s.world.startups).toEqual([]);
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(toolDefinition(built.family.tools[1]!).parameters).toMatchObject({
      properties: { fix: { pattern: '^f\\d{1,4}$' } },
      additionalProperties: false,
    });
  });

  it('cannot take up an id that no check offered, and the user is not asked about it', async () => {
    const s = withEntries(setup());
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('apply_fix', { fix: 'f9' }, 'b'), done],
      [text('That did not work.'), done],
    ]);
    await run(built, 'my pc takes forever to boot');
    expect(toldAfter(built, 2)).toContain('There is no such fix in this task.');
    expect(built.approvals.asked).toHaveLength(1);
    expect(s.world.startups).toEqual([]);
  });

  it('cannot take up an offer that a newer check of the startup entries took back, and the offer of the newer one works', async () => {
    const s = withEntries(setup());
    // The second check finds Spotify's entry with another command: it is not the entry that was looked at, so the first offer is taken back and the new one has a new id (Steam keeps f2).
    let reads = 0;
    s.world.onRead = (part) => {
      if (part !== 'startup') return;
      reads += 1;
      if (reads === 2) {
        s.world.override = {
          startup: {
            status: 'ok',
            data: startupOf([
              startupItem('Spotify', {
                identity: identityOf('Spotify', { fingerprint: 'cd'.repeat(32) }),
              }),
              startupItem('Steam', { identity: STEAM }),
              startupItem('OneDrive', { identity: identityOf('OneDrive') }),
            ]),
          },
        };
      }
    };
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('check_startup', {}, 'b'), done],
      [call('apply_fix', { fix: 'f1' }, 'c'), done],
      [call('apply_fix', { fix: 'f3' }, 'd'), done],
      [text('Done.'), done],
    ]);
    await run(built, 'my pc takes forever to boot');
    expect(toldAfter(built, 3)).toContain('not offered any more');
    expect(toldAfter(built, 4)).toContain(`${TURN_OFF_SPOTIFY}: done.`);
    expect(s.world.startups).toHaveLength(1);
  });

  it('takes up the offer of a check of the startup entries after a check of the PC, which does not take it back', async () => {
    const s = withEntries(setup());
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('check_pc', {}, 'b'), done],
      [call('apply_fix', { fix: 'f1' }, 'c'), done],
      [text('Done.'), done],
    ]);
    await run(built, 'my pc takes forever to boot');
    expect(toldAfter(built, 3)).toContain(`${TURN_OFF_SPOTIFY}: done.`);
    expect(s.world.startups).toHaveLength(1);
    expect(s.world.closes).toEqual([]);
  });

  it('cannot take an offer up twice, and is not asked again after the user said no', async () => {
    const s = withEntries(setup());
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('apply_fix', { fix: 'f1' }, 'c'), done],
      [text('I left it as it is.'), done],
    ]);
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title === TURN_OFF_SPOTIFY ? 'declined' : 'approved');
    await run(built, 'my pc takes forever to boot');
    expect(toldAfter(built, 2)).toContain('The user said no');
    expect(toldAfter(built, 3)).toContain('You already tried exactly this');
    expect(
      built.approvals.asked.filter((asked) => asked.prompt.title === TURN_OFF_SPOTIFY),
    ).toHaveLength(1);
    expect(s.world.startups).toEqual([]);
    expect(steps(built)[1]).toMatchObject({ state: 'declined' });
  });

  // c-adv F3 (P1): a new check of the startup entries gave the same entry a new id, and the planner keeps a "no" by the call (the tool and the id), so the question was asked again with no word
  // from the user. An offer that stands keeps its id when the same entry is offered again.
  it('is not asked again, after a new check of the startup entries, about the entry that the user said no to: the same entry has the same offer', async () => {
    const s = withEntries(setup());
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('check_startup', {}, 'c'), done],
      [call('apply_fix', { fix: 'f1' }, 'd'), done],
      [text('I left it as it is.'), done],
    ]);
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title === TURN_OFF_SPOTIFY ? 'declined' : 'approved');
    await run(built, 'my pc takes forever to boot');
    expect(toldAfter(built, 2)).toContain('The user said no');
    // The second check tells the same ids for the same entries: Spotify is still f1 and Steam is still f2.
    const again = toldAfter(built, 3);
    expect(again).toContain(`- f1: ${TURN_OFF_SPOTIFY}.`);
    expect(again).toContain('- f2: Turn off Steam');
    expect(toldAfter(built, 4)).toContain('You already tried exactly this');
    expect(
      built.approvals.asked.filter((asked) => asked.prompt.title === TURN_OFF_SPOTIFY),
    ).toHaveLength(1);
    expect(s.world.startups).toEqual([]);
  });
  // c-adv 021735 F2: a check that could not read the list in between took the offers back, and the same entry had a new id at the next one: the user was asked again.
  it('is not asked again about the entry that the user said no to after a check that could not read the list', async () => {
    const s = withEntries(setup());
    let reads = 0;
    const data = s.world.override.startup;
    s.world.onRead = (part) => {
      if (part !== 'startup') return;
      reads += 1;
      s.world.override = {
        startup: reads === 2 ? { status: 'gap', gap: { part: 'startup', code: 'timeout' } } : data,
      };
    };
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('check_startup', {}, 'c'), done],
      [call('check_startup', {}, 'd'), done],
      [call('apply_fix', { fix: 'f3' }, 'e'), done],
      [text('I left it as it is.'), done],
    ]);
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title === TURN_OFF_SPOTIFY ? 'declined' : 'approved');
    await run(built, 'my pc takes forever to boot');
    expect(toldAfter(built, 3)).toContain('Could not read');
    expect(toldAfter(built, 4)).toContain(`- f3: ${TURN_OFF_SPOTIFY}.`);
    expect(toldAfter(built, 5)).toContain('You already said no to this step for this request');
    expect(
      built.approvals.asked.filter((asked) => asked.prompt.title === TURN_OFF_SPOTIFY),
    ).toHaveLength(1);
    expect(s.world.startups).toEqual([]);
  });

  it('is asked again about the entry that the user said no to when they say something new about it', async () => {
    const s = withEntries(setup());
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [call('check_startup', {}, 'c'), done],
      [call('apply_fix', { fix: 'f1' }, 'd'), done],
      [text('Done.'), done],
    ]);
    built.approvals.autoAnswer = null;
    let asks = 0;
    built.approvals.onAsk = (asked) => {
      if (asked.prompt.title !== TURN_OFF_SPOTIFY) {
        asked.answer('approved');
        return;
      }
      asks += 1;
      if (asks === 1) {
        built.queen.manager.amend(
          built.queen.manager.list()[0]?.id ?? '',
          'actually, turn Spotify off after all',
        );
        asked.answer('declined');
        return;
      }
      asked.answer('approved');
    };
    await run(built, 'my pc takes forever to boot');
    expect(asks).toBe(2);
    expect(s.world.startups).toHaveLength(1);
  });
});

describe('what the model is told when the entry could not be turned off, or was not as it was looked at', () => {
  const told = async (outcome: StartupOutcome) => {
    const s = withEntries(setup());
    s.world.startupBehaviour = () => Promise.resolve(outcome);
    const built = queenFor(s, [
      [call('check_startup', {}, 'a'), done],
      [call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('Done.'), done],
    ]);
    await run(built, 'my pc takes forever to boot');
    return { s, built, words: toldAfter(built, 2) };
  };

  it('says that the entry was off already, and that nothing was done', async () => {
    const { words, built } = await told({ status: 'already-off' });
    expect(words).toContain(
      `${TURN_OFF_SPOTIFY}: that entry was already turned off, so there was nothing to do.`,
    );
    expect(steps(built)[1]).toMatchObject({ state: 'done' });
  });

  it('says that it did not work when the entry does not read as off, and the step is one that did not work', async () => {
    const { words, built } = await told({ status: 'not-confirmed' });
    expect(words).toContain('it did not work. I tried, but the entry still reads as on.');
    expect(steps(built)[1]).toMatchObject({ state: 'failed' });
  });

  it('says that it does not know when it was cut off, and where to look', async () => {
    const { words, built } = await told({ status: 'unknown' });
    expect(words).toContain('so I do not know whether the entry was turned off');
    expect(words).toContain('Look in Task Manager > Startup apps');
    expect(steps(built)[1]).toMatchObject({ state: 'failed' });
  });

  it.each(['changed', 'denied'] as const)(
    'says that nothing was changed when the helper said %s',
    async (status) => {
      const { words, built } = await told({ status });
      expect(words).toContain('nothing was changed');
      expect(steps(built)[1]).toMatchObject({ state: 'failed' });
    },
  );

  it('tells a change that the entry is not what was looked at with the way on: check again', async () => {
    const { words } = await told({ status: 'changed' });
    expect(words).toContain('That entry is not what I looked at any more');
    expect(words).toContain('Check what starts with Windows again.');
  });
});

describe('what the tools say of the startup fix to the model', () => {
  it('names the offers of the startup check in the description of apply_fix, and in the description of check_startup says that it offers them', () => {
    const s = setup();
    const built = queenFor(s, []);
    const apply = built.family.tools.find((tool) => tool.name === 'apply_fix');
    const check = built.family.tools.find((tool) => tool.name === 'check_startup');
    expect(apply?.description).toContain('check_startup');
    expect(apply?.description).toMatch(/cannot be measured/);
    expect(check?.description).toContain('apply_fix');
    expect(check?.description).not.toMatch(
      /cannot turn an entry off|changes nothing and it cannot/,
    );
  });
});
