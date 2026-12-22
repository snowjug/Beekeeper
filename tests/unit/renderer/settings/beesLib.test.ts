import { describe, expect, it } from 'vitest';
import { CUSTOM_KITS, EGRESS_KITS, READER_KITS, type CustomBee } from '@shared/hive/agents/custom';
import { KITS } from '@shared/hive/agents/kits';
import {
  beeOf,
  blankDraft,
  draftOf,
  KIT_INFO,
  kitBlocked,
  MARK_WORDS,
  marksOf,
  problemsOf,
  promptLength,
  stepChoices,
  toggleKit,
  toolsText,
  type Draft,
} from '@renderer/settings/lib/bees';

// AG-14: the words and the choices of the page of the bees of the user, as pure functions: what each tool is called, which tools may be together, what is wrong with a bee that is being written.

const bee = (extra: Partial<CustomBee> = {}): CustomBee => ({
  id: 'bk3j9x',
  name: 'Standup',
  purpose: 'Writes my daily standup note.',
  prompt: '',
  kits: ['notes'],
  maxSteps: 4,
  enabled: true,
  ...extra,
});

const draft = (extra: Partial<Draft> = {}): Draft => ({ ...draftOf(bee()), ...extra });

/** A key, made here so that no literal that looks like a secret is committed. */
const KEY = ['sk', 'proj', 'abcdefghij'.repeat(4)].join('-');
/** Keys that fit in a name (at most 24 letters, digits, blanks and hyphens): the id of an access key, and a token of the shape that OpenAI gives. */
const ACCESS_KEY_ID = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const TOKEN_NAME = ['sk', 'abcdefghijklmnop'].join('-');

describe('the tools that a bee of the user may be given, in words', () => {
  it('are told for every kit that may be given, with a title and what it does, and for no other', () => {
    expect(Object.keys(KIT_INFO).sort()).toEqual([...CUSTOM_KITS].sort());
    for (const kit of CUSTOM_KITS) {
      expect(KIT_INFO[kit].title.length, kit).toBeGreaterThan(2);
      expect(KIT_INFO[kit].words.length, kit).toBeGreaterThan(10);
    }
    expect(new Set(CUSTOM_KITS.map((kit) => KIT_INFO[kit].title)).size).toBe(CUSTOM_KITS.length);
  });

  it('say, for each kit, whether it uses the internet, the browser or the mail app, reads this PC, or does things, as the kits are made', () => {
    for (const kit of CUSTOM_KITS) {
      expect(KIT_INFO[kit].marks.includes('internet'), kit).toBe(
        (EGRESS_KITS as readonly string[]).includes(kit),
      );
      expect(KIT_INFO[kit].marks.includes('reads'), kit).toBe(
        (READER_KITS as readonly string[]).includes(kit),
      );
    }
    for (const kit of ['launch', 'timers', 'notes', 'settings', 'mail'] as const) {
      expect(KIT_INFO[kit].marks, kit).toContain('acts');
    }
    for (const kit of ['calc', 'web-lookup', 'web', 'local-info'] as const) {
      expect(KIT_INFO[kit].marks, kit).not.toContain('acts');
    }
    // The tools that each kit has are the ones that the kits of the Hive name: nothing is told of a kit that has none.
    for (const kit of CUSTOM_KITS) expect(KITS[kit].tools.length, kit).toBeGreaterThan(0);
  });

  it('tell, of the notes and of the timers, that the bee is told what it deleted and what it cancelled', () => {
    expect(KIT_INFO.notes.words).toMatch(/told what the note said/i);
    expect(KIT_INFO.timers.words).toMatch(/told what it was called/i);
  });

  it('are given the marks of all of them for a bee, each once', () => {
    expect(marksOf(['notes', 'timers'])).toEqual(['reads', 'acts']);
    expect(marksOf(['local-info', 'calc'])).toEqual(['reads']);
    expect(marksOf(['web', 'launch'])).toEqual(['internet', 'acts']);
    expect(marksOf(['mail'])).toEqual(['internet', 'acts']);
    expect(marksOf(['calc', 'web'])).toEqual(['internet']);
    expect(marksOf(['calc'])).toEqual([]);
    expect(Object.keys(MARK_WORDS).sort()).toEqual(['acts', 'internet', 'reads']);
    expect(MARK_WORDS.internet).toMatch(/internet.*browser.*mail app/i);
  });

  it('are listed by their titles, in the order that the kits are offered and not in the order that they were chosen', () => {
    expect(toolsText(bee({ kits: ['notes', 'timers'] }))).toBe(
      `${KIT_INFO.timers.title}, ${KIT_INFO.notes.title}`,
    );
    expect(toolsText(bee({ kits: ['calc'] }))).toBe(KIT_INFO.calc.title);
  });
});

