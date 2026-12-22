import { describe, expect, it } from 'vitest';
import { ACTION_CATALOG, ACTION_KINDS, riskRank, specOf } from '@shared/guardian/actions';
import {
  describeRollback,
  describeUndone,
  isRollbackKind,
  NOT_UNDONE,
  ROLLBACK_CATALOG,
  ROLLBACK_KINDS,
  RollbackDataSchemas,
  rollbackKindsFor,
  undoSentence,
  undoSupportOf,
  type RollbackDataByKind,
  type RollbackKind,
} from '@shared/guardian/rollback';
import { property } from '../../support/property';

/** Data that each kind accepts, written out here and not made from the schemas under test. */
const SAMPLES: { [K in RollbackKind]: RollbackDataByKind[K] } = {
  volume: { before: { percent: 65, muted: false }, after: { percent: 40, muted: false } },
  brightness: { before: 70, after: 30 },
  'note-added': { noteId: 'note-1' },
  'note-removed': { text: 'buy milk' },
  'timer-started': { timerId: 'timer-1' },
  'file-moved': {
    from: 'C:\\Users\\me\\Documents\\a.txt',
    to: 'C:\\Users\\me\\Documents\\b.txt',
    size: 120,
    modifiedMs: 1_700_000_000_000,
  },
};

describe('the register of what can be put back', () => {
  it('has a sample of data for every kind, and every schema takes it', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...ROLLBACK_KINDS].sort());
    for (const kind of ROLLBACK_KINDS) {
      expect(RollbackDataSchemas[kind].safeParse(SAMPLES[kind]).success, kind).toBe(true);
    }
  });

  it('recognises only its own kinds', () => {
    expect(isRollbackKind('volume')).toBe(true);
    expect(isRollbackKind('file-moved')).toBe(true);
    for (const other of ['shell', '__proto__', 'toString', 'system.volume', '', 7, null]) {
      expect(isRollbackKind(other), String(other)).toBe(false);
    }
  });

  it('undoes steps of the catalogue that change something, and undoing is a step of the catalogue', () => {
    for (const kind of ROLLBACK_KINDS) {
      const spec = ROLLBACK_CATALOG[kind];
      expect(spec.undoes.length, kind).toBeGreaterThan(0);
      for (const undone of spec.undoes) {
        expect(ACTION_KINDS, `${kind} undoes ${undone}`).toContain(undone);
        expect(specOf(undone).risk, `${kind} undoes ${undone}`).not.toBe('observe');
        expect(specOf(undone).risk, `${kind} undoes ${undone}`).not.toBe('forbidden');
      }
      expect(ACTION_KINDS, kind).toContain(spec.step);
      // An undo is never something that Guardian forbids, and never a look.
      expect(riskRank(specOf(spec.step).risk), kind).toBeGreaterThan(riskRank('observe'));
      expect(riskRank(specOf(spec.step).risk), kind).toBeLessThan(riskRank('forbidden'));
      expect(spec.windowMs, kind).toBeGreaterThanOrEqual(60 * 1000);
    }
  });

  it('says what happened in fixed words and the numbers of the data, on one line', () => {
    for (const kind of ROLLBACK_KINDS) {
      const done = describeRollback(kind, SAMPLES[kind]);
      const undone = describeUndone(kind, SAMPLES[kind]);
      for (const words of [done, undone]) {
        expect(words, kind).not.toBeNull();
        expect(words, kind).toMatch(/^[A-Z][^\n]{8,140}$/);
        // The text of a note and the path of a file are never in the words.
        expect(words, kind).not.toContain('buy milk');
        expect(words, kind).not.toContain('Documents');
      }
    }
    expect(describeRollback('volume', SAMPLES.volume)).toBe(
      'The volume was changed from 65% to 40%',
    );
    expect(describeUndone('volume', SAMPLES.volume)).toBe('The volume was put back to 65%');
    expect(
      describeRollback('volume', {
        before: { percent: 20, muted: true },
        after: { percent: 20, muted: false },
      }),
    ).toBe('The volume was changed from muted at 20% to 20%');
  });

  it('refuses data that is not the data of its kind, and says nothing of it', () => {
    expect(describeRollback('volume', SAMPLES.brightness)).toBeNull();
    expect(describeRollback('brightness', { before: 101, after: 1 })).toBeNull();
    expect(describeRollback('brightness', { before: 1.5, after: 1 })).toBeNull();
    expect(
      describeRollback('volume', {
        before: { level: 5, muted: false },
        after: SAMPLES.volume.after,
      }),
    ).toBeNull();
    expect(describeRollback('note-added', { noteId: '' })).toBeNull();
    expect(
      describeRollback('file-moved', { from: 'a.txt', to: 'b.txt', size: 1, modifiedMs: 1 }),
    ).toBeNull();
    expect(
      describeRollback('file-moved', {
        from: 'C:\\a\\b.txt\n',
        to: 'C:\\a\\c.txt',
        size: 1,
        modifiedMs: 1,
      }),
    ).toBeNull();
    expect(
      describeRollback('file-moved', {
        from: '\\\\?\\C:\\a',
        to: 'C:\\a\\c.txt',
        size: 1,
        modifiedMs: 1,
      }),
    ).toBeNull();
    expect(describeRollback('file-moved', { from: 'C:\\a', to: 'C:\\b' })).toBeNull();
    expect(describeRollback('timer-started', { timerId: 'x', extra: 1 })).toBeNull();
    expect(describeUndone('note-removed', { text: '' })).toBeNull();
  });

  property(
    "never throws and never reads anything but a kind's own data, whatever the data",
    (random) => {
      const junk: unknown[] = [
        null,
        7,
        'text',
        [],
        {},
        { before: random.int(-5, 150), after: random.int(-5, 150) },
        { noteId: random.text(0, 10) },
        { from: random.text(0, 12), to: random.text(0, 12) },
        { timerId: random.text(0, 200) },
        { before: { percent: random.int(-5, 150), muted: random.chance() }, after: {} },
      ];
      const data = random.chance(0.1) ? undefined : random.pick(junk);
      const kind = random.pick(ROLLBACK_KINDS);
      const words = describeRollback(kind, data);
      const valid = RollbackDataSchemas[kind].safeParse(data).success;
      expect(words === null).toBe(!valid);
      expect(describeUndone(kind, data) === null).toBe(!valid);
    },
  );
});

