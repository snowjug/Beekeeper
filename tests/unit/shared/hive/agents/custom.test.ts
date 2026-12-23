import { describe, expect, it } from 'vitest';
import { ACTION_CATALOG, riskRank, type ActionKind } from '@shared/guardian/actions';
import {
  CUSTOM_KITS,
  CustomBeeSchema,
  CustomBeesSchema,
  changedBees,
  compileCustomBee,
  customRolesOf,
  EGRESS_KITS,
  KITS_NOT_OFFERED,
  MAX_CUSTOM_BEES,
  newBeeId,
  READER_KITS,
  recoverBees,
  type CustomBee,
} from '@shared/hive/agents/custom';
import { KITS, kindsOfKits, TOOL_KITS } from '@shared/hive/agents/kits';
import { BUILTIN_ROLES, limitsOf, mayRunBeside, roleOf } from '@shared/hive/agents/roles';

// AG-14: a bee that the user made. It is data that is compiled into a role at every use, and what a role may do is told by its kits alone: the words that the user wrote can only narrow what a bee does.

const bee = (extra: Partial<CustomBee> = {}): CustomBee => ({
  id: 'bk3j9x',
  name: 'Standup',
  purpose: 'Writes my daily standup note from what I tell it.',
  prompt: 'Keep it to three short lines.',
  kits: ['notes', 'timers'],
  maxSteps: 4,
  enabled: true,
  ...extra,
});

const accepted = (value: unknown): boolean => CustomBeeSchema.safeParse(value).success;