describe('which tools may be together', () => {
  it('says that a tool that reads this PC is not with one that can carry words out, and the other way round, and says why', () => {
    expect(kitBlocked(['local-info'], 'web')).toMatch(/reads this PC/i);
    expect(kitBlocked(['local-info'], 'launch')).not.toBeNull();
    expect(kitBlocked(['local-info'], 'mail')).toMatch(/mail app/i);
    expect(kitBlocked(['web-lookup'], 'local-info')).toMatch(/internet|browser/i);
    expect(kitBlocked(['launch'], 'local-info')).not.toBeNull();
    expect(kitBlocked(['mail'], 'timers')).toMatch(/mail app/i);
    // The notes and the timers tell what they delete and cancel: they read this PC as much as the system does.
    expect(kitBlocked(['notes'], 'launch')).toMatch(/reads this PC/i);
    expect(kitBlocked(['timers'], 'web-lookup')).toMatch(/reads this PC/i);
    expect(kitBlocked(['web'], 'notes')).toMatch(/uses the internet/i);
    expect(kitBlocked(['notes', 'timers'], 'local-info')).toBeNull();
    expect(kitBlocked(['mail', 'launch'], 'web')).toBeNull();
    expect(kitBlocked([], 'local-info')).toBeNull();
    expect(kitBlocked(['local-info'], 'notes')).toBeNull();
    expect(kitBlocked(['local-info'], 'calc')).toBeNull();
    expect(kitBlocked(['web'], 'settings')).toBeNull();
  });

  it('is never in the way of a tool that is already chosen: it can always be taken off', () => {
    expect(toggleKit(['local-info', 'notes'], 'local-info')).toEqual(['notes']);
    expect(toggleKit(['web', 'calc'], 'web')).toEqual(['calc']);
  });

  it('adds a tool in the order that the kits are offered, and refuses one that would break the wall', () => {
    expect(toggleKit(['timers'], 'calc')).toEqual(['calc', 'timers']);
    expect(toggleKit(['notes'], 'local-info')).toEqual(['local-info', 'notes']);
    expect(toggleKit(['local-info'], 'web')).toEqual(['local-info']);
    expect(toggleKit(['launch', 'mail'], 'local-info')).toEqual(['launch', 'mail']);
    expect(toggleKit(['notes'], 'launch')).toEqual(['notes']);
  });
});