describe('what each kind of step comes to', () => {
  it('classes every kind of the catalogue', () => {
    for (const kind of ACTION_KINDS) {
      const support = undoSupportOf(kind);
      expect(['nothing', 'undoable', 'never'], kind).toContain(support);
      if (support === 'never') {
        expect(NOT_UNDONE[kind]?.length ?? 0, `${kind} needs a reason`).toBeGreaterThan(10);
      } else {
        expect(NOT_UNDONE[kind], `${kind} is not a kind that is never undone`).toBeUndefined();
      }
    }
    for (const kind of Object.keys(NOT_UNDONE)) {
      expect(Object.hasOwn(ACTION_CATALOG, kind), kind).toBe(true);
    }
  });

  it('says a step can be undone exactly when a kind of the register puts it back', () => {
    for (const kind of ACTION_KINDS) {
      if (specOf(kind).risk === 'observe') continue;
      const registered = rollbackKindsFor(kind).length > 0;
      expect(undoSupportOf(kind) === 'undoable', kind).toBe(registered);
    }
    expect(undoSupportOf('system.volume')).toBe('undoable');
    expect(undoSupportOf('note.write')).toBe('undoable');
    expect(undoSupportOf('file.move')).toBe('undoable');
    expect(undoSupportOf('input.click')).toBe('never');
    expect(undoSupportOf('power.shutdown')).toBe('never');
  });

  it('says that a look, a mark, a wait, a pointer and a draft change nothing that lasts', () => {
    for (const kind of [
      'screen.capture',
      'screen.read',
      'window.list',
      'screen.annotate',
      'task.wait',
      'info.lookup',
      'net.fetch',
      'file.read',
      'app.focus',
      'input.move',
      'input.scroll',
      'message.compose',
    ] as const) {
      expect(undoSupportOf(kind), kind).toBe('nothing');
      expect(undoSentence(kind), kind).toBeNull();
    }
  });

  it('puts one sentence on the question of a step where it is worth saying', () => {
    // A step is said to be undoable only when the tool that asks holds what it takes to put it back, and never by its kind alone.
    expect(undoSentence('system.volume', { recorded: true })).toBe(
      'You can undo this afterwards in Settings > Guardian.',
    );
    expect(undoSentence('file.move', { recorded: true })).toBe(
      'You can undo this afterwards in Settings > Guardian.',
    );
    expect(undoSentence('system.volume')).toBeNull();
    expect(undoSentence('timer.set')).toBeNull();
    // A kind that nothing puts back is not said to be undoable, whatever a tool says.
    expect(undoSentence('input.click', { recorded: true })).toBeNull();
    expect(undoSentence('message.send')).toBe(
      'This cannot be undone. A message that was sent cannot be taken back.',
    );
    expect(undoSentence('trash.empty')).toMatch(/^This cannot be undone\. .*for good\.$/);
    // A small step that cannot be undone, and one of the middle that is only a click or a key, is not worth a line on every question.
    expect(undoSentence('app.open')).toBeNull();
    expect(undoSentence('input.click')).toBeNull();
    expect(undoSentence('file.write')).toBeNull();
    for (const kind of ACTION_KINDS) {
      for (const recorded of [false, true]) {
        const sentence = undoSentence(kind, { recorded });
        if (sentence !== null) expect(sentence, kind).toMatch(/^[A-Z][^\n]*[.]$/);
      }
    }
  });
});