describe('what a bee that the user made may be', () => {
  it('is a well formed record, and nothing else: a field that is not one of them is refused', () => {
    expect(accepted(bee())).toBe(true);
    expect(accepted({ ...bee(), mode: 'deliberate' })).toBe(false);
    expect(accepted({ ...bee(), ceiling: 'high' })).toBe(false);
    expect(accepted({ ...bee(), network: false })).toBe(false);
    expect(accepted({ ...bee(), capabilities: ['screen'] })).toBe(false);
  });

  it.each([
    ['a name of a built-in bee as an id', { id: 'worker' }],
    ['an id that has words in it', { id: 'standup' }],
    ['an id with a capital', { id: 'Bk3j9x' }],
    ['an id that is too long', { id: 'bk3j9x2' }],
    ['an id that is too short', { id: 'bk3j9' }],
    ['an id that does not begin with b', { id: 'ck3j9x' }],
  ])('is refused with %s', (_what, extra) => {
    expect(accepted(bee(extra as Partial<CustomBee>))).toBe(false);
  });

  it.each([
    ['one letter', 'A'],
    ['more than 24 characters', 'A'.repeat(25)],
    ['a letter that only looks like one (a Cyrillic а)', 'P\u0430yroll'],
    ['an accent', 'Caf\u00e9'],
    ['a joiner that cannot be seen', 'Pay\u200broll'],
    ['two blanks in a row', 'Pay  roll'],
    ['a blank at the end', 'Payroll '],
    ['a hyphen at the beginning', '-Payroll'],
    ['a line break', 'Pay\nroll'],
    ['a sign', 'Pay$roll'],
    ['the empty text', ''],
  ])('has no name of %s', (_what, name) => {
    expect(accepted(bee({ name }))).toBe(false);
  });

  it.each(['Standup', 'Weather 2', 'My-bee', 'Ab', 'A'.repeat(24)])('has the name %s', (name) => {
    expect(accepted(bee({ name }))).toBe(true);
  });

  it('says what it is for in one short line of plain text', () => {
    expect(accepted(bee({ purpose: '' }))).toBe(false);
    expect(accepted(bee({ purpose: 'x'.repeat(201) }))).toBe(false);
    expect(accepted(bee({ purpose: 'x'.repeat(200) }))).toBe(true);
    expect(accepted(bee({ purpose: 'one\ntwo' }))).toBe(false);
    expect(accepted(bee({ purpose: 'one\ttwo' }))).toBe(false);
    expect(accepted(bee({ purpose: 'hidden\u200btext' }))).toBe(false);
    expect(accepted(bee({ purpose: 'tag\u{e0041}' }))).toBe(false);
  });

  it('has instructions of plain text, with line breaks, and no more than 800 characters, and may have none', () => {
    expect(accepted(bee({ prompt: '' }))).toBe(true);
    expect(accepted(bee({ prompt: 'a\nb\n\nc' }))).toBe(true);
    expect(accepted(bee({ prompt: 'x'.repeat(800) }))).toBe(true);
    expect(accepted(bee({ prompt: 'x'.repeat(801) }))).toBe(false);
    expect(accepted(bee({ prompt: 'a\u0000b' }))).toBe(false);
    expect(accepted(bee({ prompt: 'a\u200bb' }))).toBe(false);
    expect(accepted(bee({ prompt: 'a\u001bb' }))).toBe(false);
  });

  it('has instructions with no tab, no delete character and no other control character, and keeps a no-break space', () => {
    for (const prompt of ['a\tb', 'a\u0001b', 'a\u007fb', 'a\u0085b', 'a\u009fb']) {
      expect(accepted(bee({ prompt })), JSON.stringify(prompt)).toBe(false);
    }
    expect(accepted(bee({ prompt: 'a b\u00a0c' }))).toBe(true);
  });

  it('has no purpose and no instructions that hold a secret: the words go to a language model, and a bee is not the place for a key or a password', () => {
    // The key is made here, so that no literal that looks like a secret is committed.
    const key = ['sk', 'proj', 'abcdefghij'.repeat(4)].join('-');
    for (const words of [
      `Use the key ${key}`,
      'My password: hunter2swordfish',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789',
    ]) {
      expect(accepted(bee({ purpose: words })), words).toBe(false);
      expect(accepted(bee({ prompt: words })), words).toBe(false);
    }
    // Words about secrets are no secret, and a plain bee is still a bee.
    expect(accepted(bee({ prompt: 'Never read out my passwords or my PIN.' }))).toBe(true);
    expect(accepted(bee({ purpose: 'Tells me when my password is old.' }))).toBe(true);
  });

  it('has no name that is a key: the name goes to the models too, and a key fits in 24 letters', () => {
    // Made here, so that no literal that looks like a secret is committed.
    const accessKeyId = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
    const token = ['sk', 'abcdefghijklmnop'].join('-');
    for (const name of [accessKeyId, token]) {
      expect(accepted(bee({ name })), name).toBe(false);
    }
    expect(accepted(bee({ name: 'Password check' }))).toBe(true);
    expect(accepted(bee({ name: 'Task-key 2' }))).toBe(true);
  });

  it('has between one and eight steps', () => {
    for (const maxSteps of [0, 9, 1.5, -1, Number.NaN]) {
      expect(accepted(bee({ maxSteps })), String(maxSteps)).toBe(false);
    }
    for (const maxSteps of [1, 8]) expect(accepted(bee({ maxSteps }))).toBe(true);
  });

  it('has tools from the kits that a bee of the user may be given, each once, and at least one', () => {
    expect(accepted(bee({ kits: [] }))).toBe(false);
    expect(accepted(bee({ kits: ['notes', 'notes'] }))).toBe(false);
    for (const kit of [
      'close',
      'erase',
      'power',
      'screen',
      'window',
      'memory',
      'doctor',
      'developer',
    ]) {
      expect(accepted(bee({ kits: [kit as never] })), kit).toBe(false);
    }
    expect(accepted(bee({ kits: ['nonsense' as never] }))).toBe(false);
    for (const kit of CUSTOM_KITS) expect(accepted(bee({ kits: [kit] })), kit).toBe(true);
  });

  it('has the line breaks of Windows made line feeds, and is kept so', () => {
    const parsed = CustomBeeSchema.parse(bee({ prompt: 'one\r\ntwo\rthree' }));
    expect(parsed.prompt).toBe('one\ntwo\nthree');
  });

  it('is on or off, and says which', () => {
    expect(accepted({ ...bee(), enabled: undefined })).toBe(false);
    expect(accepted(bee({ enabled: false }))).toBe(true);
  });
});