describe('what is wrong with a bee that is being written', () => {
  it('is nothing for a bee that is well formed', () => {
    expect(problemsOf(draft(), [])).toEqual({});
    expect(beeOf(draft(), 'bk3j9x')).toEqual(bee());
  });

  it.each([
    ['no name', { name: '' }, 'name', /name/i],
    ['a name of blanks', { name: '   ' }, 'name', /name/i],
    ['a sign in the name', { name: 'Pay$roll' }, 'name', /letters/i],
    ['an accent in the name', { name: 'Caf\u00e9' }, 'name', /letters/i],
    ['a name of one letter', { name: 'A' }, 'name', /2 to 24/],
    ['a name that is too long', { name: 'A'.repeat(25) }, 'name', /2 to 24/],
    ['a key in the name', { name: ACCESS_KEY_ID }, 'name', /looks like a password or a key/i],
    ['a token in the name', { name: TOKEN_NAME }, 'name', /looks like a password or a key/i],
    ['no purpose', { purpose: '' }, 'purpose', /one line|what the bee is for/i],
    ['a purpose that is too long', { purpose: 'x'.repeat(201) }, 'purpose', /200/],
    ['a purpose of two lines', { purpose: 'one\ntwo' }, 'purpose', /one line/i],
    [
      'a secret in the purpose',
      { purpose: 'My password: hunter2swordfish' },
      'purpose',
      /looks like a password or a key/i,
    ],
    ['instructions that are too long', { prompt: 'x'.repeat(801) }, 'prompt', /800/],
    [
      'a secret in the instructions',
      { prompt: `Use the key ${KEY}` },
      'prompt',
      /looks like a password or a key/i,
    ],
    ['instructions with a hidden letter', { prompt: 'a\u200bb' }, 'prompt', /plain text/i],
    ['no tool', { kits: [] }, 'kits', /at least one/i],
  ] as const)('says so for %s', (_what, change, field, words) => {
    const problems = problemsOf(draft(change as Partial<Draft>), []);
    expect(Object.keys(problems)).toEqual([field]);
    expect(problems[field]).toMatch(words);
    expect(beeOf(draft(change as Partial<Draft>), 'bk3j9x')).toBeNull();
  });

  it('says so for a name that another of the bees has, whatever the capitals, and not for the name of the bee that is being changed', () => {
    const others = [bee({ id: 'bk3j9y', name: 'Standup' })];
    expect(problemsOf(draft({ name: 'STANDUP' }), others).name).toMatch(/already/i);
    expect(problemsOf(draft({ id: 'bk3j9x', name: 'Standup' }), [bee()]).name).toBeUndefined();
    expect(problemsOf(draft({ id: 'bk3j9x', name: 'Standup' }), [bee({ id: 'bk3j9x' })])).toEqual(
      {},
    );
  });

  it('says so for tools that are not allowed together, though the page does not let them be chosen', () => {
    const problems = problemsOf(draft({ kits: ['local-info', 'web'] }), []);
    expect(problems.kits).toMatch(/reads this PC/i);
  });

  it('gives a blank draft with the tools to choose and a few steps, and a bee as a draft that is the bee', () => {
    expect(blankDraft()).toEqual({
      id: null,
      name: '',
      purpose: '',
      prompt: '',
      kits: [],
      maxSteps: 4,
      enabled: true,
    });
    expect(beeOf(draftOf(bee({ prompt: 'Be brief.', maxSteps: 7 })), 'bk3j9x')).toEqual(
      bee({ prompt: 'Be brief.', maxSteps: 7 }),
    );
  });

  it('trims the name, the purpose and the instructions, and takes the line breaks of Windows and the tabs that were pasted', () => {
    const made = beeOf(
      draft({ name: '  Stand up  ', purpose: '  Writes\tit.  ', prompt: '  one\r\ntwo\tthree  ' }),
      'bk3j9x',
    );
    expect(made).toMatchObject({
      name: 'Stand up',
      purpose: 'Writes it.',
      prompt: 'one\ntwo three',
    });
    expect(problemsOf(draft({ prompt: 'a\tb', purpose: 'x\ty' }), [])).toEqual({});
  });

  it('says so for a control character that was pasted into the instructions, and for a line of the purpose that is not one', () => {
    expect(problemsOf(draft({ prompt: 'a\u0001b' }), []).prompt).toMatch(/plain text/i);
    expect(problemsOf(draft({ purpose: 'a\u007fb' }), []).purpose).toMatch(/one line/i);
  });

  it('counts the instructions as the check does, so that the number on the page is the one that is refused', () => {
    expect(promptLength('')).toBe(0);
    expect(promptLength('  abc  ')).toBe(3);
    expect(promptLength('a\r\nb')).toBe(3);
    expect(promptLength('x'.repeat(800))).toBe(800);
    expect(problemsOf(draft({ prompt: 'x'.repeat(800) }), []).prompt).toBeUndefined();
    expect(problemsOf(draft({ prompt: 'x'.repeat(801) }), []).prompt).toMatch(/800/);
    expect(promptLength('x'.repeat(801))).toBe(801);
  });
});

describe('the number of steps', () => {
  it('is offered from one to eight, the usual four marked, and the schema takes just those', () => {
    const choices = stepChoices();
    expect(choices.map((choice) => choice.value)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(choices.filter((choice) => choice.label.includes('(default)'))).toEqual([
      { value: '4', label: '4 steps (default)' },
    ]);
    expect(choices[0]?.label).toBe('1 step');
    for (const choice of choices) {
      expect(
        beeOf(draft({ maxSteps: Number(choice.value) }), 'bk3j9x'),
        choice.value,
      ).not.toBeNull();
    }
    expect(beeOf(draft({ maxSteps: 9 }), 'bk3j9x')).toBeNull();
    expect(beeOf(draft({ maxSteps: 0 }), 'bk3j9x')).toBeNull();
  });
});