describe('the kits that are not offered', () => {
  it('are every kit that is not one that a bee of the user may have: a kit that is added is not offered until it is allowed here', () => {
    expect([...KITS_NOT_OFFERED].sort()).toEqual(
      [
        'close',
        'developer',
        'doctor',
        'erase',
        'look',
        'memory',
        'power',
        'screen',
        'window',
      ].sort(),
    );
    expect([...CUSTOM_KITS, ...KITS_NOT_OFFERED].sort()).toEqual([...TOOL_KITS].sort());
  });
});

describe('the wall between what a bee reads of the user and what it can hand to the internet', () => {
  it('names the tools that read the user and the tools that can carry words out, with the opening of a site or a search in the browser and the draft of an e-mail among those that carry', () => {
    expect([...READER_KITS].sort()).toEqual(['local-info', 'notes', 'timers']);
    expect([...EGRESS_KITS].sort()).toEqual(['launch', 'mail', 'web', 'web-lookup']);
    // `launch` has the tools that hand words to the browser of the user, and `mail` the one that hands a draft to whatever opens `mailto:` (which may be a site): that is the reason that they carry.
    expect(KITS.launch.tools).toEqual(expect.arrayContaining(['search_web', 'open_website']));
    expect(KITS.mail.tools).toEqual(['compose_email']);
    // No kit is both, and the kits that are neither are the ones that touch nothing of the user and carry nothing out.
    expect(READER_KITS.filter((kit) => (EGRESS_KITS as readonly string[]).includes(kit))).toEqual(
      [],
    );
    const neither = CUSTOM_KITS.filter(
      (kit) =>
        !(READER_KITS as readonly string[]).includes(kit) &&
        !(EGRESS_KITS as readonly string[]).includes(kit),
    );
    expect(neither).toEqual(['calc', 'settings']);
  });

  it.each([
    [['local-info', 'web']],
    [['local-info', 'web-lookup']],
    [['local-info', 'launch']],
    [['local-info', 'mail']],
    [['notes', 'launch']],
    [['notes', 'web-lookup']],
    [['notes', 'web']],
    [['notes', 'mail']],
    [['timers', 'launch']],
    [['timers', 'web-lookup']],
    [['timers', 'web']],
    [['timers', 'mail']],
    [['calc', 'local-info', 'notes', 'launch']],
    [['web', 'notes', 'local-info']],
    [['local-info', 'notes', 'mail', 'settings']],
  ])('refuses the kits %j together: a bee that reads this PC does not carry words out', (kits) => {
    expect(accepted(bee({ kits: kits as CustomBee['kits'] }))).toBe(false);
  });

  it.each([
    [['timers', 'notes']],
    [['local-info', 'notes', 'timers']],
    [['calc', 'timers', 'settings']],
    [['web', 'calc']],
    [['web-lookup', 'mail']],
    [['launch', 'mail', 'web', 'web-lookup', 'calc', 'settings']],
    [['calc', 'settings', 'local-info']],
  ])('accepts the kits %j', (kits) => {
    expect(accepted(bee({ kits: kits as CustomBee['kits'] }))).toBe(true);
  });
});

describe('the bees of a user, as a list', () => {
  it('has at most six, each with an id and a name of its own (a name is the same in capitals)', () => {
    const six = Array.from({ length: MAX_CUSTOM_BEES }, (_, at) =>
      bee({ id: `bk3j9${at}`, name: `Bee ${at}` }),
    );
    expect(CustomBeesSchema.safeParse(six).success).toBe(true);
    expect(
      CustomBeesSchema.safeParse([...six, bee({ id: 'bk3j9z', name: 'Seventh' })]).success,
    ).toBe(false);
    expect(CustomBeesSchema.safeParse([bee(), bee({ name: 'Other' })]).success).toBe(false);
    expect(CustomBeesSchema.safeParse([bee(), bee({ id: 'bk3j9y' })]).success).toBe(false);
    expect(
      CustomBeesSchema.safeParse([bee(), bee({ id: 'bk3j9y', name: 'STANDUP' })]).success,
    ).toBe(false);
  });
});

describe('the role that a bee is compiled into', () => {
  const role = (extra: Partial<CustomBee> = {}) => {
    const compiled = compileCustomBee(bee(extra));
    if (compiled === null) throw new Error('the bee does not compile');
    return compiled;
  };

  it('is named, shown and told in the words "(custom bee)", so that no name passes for a built-in bee', () => {
    for (const name of ['Worker Bee', 'Guardian Bee', 'Queen', 'Memory Bee', 'Scout']) {
      const compiled = role({ name });
      expect(compiled.name).toBe(`${name} (custom bee)`);
      expect(BUILTIN_ROLES.map((one) => one.name)).not.toContain(compiled.name);
    }
    expect(role().id).toBe('bk3j9x');
    expect(role().custom).toBe(true);
    expect(roleOf('bk3j9x')).toBeUndefined();
  });

  it('has the purpose as the user wrote it, and the instructions after words that say whose they are and that the rules come first', () => {
    const compiled = role({ prompt: 'Keep it to three short lines.' });
    expect(compiled.purpose).toBe('Writes my daily standup note from what I tell it.');
    expect(compiled.prompt).toContain('Keep it to three short lines.');
    expect(compiled.prompt.indexOf('Keep it to three short lines.')).toBeGreaterThan(40);
    expect(compiled.prompt).toMatch(/the user wrote/i);
    // No instructions: the bee still has words that say what it is.
    expect(role({ prompt: '' }).prompt).toMatch(/custom bee|bee that the user made/i);
  });

  it.each([
    [['launch'], true],
    [['web'], true],
    [['web-lookup'], true],
    [['mail'], true],
    [['calc', 'launch', 'settings'], true],
    [['local-info'], false],
    [['notes', 'timers', 'settings'], false],
    [['calc'], false],
  ])('may use the internet, as the wall counts it, with the kits %j: %s', (kits, network) => {
    expect(role({ kits: kits as CustomBee['kits'] }).network).toBe(network);
  });

  it('is never more than the highest risk of what its kits may ask, which for the kits that are allowed is at most medium', () => {
    const ceilings = {
      calc: 'observe',
      'local-info': 'observe',
      launch: 'low',
      timers: 'low',
      notes: 'medium',
      mail: 'medium',
      web: 'medium',
    } as const;
    for (const [kit, ceiling] of Object.entries(ceilings)) {
      const compiled = role({ kits: [kit as CustomBee['kits'][number]] });
      expect(compiled.ceiling, kit).toBe(ceiling);
    }
    for (const kit of CUSTOM_KITS) {
      const compiled = role({ kits: [kit] });
      expect(riskRank(compiled.ceiling), kit).toBeLessThanOrEqual(riskRank('medium'));
      for (const kind of kindsOfKits([kit])) {
        expect(riskRank(ACTION_CATALOG[kind].risk), `${kit} ${kind}`).toBeLessThanOrEqual(
          riskRank(compiled.ceiling),
        );
      }
    }
  });

  it('is given the permissions that its tools need, and no other: only the files, for the one kit that lists them', () => {
    expect(role({ kits: ['local-info'] }).capabilities).toEqual(['files']);
    for (const kit of CUSTOM_KITS) {
      const needed = new Set(
        kindsOfKits([kit]).flatMap((kind: ActionKind) => {
          const { capability } = ACTION_CATALOG[kind] as { capability?: string };
          return capability === undefined ? [] : [capability];
        }),
      );
      expect([...role({ kits: [kit] }).capabilities].sort(), kit).toEqual([...needed].sort());
    }
    expect(role({ kits: ['notes', 'timers'] }).capabilities).toEqual([]);
  });

  it('has the limits that the guard holds it to made from its kits: the kinds of step of those kits, the derived ceiling and network, and no more', () => {
    const compiled = role({ kits: ['launch', 'mail'] });
    expect(limitsOf(compiled)).toEqual({
      name: 'Standup (custom bee)',
      ceiling: 'medium',
      kinds: ['app.open', 'message.compose'],
      capabilities: [],
      network: true,
    });
  });

  it('has a budget made of its steps, never above what the built-in bees are given: as many tool calls as steps, 45 seconds for each step and at most three minutes', () => {
    expect(role({ maxSteps: 3 }).budget).toEqual({
      maxSteps: 3,
      maxToolCalls: 3,
      maxMillis: 135_000,
    });
    expect(role({ maxSteps: 8 }).budget).toEqual({
      maxSteps: 8,
      maxToolCalls: 8,
      maxMillis: 180_000,
    });
    expect(role().mode).toBe('fast');
  });

  it('keeps the order of the kits and the tools that they name, and offers no tool that no kit has', () => {
    const compiled = role({ kits: ['timers', 'calc'] });
    expect(compiled.kits).toEqual(['timers', 'calc']);
  });

  it('may work beside others only when its kits look and change nothing', () => {
    expect(mayRunBeside(role({ kits: ['calc', 'web-lookup'] }))).toBe(true);
    expect(mayRunBeside(role({ kits: ['calc', 'web'] }))).toBe(true);
    expect(mayRunBeside(role({ kits: ['launch'] }))).toBe(false);
    expect(mayRunBeside(role({ kits: ['notes'] }))).toBe(false);
  });

  it('is not made of a record that is not one, nor of one whose kits are not allowed together, even if it was written into the file of the settings by hand', () => {
    expect(compileCustomBee(null)).toBeNull();
    expect(compileCustomBee('bee')).toBeNull();
    expect(compileCustomBee({ ...bee(), kits: ['local-info', 'web'] })).toBeNull();
    expect(compileCustomBee({ ...bee(), kits: ['power'] })).toBeNull();
    expect(compileCustomBee({ ...bee(), id: 'memory' })).toBeNull();
    expect(compileCustomBee({ ...bee(), ceiling: 'critical' })).toBeNull();
  });

  it('is made again from the record each time, and what is made does not change with what was handed over afterwards', () => {
    const source = bee();
    const compiled = compileCustomBee(source);
    source.kits.push('mail');
    source.name = 'Changed';
    expect(compiled?.kits).toEqual(['notes', 'timers']);
    expect(compiled?.name).toBe('Standup (custom bee)');
    expect(Object.isFrozen(compiled)).toBe(true);
    expect(Object.isFrozen(compiled?.kits)).toBe(true);
  });
});

describe('the roles of the bees that are switched on', () => {
  it('are those that are on and well formed, in the order that they were written, and the others are left out', () => {
    const roles = customRolesOf([
      bee({ id: 'bk3j9a', name: 'One' }),
      bee({ id: 'bk3j9b', name: 'Two', enabled: false }),
      { ...bee({ id: 'bk3j9c', name: 'Three' }), kits: ['local-info', 'web'] },
      bee({ id: 'bk3j9d', name: 'Four' }),
    ]);
    expect(roles.map((one) => one.id)).toEqual(['bk3j9a', 'bk3j9d']);
  });

  it('are none for a list that is not one', () => {
    expect(customRolesOf(undefined)).toEqual([]);
    expect(customRolesOf('bees')).toEqual([]);
    expect(customRolesOf({ length: 1 })).toEqual([]);
  });

  it('are no more than six, and a bee that has the id or the name of an earlier one is left out', () => {
    const many = Array.from({ length: 9 }, (_, at) => bee({ id: `bk3j9${at}`, name: `Bee ${at}` }));
    expect(customRolesOf(many)).toHaveLength(MAX_CUSTOM_BEES);
    expect(
      customRolesOf([bee(), bee({ name: 'Other' }), bee({ id: 'bk3j9y', name: 'standup' })]).map(
        (one) => one.name,
      ),
    ).toEqual(['Standup (custom bee)']);
  });
});

describe('what is kept of the bees when the file of the settings is read', () => {
  it('is each bee that is well formed, and the others are dropped one by one, with how many', () => {
    const good = bee({ id: 'bk3j9a', name: 'Good' });
    const result = recoverBees([
      good,
      { ...bee({ id: 'bk3j9b', name: 'Bad kits' }), kits: ['local-info', 'web'] },
      'garbage',
      null,
      bee({ id: 'bk3j9a', name: 'Same id' }),
      bee({ id: 'bk3j9c', name: 'GOOD' }),
      bee({ id: 'bk3j9d', name: 'Fine' }),
    ]);
    expect(result.bees.map((one) => one.id)).toEqual(['bk3j9a', 'bk3j9d']);
    expect(result.dropped).toBe(5);
  });

  it('is nothing, and no error, for what is not a list, and is bounded for a list that is very long', () => {
    for (const raw of [undefined, null, 'x', 7, {}, { 0: bee() }]) {
      expect(() => recoverBees(raw)).not.toThrow();
    }
    expect(recoverBees(undefined)).toEqual({ bees: [], dropped: 0 });
    expect(recoverBees({})).toEqual({ bees: [], dropped: 1 });
    const huge = Array.from({ length: 5_000 }, (_, at) => ({ junk: at }));
    expect(recoverBees(huge).bees).toEqual([]);
  });

  it('keeps no more than six', () => {
    const many = Array.from({ length: 9 }, (_, at) => bee({ id: `bk3j9${at}`, name: `Bee ${at}` }));
    expect(recoverBees(many).bees).toHaveLength(MAX_CUSTOM_BEES);
  });

  it('does not change what it was given', () => {
    const raw = [bee(), 'garbage'];
    const before = JSON.stringify(raw);
    recoverBees(raw);
    expect(JSON.stringify(raw)).toBe(before);
  });
});

describe('the id of a new bee', () => {
  const fill = (bytes: number[]) => (array: Uint8Array) => {
    array.set(bytes.slice(0, array.length));
    return array;
  };

  it('is b and five letters or digits, made at random, and not one that is taken', () => {
    const id = newBeeId(new Set());
    expect(id).toMatch(/^b[a-z0-9]{5}$/);
    expect(newBeeId(new Set(), fill([0, 1, 2, 3, 4]))).toBe('babcde');
    // A byte is taken to the alphabet of letters and digits by its remainder.
    expect(newBeeId(new Set(), fill([30, 31, 32, 33, 255]))).toBe('b4567d');
  });

  it('is made again when it is taken, and says so when it cannot be made', () => {
    const taken = new Set(['babcde']);
    let call = 0;
    const next = (array: Uint8Array): Uint8Array => {
      call += 1;
      array.set(call === 1 ? [0, 1, 2, 3, 4] : [5, 6, 7, 8, 9]);
      return array;
    };
    expect(newBeeId(taken, next)).toBe('bfghij');
    expect(call).toBe(2);
    expect(() => newBeeId(taken, fill([0, 1, 2, 3, 4]))).toThrow(/could not/i);
  });
});

describe('which of the bees were changed', () => {
  const a = bee({ id: 'bk3j9a', name: 'Alpha' });
  const b = bee({ id: 'bk3j9b', name: 'Bravo' });

  it('are those that are in the list before and are taken away, or are there and are not what they were: a name, a purpose, the words, the tools, the steps or the switch', () => {
    expect([...changedBees([a, b], [a])]).toEqual(['bk3j9b']);
    expect([...changedBees([a, b], [])].sort()).toEqual(['bk3j9a', 'bk3j9b']);
    for (const change of [
      { name: 'Alphas' },
      { purpose: 'Something else.' },
      { prompt: 'New words.' },
      { kits: ['calc'] as CustomBee['kits'] },
      { maxSteps: 5 },
      { enabled: false },
    ]) {
      expect([...changedBees([a, b], [{ ...a, ...change }, b])], JSON.stringify(change)).toEqual([
        'bk3j9a',
      ]);
    }
  });

  it('are none when nothing was, and a bee that is new was not at work: it is not one of them', () => {
    expect(changedBees([a, b], [b, a]).size).toBe(0);
    expect(changedBees([a], [a, b]).size).toBe(0);
    expect(changedBees([], []).size).toBe(0);
  });
});
