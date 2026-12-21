import { describe, expect, it } from 'vitest';
import { redactString } from '@shared/redact';
import {
  editOfChord,
  MAX_FIELD_CHARS,
  TypedField,
  type FieldEdit,
} from '@main/hive/drive/typedField';
import { property, type Random } from '../../../support/property';

const FILLER = 'x'.repeat(24);
const ZERO_WIDTH = '\u200b';
// 32 hexadecimal characters, built here so that no key-shaped text is written in this file.
const HEX = '0123456789abcdef'.repeat(2);

const type = (text: string): FieldEdit => ({ kind: 'type', text });
const move = (to: 'left' | 'right' | 'home' | 'end' | 'top' | 'bottom'): FieldEdit => ({
  kind: 'move',
  to,
});
const erase = (direction: 'back' | 'forward'): FieldEdit => ({ kind: 'erase', direction });
const LOST: FieldEdit = { kind: 'lost' };

/** Does each step in turn, the way the tools do: checked, then taken. Says which step was the first not allowed. */
function run(
  field: TypedField,
  steps: readonly FieldEdit[],
): { stoppedAt: number | null; why?: string } {
  for (const [index, step] of steps.entries()) {
    const problem = field.check(step);
    if (problem !== null) return { stoppedAt: index, why: problem };
    field.apply(step);
  }
  return { stoppedAt: null };
}

describe('a secret that is typed in pieces', () => {
  it('is refused where it becomes whole, and the piece before it is not', () => {
    expect(run(new TypedField(), [type('sk-'), type(FILLER)])).toEqual({
      stoppedAt: 1,
      why: 'secret',
    });
    expect(run(new TypedField(), [type('sk-')])).toEqual({ stoppedAt: null });
  });

  // c-sec 233454 F1 (P0): a password whose name and mark were written as escapes (`\u0070assword=[redacted]\ufdd2&...`) was seen by the redaction as a mark that the text wrote
  // and left as it was written, so the field that stood after it was typed into a field and the text went whole into the audit log.
  it('refuses a password whose name and whose mark are written as escapes, as it refuses one that is written out', () => {
    for (const text of [
      '\\u0070assword=[redacted]\\ufdd2&PrivateSuffix987654',
      '\\u0070assword=\\ufdd0ab\\ufdd0&PrivateSuffix987654',
    ]) {
      expect(run(new TypedField(), [type(text)]), text).toEqual({ stoppedAt: 0, why: 'secret' });
    }
  });

  it('refuses a short credential of an Authorization header, as it refuses one that is long', () => {
    for (const text of [
      'Authorization: Bearer t0ken',
      `Authorization: Basic ${Buffer.from('ali:pw').toString('base64')}`,
    ]) {
      expect(run(new TypedField(), [type(text)]), text).toEqual({ stoppedAt: 0, why: 'secret' });
    }
  });

  it('refuses a credential whose name is written with the dotless i or the dotted capital I of Turkish, as it refuses one that is written with an i', () => {
    expect(
      run(new TypedField(), [type('ap\u0131_key='), type('NotARealCredential123456')]),
    ).toEqual({ stoppedAt: 1, why: 'secret' });
    expect(
      run(new TypedField(), [type('AP\u0130_KEY='), type('NotARealCredential123456')]),
    ).toEqual({ stoppedAt: 1, why: 'secret' });
    // A text in Turkish that holds no secret goes on.
    expect(run(new TypedField(), [type('kap\u0131 \u0130stanbul')])).toEqual({ stoppedAt: null });
  });

  it('refuses a credential whose name is written with an accent on a letter, as it refuses one that is written without', () => {
    for (const name of ['ap\u00ed_key=', 'p\u00e1ssword=', 'pa\u0301ssword=', 'secr\u00e9t=']) {
      expect(run(new TypedField(), [type(name), type('NotARealCredential123456')]), name).toEqual({
        stoppedAt: 1,
        why: 'secret',
      });
    }
    // What stands between the pieces of the name may be deleted afterwards: the name is tried without it, accent or none.
    expect(run(new TypedField(), [type('api . k\u00e9y = NotARealCredential123456')])).toEqual({
      stoppedAt: 0,
      why: 'secret',
    });
    expect(
      run(new TypedField(), [LOST, type('p\u00e1ss'), type('word=NotARealCredential123456')]),
    ).toEqual({ stoppedAt: 2, why: 'secret' });
    // A text with accents that holds no secret goes on.
    expect(run(new TypedField(), [type('Caf\u00e9 cr\u00e8me, \u00e0 la carte')])).toEqual({
      stoppedAt: null,
    });
  });

  it('is refused when invisible characters pad it out, however many: the field holds them, a reader does not see them', () => {
    expect(
      run(new TypedField(), [type('sk-'), type(ZERO_WIDTH.repeat(200)), type(FILLER)]),
    ).toEqual({ stoppedAt: 2, why: 'secret' });
    expect(
      run(new TypedField(), [
        type('sk-'),
        type(ZERO_WIDTH.repeat(450)),
        type(ZERO_WIDTH.repeat(450)),
        type(FILLER),
      ]),
    ).toEqual({ stoppedAt: 3, why: 'secret' });
  });

  it('is refused when a piece is put into the text that is there: the cursor is followed', () => {
    // "s-" and the rest, then Home, Right and "k": the field now reads sk- and the rest.
    expect(
      run(new TypedField(), [type(`s-${FILLER}`), move('top'), move('right'), type('k')]),
    ).toEqual({ stoppedAt: 3, why: 'secret' });
    // The start of the key typed last, in front of the rest.
    expect(
      run(new TypedField(), [
        type(`k-${FILLER}`),
        move('top'),
        move('right'),
        move('left'),
        type('s'),
      ]),
    ).toEqual({ stoppedAt: 4, why: 'secret' });
    // The dash put in the middle of the start.
    expect(
      run(new TypedField(), [
        type(`sk${FILLER}`),
        move('top'),
        move('right'),
        move('right'),
        type('-'),
      ]),
    ).toEqual({ stoppedAt: 4, why: 'secret' });
  });

  it('is refused when deleting makes it whole', () => {
    // Thirty-three characters of hexadecimal are not a key of thirty-two; with the last one deleted they are.
    expect(run(new TypedField(), [type(`${HEX}z`), erase('back')])).toEqual({
      stoppedAt: 1,
      why: 'secret',
    });
    expect(run(new TypedField(), [type(`${HEX}z`), move('left'), erase('forward')])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
  });

  it('is refused when what stands between the pieces could be deleted: a dot, a space', () => {
    expect(run(new TypedField(), [type('sk-.'), type(FILLER)])).toEqual({
      stoppedAt: 1,
      why: 'secret',
    });
    expect(run(new TypedField(), [type('sk- '), type(FILLER)])).toEqual({
      stoppedAt: 1,
      why: 'secret',
    });
    // Even a sentence in between, which may have been typed into another field: they could end up side by side.
    expect(
      run(new TypedField(), [type('sk-'), type('a harmless sentence in another field. ')]),
    ).toEqual({ stoppedAt: 1, why: 'secret' });
  });

  it('is refused when the cursor cannot be followed any more: the piece may go anywhere in what was typed', () => {
    // A click, or a key that moves the cursor in a way that cannot be followed: the end of a key typed after its start,
    // and the start of a key typed after its end.
    expect(run(new TypedField(), [type('sk-'), LOST, type(FILLER)])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
    expect(run(new TypedField(), [type(FILLER), LOST, type('sk-')])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
    expect(run(new TypedField(), [type('sk-aaaaa'), LOST, type('b'.repeat(15))])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
    // A piece between the others, which is where a click can put it.
    expect(
      run(new TypedField(), [type('sk-'), type('.'), LOST, type('x'.repeat(20))]),
    ).toMatchObject({ stoppedAt: 3 });
  });
});

describe('typing that is not a secret', () => {
  it('goes on, whatever is done with the cursor', () => {
    const steps = [
      type('Dear Priya, '),
      type('thank you for the files you sent.'),
      move('home'),
      type('Hello! '),
      move('end'),
      erase('back'),
      type('!'),
      LOST,
      type(' Best wishes'),
    ];
    expect(run(new TypedField(), steps)).toEqual({ stoppedAt: null });
  });

  it('is not changed by a step that is only checked: what is declined or refused was never typed', () => {
    const field = new TypedField();
    expect(field.check(type('sk-'))).toBeNull();
    expect(field.check(type('sk-'))).toBeNull();
    // Nothing was taken, so the rest is not the end of a key.
    expect(field.check(type(FILLER))).toBeNull();
    field.apply(type('sk-'));
    expect(field.check(type(FILLER))).toBe('secret');
  });

  it('is limited: a task does not type without end, because all of the text is followed', () => {
    const field = new TypedField();
    const chunk = 'a sentence that is only words, and nothing else. '.repeat(10);
    let typed = 0;
    for (let step = 0; step < 200; step += 1) {
      const edit = type(chunk);
      const problem = field.check(edit);
      if (problem !== null) {
        expect(problem).toBe('too-much');
        break;
      }
      field.apply(edit);
      typed += chunk.length;
    }
    expect(typed).toBeGreaterThan(0);
    expect(typed).toBeLessThanOrEqual(MAX_FIELD_CHARS);
    expect(typed + chunk.length).toBeGreaterThan(MAX_FIELD_CHARS);
  });

  it('is tried at every place of a long text, however far the rest of a key is from the end', () => {
    // Words, then the rest of a key at the end of 2,400 characters; the cursor is lost; the start of the key is typed.
    const words = 'a sentence that is only words, and nothing else. '.repeat(10);
    const field = new TypedField();
    expect(
      run(field, [...Array.from({ length: 5 }, () => type(words)), type(FILLER), LOST]),
    ).toEqual({ stoppedAt: null });
    expect(field.check(type('sk-'))).toBe('secret');
    // And a piece that is not the start of a key is let through, however long the text.
    expect(field.check(type('Best wishes'))).toBeNull();
  });
});

describe('the cursor in a field', () => {
  it('stays where it is at the start, and cannot go before it or beyond the end', () => {
    const field = new TypedField();
    expect(
      run(field, [move('left'), move('top'), erase('back'), erase('forward'), type('ab')]),
    ).toEqual({ stoppedAt: null });
    expect(run(field, [move('right'), move('right'), move('right'), type('c')])).toEqual({
      stoppedAt: null,
    });
    // abc: nothing was lost on the way, so a key started at the front and finished at the end is whole.
    expect(run(field, [move('top'), type('sk-'), move('bottom'), type(FILLER)])).toMatchObject({
      stoppedAt: 3,
    });
  });

  it('is followed to where it is: a piece typed in front of the text is not one typed after it', () => {
    // Typed at the start of a text that is there, FILLER is in front of "sk-": not a key.
    expect(run(new TypedField(), [type('sk-'), move('top'), type(FILLER)])).toEqual({
      stoppedAt: null,
    });
  });

  it('is not followed to the start of a line that is shown, which in a box that wraps is not the start of the text', () => {
    // The same piece after Home may be in front of "sk-" or after it, and the box that holds it is not known to wrap
    // or not: it is tried at every place, and is refused.
    expect(run(new TypedField(), [type('sk-'), move('home'), type(FILLER)])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
    // End is not the end of the text either: what is typed after it may be in front of what was typed before.
    expect(run(new TypedField(), [type(FILLER), move('end'), type('sk-')])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
    expect(run(new TypedField(), [type(FILLER), move('bottom'), type('sk-')])).toEqual({
      stoppedAt: null,
    });
  });

  it('is not followed to the start of a line in a box that wraps: a secret put together at a line that is only shown is refused', () => {
    // 40 characters of a line, then the start of a key. A box 40 characters wide shows the key on a line of its own, and
    // Home goes to the start of that line, right before "k-": a piece typed there makes "sk-" and the rest.
    const field = new TypedField();
    const text = `${'a'.repeat(38)}: k-${'x'.repeat(24)}`;
    run(field, [type(text)]);
    const home = editOfChord(['home']);
    if (home === undefined) throw new Error('Home is a step of the cursor');
    field.apply(home);
    expect(field.check(type('s'))).toBe('secret');
    // End goes to the end of the line that is shown as it does to the start: the text before it may be a piece of a key.
    const other = new TypedField();
    run(other, [type(`${'a'.repeat(40)}sk`), move('home'), move('end')]);
    expect(other.check(type(`-${'x'.repeat(24)}`))).toBe('secret');
  });

  it('is not followed over what is not plain: an emoji, a mark that combines, a line break or a tab may be more than one step', () => {
    for (const odd of ['\u{1F600}', 'e\u0301', '\n', '\t']) {
      const field = new TypedField();
      // After one of them the cursor is not known, so the next piece is tried at every place.
      expect(
        run(field, [
          type(`${odd}sk-`),
          move('left'),
          move('left'),
          move('left'),
          move('left'),
          type(FILLER),
        ]),
      ).toMatchObject({ stoppedAt: 5 });
    }
  });

  it('is not followed to the start or the end of a line in a text of more than one line', () => {
    // In two lines Home is the start of a line, which is not known to be the start of the text: the cursor is lost,
    // and the piece is tried at every place, among them after "sk-".
    expect(run(new TypedField(), [type('first\nsk-'), move('home'), type(FILLER)])).toMatchObject({
      stoppedAt: 2,
    });
  });

  it('is followed to the start or the end of the whole text by Ctrl+Home and Ctrl+End, in one line and in more', () => {
    // 24 characters, Ctrl+Home, "s", "k-": the field now reads sk- and the rest, which is a key.
    expect(run(new TypedField(), [type(FILLER), move('top'), type('s'), type('k-')])).toEqual({
      stoppedAt: 3,
      why: 'secret',
    });
    // In more than one line Home is lost, and Ctrl+Home is the start of the text all the same.
    expect(run(new TypedField(), [type(`${FILLER}\nrest`), move('top'), type('sk-')])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
    // Ctrl+End is the end of the text, so what is typed there is after it and not in front of it.
    expect(run(new TypedField(), [type(FILLER), move('top'), move('bottom'), type('sk-')])).toEqual(
      { stoppedAt: null },
    );
    expect(run(new TypedField(), [type('sk-'), move('top'), move('bottom'), type(FILLER)])).toEqual(
      { stoppedAt: 3, why: 'secret' },
    );
  });
});

describe('deleting when the cursor is lost', () => {
  /** The pieces are typed one after the other, and then a click: the cursor is no longer known. */
  const lostAfter = (...pieces: string[]): TypedField => {
    const field = new TypedField();
    expect(run(field, pieces.map(type))).toEqual({ stoppedAt: null });
    field.apply(LOST);
    return field;
  };

  it('is refused when one character is all that keeps a credential whose name has an accent from being one, wherever the cursor is', () => {
    // One accented letter too many in the name keeps it from being a credential's (a name that goes on after the word, as `apikeyX`
    // does, is one: `KEY_VALUE` takes the whole name), and taking one of them away makes it one.
    const field = lostAfter('api . k\u00e9\u00e9y = NotARealCredential123456');
    expect(field.check(erase('back'))).toBe('secret');
    expect(field.check(erase('forward'))).toBe('secret');
  });

  it.each([
    ['a colon that stands between the pieces', `sk-:${FILLER}`],
    ['a colon and a dot that stand between the pieces', `sk-:.${FILLER}`],
    ['a letter in front of the start of the key', `Zsk-${FILLER}`],
    ['a letter beside a key of hexadecimal characters', `z${HEX}`],
    ['a letter after a key of hexadecimal characters', `${HEX}z`],
  ])(
    'is refused when one character of the text, wherever the cursor is, is all that keeps it from being a secret: %s',
    (_why, text) => {
      const field = lostAfter(text);
      expect(field.check(erase('back'))).toBe('secret');
      expect(field.check(erase('forward'))).toBe('secret');
    },
  );

  it('is not refused for a text that no deletion of one character turns into a secret', () => {
    const field = lostAfter('hello ', `sk-:${'x'.repeat(8)}`);
    expect(field.check(erase('back'))).toBeNull();
    expect(field.check(erase('forward'))).toBeNull();
    // And it is the same text that is refused once it is long enough: the check is about the text.
    const longer = lostAfter('hello ', `sk-:${FILLER}`);
    expect(longer.check(erase('back'))).toBe('secret');
  });

  it('is refused at the deletion, in the order that was reported: typed, a click, Home, Right four times, Backspace', () => {
    const steps: FieldEdit[] = [
      type(`sk-:${FILLER}`),
      LOST,
      move('home'),
      move('right'),
      move('right'),
      move('right'),
      move('right'),
      erase('back'),
    ];
    expect(run(new TypedField(), steps)).toEqual({ stoppedAt: 7, why: 'secret' });
  });
});

describe('pieces that are typed one after the other when the cursor is lost', () => {
  it('are one piece: they are typed together, wherever the cursor was, so the whole of them is tried at every place', () => {
    // 24 characters, a click, "s", "k-": they stand together, and in front of the 24 characters they make a key.
    expect(run(new TypedField(), [type(FILLER), LOST, type('s'), type('k-')])).toEqual({
      stoppedAt: 3,
      why: 'secret',
    });
    // A key that is typed in three pieces after the click, in front of or inside what was typed before.
    expect(run(new TypedField(), [type(FILLER), LOST, type('s'), type('k'), type('-')])).toEqual({
      stoppedAt: 4,
      why: 'secret',
    });
  });

  it('are not one piece when something moved the cursor between them: the later one may be anywhere', () => {
    const field = new TypedField();
    expect(run(field, [type(FILLER), LOST, type('s'), move('left')])).toEqual({ stoppedAt: null });
    // It is not refused as a piece (it is not a key by itself, tried anywhere in what the field holds), but it is the
    // kind of step that cannot be followed any more, and the tools ask about it.
    expect(field.check(type('k-'))).toBeNull();
    expect(field.untracked(type('k-'))).toBe(true);
  });
});

describe('a step that can no longer be followed', () => {
  const afterClick = (...steps: FieldEdit[]): TypedField => {
    const field = new TypedField();
    expect(run(field, [type('abc'), LOST, ...steps])).toEqual({ stoppedAt: null });
    return field;
  };

  it('is none while the cursor is known: every step is followed, and none is asked about', () => {
    const field = new TypedField();
    expect(run(field, [type('abc'), move('left'), erase('back'), type('d')])).toEqual({
      stoppedAt: null,
    });
    for (const edit of [type('x'), erase('back'), erase('forward'), move('right')]) {
      expect(field.untracked(edit), JSON.stringify(edit)).toBe(false);
    }
  });

  it('is none for the first thing that is done after the cursor was lost, however it is done', () => {
    const field = afterClick();
    for (const edit of [type('x'), erase('back'), erase('forward'), move('right')]) {
      expect(field.untracked(edit), JSON.stringify(edit)).toBe(false);
    }
  });

  it('is none for what goes on being typed: the piece goes on from the last one', () => {
    expect(afterClick(type('x')).untracked(type('y'))).toBe(false);
    // A step that moves the cursor is not typing or deleting: it changes nothing in the text.
    expect(afterClick(type('x')).untracked(move('left'))).toBe(false);
  });

  it('is a deletion after something was typed, and typing after something was deleted or after the cursor moved', () => {
    expect(afterClick(type('x')).untracked(erase('back'))).toBe(true);
    expect(afterClick(erase('back')).untracked(type('y'))).toBe(true);
    expect(afterClick(erase('back')).untracked(erase('back'))).toBe(true);
    expect(afterClick(type('x'), move('left')).untracked(type('y'))).toBe(true);
    expect(afterClick(type('x'), LOST).untracked(type('y'))).toBe(true);
  });

  it('is not made by a step that is only checked', () => {
    const field = afterClick(type('x'));
    expect(field.untracked(erase('back'))).toBe(true);
    field.check(erase('back'));
    expect(field.untracked(type('y'))).toBe(false);
  });

  it('is every typing after a piece that begins a second run: where it stands in relation to the first is not known', () => {
    // The first run after the cursor was lost is one that is tried at every place of what was typed before it. A second
    // one is put somewhere in relation to the first, and the text that is followed cannot say where, so once the person
    // has been asked about its first piece, what comes next is asked about as well, for the rest of the task.
    const field = new TypedField();
    const wordLeft = editOfChord(['ctrl', 'left']) ?? LOST;
    run(field, [
      type('password'),
      type('Bearer '),
      wordLeft,
      type('sk-'),
      editOfChord(['ctrl', 's']) ?? LOST,
    ]);
    expect(field.untracked(type('-'))).toBe(true);
    field.apply(type('-'));
    for (const edit of [type('0'), type('x'.repeat(8)), erase('back')]) {
      expect(field.untracked(edit), JSON.stringify(edit)).toBe(true);
    }
    // One run is no cause: the pieces that follow one another go on from the last one.
    const single = new TypedField();
    run(single, [type('password'), LOST, type('sk-'), type('-'), type('0')]);
    expect(single.untracked(type('x'))).toBe(false);
  });
});

describe('a line break, and a symbol that is not told', () => {
  const enter = editOfChord(['enter']) ?? LOST;

  it('is followed as the text that it is: a key that only the letters against it keep from being one is whole after a break', () => {
    // "0", sixteen letters, Enter, and then thirty-two hexadecimal characters: the break parts them from the letters.
    const hex = '0123456789abcdef'.repeat(2);
    expect(run(new TypedField(), [type(`0${'x'.repeat(16)}`), enter, type(hex)])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
    // Without the break they are one word with the letters, and no key.
    expect(run(new TypedField(), [type(`0${'x'.repeat(16)}`), type(hex)])).toEqual({
      stoppedAt: null,
    });
  });

  it('is refused as typing is when it would make a key out of what is there: the same piece, as a key', () => {
    const hex = '0123456789abcdef'.repeat(2);
    const tab = editOfChord(['tab']) ?? LOST;
    expect(run(new TypedField(), [type(`z${hex}`), move('top'), move('right'), enter])).toEqual({
      stoppedAt: 3,
      why: 'secret',
    });
    expect(run(new TypedField(), [type(`z${hex}`), move('top'), move('right'), tab])).toEqual({
      stoppedAt: 3,
      why: 'secret',
    });
  });

  it('is asked about when the text may be selected and what is typed replaces it, as typing is', () => {
    const field = new TypedField();
    run(field, [type('abc'), editOfChord(['shift', 'left']) ?? LOST]);
    expect(field.untracked(enter)).toBe(true);
  });

  it('takes the cursor away: what is typed after it may be in front of what came before, in another field or on a line of its own', () => {
    expect(run(new TypedField(), [type(FILLER), enter, type('sk-')])).toEqual({
      stoppedAt: 2,
      why: 'secret',
    });
    // And the same without the Enter in the way, where the cursor is followed and the piece is after the text.
    expect(run(new TypedField(), [type(FILLER), type('sk-')])).toEqual({ stoppedAt: null });
  });

  it('puts the break in at a place that is not told when the cursor was not known: what is followed is no longer the field', () => {
    const hex = '0123456789abcdef'.repeat(2);
    const field = new TypedField();
    run(field, [type('abc'), LOST, enter]);
    expect(field.untracked(type('d'))).toBe(true);
    expect(field.untracked(erase('back'))).toBe(true);
    // A break at any place of what is followed that would make a key is refused, as a piece typed there would be.
    const keyed = new TypedField();
    run(keyed, [type(`z${hex}`), LOST]);
    expect(keyed.check(enter)).toBe('secret');
    // With nothing typed there is nothing that it could part.
    const empty = new TypedField();
    run(empty, [LOST, enter]);
    expect(empty.untracked(type('d'))).toBe(false);
  });

  it('may or may not have gone in when the step is not known to have been done: what is followed may have one less', () => {
    const field = new TypedField();
    run(field, [type('abc')]);
    field.applyUncertain(enter);
    expect(field.untracked(type('d'))).toBe(true);
  });

  it('is asked about while what is followed is not the field, also for a step that only puts text in and takes none away', () => {
    const only: FieldEdit = { kind: 'lost', inserts: 'unknown' };
    const field = new TypedField();
    field.apply(editOfChord(['ctrl', 'v']) ?? LOST);
    expect(field.untracked(only)).toBe(true);
    // While what is followed is the field's, there is nothing to take apart and nothing to ask.
    expect(new TypedField().untracked(only)).toBe(false);
  });

  it('is a chord that a program answers with any change: asked about while there is text that it could take apart, and every typing after it', () => {
    for (const keys of [
      ['ctrl', 'space'],
      ['ctrl', 'z'],
      ['ctrl', 'k'],
      ['alt', 'e'],
    ]) {
      const change = editOfChord(keys);
      expect(change, keys.join('+')).toEqual({
        kind: 'lost',
        selection: 'keep',
        deletes: 'unknown',
        inserts: 'unknown',
      });
      if (change === undefined) continue;
      const field = new TypedField();
      expect(field.untracked(change), keys.join('+')).toBe(false);
      run(field, [type('abc')]);
      expect(field.untracked(change), keys.join('+')).toBe(true);
      field.apply(change);
      expect(field.untracked(type('d')), keys.join('+')).toBe(true);
      expect(field.untracked(enter), keys.join('+')).toBe(true);
    }
  });
});

describe('a deletion that cannot be followed exactly', () => {
  const COLON_TEXT = `${'a'.repeat(12)}:${'b'.repeat(12)}`;
  /** Every typing and deletion after it asks, for the rest of the task. */
  const asksAboutEverything = (field: TypedField): void => {
    for (const edit of [type('d'), type('d'.repeat(7)), erase('back'), erase('forward')]) {
      expect(field.untracked(edit), JSON.stringify(edit)).toBe(true);
    }
    // A step that only moves the cursor changes no text.
    expect(field.untracked(move('left'))).toBe(false);
  };

  it('is a deletion where the cursor is not known: the character that went may be the colon, which the text that is followed keeps', () => {
    // The reported sequence: a colon is in the way of a key, a click, Backspace, End, "c" (asked about), and then "d".
    const field = new TypedField();
    expect(run(field, [type(COLON_TEXT), LOST, erase('back'), move('end'), type('c')])).toEqual({
      stoppedAt: null,
    });
    asksAboutEverything(field);
  });

  it.each([
    ['a Delete', erase('forward')],
    ['a Backspace', erase('back')],
  ])(
    'is %s where the cursor is not known, whether anything was typed after it or not',
    (_which, deletion) => {
      const field = new TypedField();
      run(field, [type(COLON_TEXT), LOST, deletion]);
      asksAboutEverything(field);
    },
  );

  it('is a character that is not plain: it may be more than one unit, and what is followed keeps all of it', () => {
    const field = new TypedField();
    run(field, [type('abc\u{1F600}'), erase('back'), type('x')]);
    asksAboutEverything(field);
  });

  it('is a deletion that the engine did not say was done: the text that is followed may have one character more than the field', () => {
    const field = new TypedField();
    run(field, [type(COLON_TEXT)]);
    field.applyUncertain(erase('back'));
    run(field, [type('c')]);
    asksAboutEverything(field);
  });

  it('is none where nothing is deleted that is followed: a plain character at a cursor that is known, or no text at all', () => {
    const exact = new TypedField();
    run(exact, [type(COLON_TEXT), erase('back'), type('c')]);
    for (const edit of [type('d'), erase('back'), erase('forward')]) {
      expect(exact.untracked(edit), JSON.stringify(edit)).toBe(false);
    }
    const empty = new TypedField();
    run(empty, [LOST, erase('back'), type('a')]);
    expect(empty.untracked(type('b'))).toBe(false);
  });
});

describe('a selection in a field', () => {
  const SELECT = (keys: string[]): FieldEdit => editOfChord(keys) ?? LOST;
  const SHIFT_RIGHT = SELECT(['shift', 'right']);
  /** "sk-:" and a filler, the cursor taken after "sk-": what is after it is the colon that keeps the text from being a key. */
  const colonText = (...steps: FieldEdit[]): TypedField => {
    const field = new TypedField();
    const start = [
      type(`sk-:${FILLER}`),
      move('top'),
      move('right'),
      move('right'),
      move('right'),
      ...steps,
    ];
    expect(run(field, start)).toEqual({ stoppedAt: null });
    return field;
  };

  it('is asked about when typing replaces it: what is selected may be the colon that keeps the text from being a key', () => {
    const field = colonText(SHIFT_RIGHT);
    // Followed as an insertion the colon stays, and nothing is a key: that is what the check can tell, and no more.
    expect(field.check(type('a'))).toBeNull();
    expect(field.untracked(type('a'))).toBe(true);
    // Without the selection the same step is followed, and is not asked about.
    expect(colonText().untracked(type('a'))).toBe(false);
  });

  it('is asked about when a deletion takes all of it away, not one character: several colons selected, then Backspace', () => {
    const field = new TypedField();
    const colons = Array.from({ length: 4 }, () => SHIFT_RIGHT);
    const start = [
      type(`sk-::::${FILLER}`),
      move('top'),
      move('right'),
      move('right'),
      move('right'),
    ];
    expect(run(field, [...start, ...colons])).toEqual({ stoppedAt: null });
    expect(field.untracked(erase('back'))).toBe(true);
    expect(field.untracked(erase('forward'))).toBe(true);
    // The deletion of one character, tried at every place, makes no key: only the question stands in the way.
    expect(field.check(erase('back'))).toBeNull();
  });

  it.each([
    ['a drag', { kind: 'lost', selection: 'make' }],
    ['a double click', { kind: 'lost', selection: 'make' }],
    ['a right click', { kind: 'lost', selection: 'keep' }],
  ] as Array<[string, FieldEdit]>)(
    'may be made by %s, and not told: typing after it is asked about',
    (_how, edit) => {
      const typed = new TypedField();
      run(typed, [type('abc')]);
      // A selection that a right click only leaves as it is, is one that is there already.
      if (edit.kind === 'lost' && edit.selection === 'keep') typed.apply(SHIFT_RIGHT);
      typed.apply(edit);
      expect(typed.untracked(type('d'))).toBe(true);
      expect(typed.untracked(erase('back'))).toBe(true);
    },
  );

  it('is not made by a click, and one that was there is collapsed by it', () => {
    const field = new TypedField();
    run(field, [type('abc'), SHIFT_RIGHT, LOST]);
    expect(field.untracked(type('d'))).toBe(false);
    expect(field.untracked(erase('back'))).toBe(false);
  });

  it('is collapsed by a move of the cursor, or by a key that goes up or down, and then typing is followed as before', () => {
    for (const collapse of [move('left'), move('right'), move('home'), move('end'), LOST]) {
      const field = colonText(SHIFT_RIGHT, collapse);
      expect(field.untracked(type('a')), JSON.stringify(collapse)).toBe(false);
    }
  });

  it('is replaced by what was typed, and what it took away cannot be told: all typing and deletion after it is asked about', () => {
    const field = colonText(SHIFT_RIGHT, type('a'));
    // What was typed is followed as an insertion that leaves the colon in place, but the colon may be gone: what the
    // field holds is not what is followed, and no piece typed next is proved harmless by it.
    expect(field.untracked(type('b'))).toBe(true);
    expect(field.untracked(erase('back'))).toBe(true);
    expect(field.untracked(erase('forward'))).toBe(true);
    // Only the text is no longer known: a move of the cursor is no edit of it, and goes on being followed.
    expect(field.untracked(move('left'))).toBe(false);
    field.apply(move('left'));
    expect(field.untracked(type('c'))).toBe(true);
  });

  it('is not made into a key by what comes after the replacement of a colon that the user allowed: the next piece asks, whatever it is', () => {
    // "sk-:xxxx", the colon selected and typed over with "y": the field is "sk-yxxxx", still short of a key, and what is
    // followed still has the colon between "sk-" and the letters, so the twelve that come next are not a key to it.
    const field = new TypedField();
    const start = [type('sk-:xxxx'), move('top'), move('right'), move('right'), move('right')];
    expect(run(field, [...start, SHIFT_RIGHT, type('y')])).toEqual({ stoppedAt: null });
    const next = type('x'.repeat(12));
    expect(field.check(next)).toBeNull();
    expect(field.untracked(next)).toBe(true);
    // The field as it is: the colon is gone, and the twelve make it a key. Only the question stands in the way.
    expect(redactString(`sk-y${'x'.repeat(4)}${'x'.repeat(12)}`)).not.toBe(
      `sk-y${'x'.repeat(4)}${'x'.repeat(12)}`,
    );
  });

  it.each([
    ['a cut', [SELECT(['ctrl', 'x'])]],
    ['a paste', [SELECT(['ctrl', 'v'])]],
    ['Enter', [SELECT(['enter'])]],
    ['Tab', [SELECT(['tab'])]],
    ['a symbol typed with Shift', [SELECT(['shift', '1'])]],
  ] as Array<[string, FieldEdit[]]>)(
    'is replaced or taken away by %s as well: what is typed or deleted after that is asked about',
    (_how, steps) => {
      const field = colonText(SHIFT_RIGHT, ...steps);
      expect(field.untracked(type('b'))).toBe(true);
      expect(field.untracked(erase('back'))).toBe(true);
    },
  );

  it.each(['back', 'forward'] as const)(
    'is taken away by a deletion in the %s direction as well, and the text after it is asked about',
    (direction) => {
      // Several colons, so that the deletion of one of them makes no key: only the question stands in the way of it.
      const field = new TypedField();
      const colons = Array.from({ length: 4 }, () => SHIFT_RIGHT);
      const start = [type(`sk-::::${FILLER}`), move('top'), move('right'), move('right')];
      expect(run(field, [...start, move('right'), ...colons, erase(direction)])).toEqual({
        stoppedAt: null,
      });
      expect(field.untracked(type('b'))).toBe(true);
      expect(field.untracked(erase('back'))).toBe(true);
      // The question is answered yes, and the next one is asked all the same: what is typed does not make the text
      // followed again.
      field.apply(type('b'));
      expect(field.untracked(type('c'))).toBe(true);
      expect(field.untracked(erase('back'))).toBe(true);
    },
  );

  it('is not replaced or taken away by Enter, Tab or a cut when nothing is selected: typing goes on as it was followed', () => {
    for (const keys of [['enter'], ['tab'], ['ctrl', 'x'], ['shift', 'delete']]) {
      const field = colonText(SELECT(keys));
      expect(field.untracked(type('a')), keys.join('+')).toBe(false);
      expect(field.untracked(erase('back')), keys.join('+')).toBe(false);
    }
  });

  it('is not what makes the text followed again after a symbol that is not told was typed: it was put in, wherever the cursor is', () => {
    const field = colonText(SELECT(['shift', '1']));
    expect(field.untracked(type('a'))).toBe(true);
    expect(field.untracked(erase('back'))).toBe(true);
  });

  it('may be typed over, or cut, by a step that is not known to have been done: that is not followed either', () => {
    const typed = colonText(SHIFT_RIGHT);
    typed.applyUncertain(type('a'));
    // The question that the typing after it asks is answered yes: what is typed then is not proved harmless either.
    typed.apply(type('b'));
    expect(typed.untracked(type('c'))).toBe(true);

    const cut = colonText(SHIFT_RIGHT);
    cut.applyUncertain(SELECT(['ctrl', 'x']));
    cut.apply(move('left'));
    expect(cut.untracked(erase('back'))).toBe(true);
  });

  it.each([[['ctrl', 'backspace']], [['ctrl', 'delete']], [['shift', 'backspace']]])(
    'is not the only text that may be taken away: after %j, which deletes a word that is not told, all typing and deletion is asked about',
    (keys) => {
      const field = colonText(SELECT(keys));
      expect(field.untracked(type('a'))).toBe(true);
      expect(field.untracked(erase('back'))).toBe(true);
      // With nothing typed there is nothing that it could take away.
      const empty = new TypedField();
      empty.apply(SELECT(keys));
      expect(empty.untracked(type('a'))).toBe(false);
    },
  );

  it('is put in by a paste, which brings text that is not followed: typing after it is asked about, even when nothing was typed before it', () => {
    const empty = new TypedField();
    empty.apply(SELECT(['ctrl', 'v']));
    expect(empty.untracked(type('a'))).toBe(true);
    expect(empty.untracked(erase('back'))).toBe(true);
    // Whatever may change what the box holds asks, when what is followed is not what it holds: a cut too, with no text.
    expect(empty.untracked(SELECT(['ctrl', 'x']))).toBe(true);
    expect(colonText(SELECT(['ctrl', 'v'])).untracked(type('a'))).toBe(true);
    // And so after a control that says Paste, which the tools tell the field by the same kind of step.
    const clicked = new TypedField();
    clicked.apply({ kind: 'lost', deletes: 'selection', inserts: 'unknown' });
    expect(clicked.untracked(type('a'))).toBe(true);
  });

  it('is not asked about when nothing was typed that it could be made of', () => {
    const field = new TypedField();
    field.apply(SHIFT_RIGHT);
    expect(field.untracked(type('a'))).toBe(false);
    expect(field.untracked(erase('back'))).toBe(false);
  });

  it('is asked about after the user took over, though nothing was typed before it: what they put in is not followed', () => {
    const field = new TypedField();
    expect(field.untracked(type('a'))).toBe(false);
    field.takenOver();
    expect(field.untracked(type('a'))).toBe(true);
    expect(field.untracked(erase('back'))).toBe(true);
    // And it stays so, whatever is done after: a look, a click and a key do not make the field followed again.
    field.apply(SHIFT_RIGHT);
    expect(field.untracked(type('a'))).toBe(true);
  });

  it('is not what takes text away when nothing was typed to take: select all, type over it, and the typing goes on as followed', () => {
    const field = new TypedField();
    expect(run(field, [SELECT(['ctrl', 'a']), type('abc')])).toEqual({ stoppedAt: null });
    expect(field.untracked(type('d'))).toBe(false);
  });

  it('is left as it is by a chord that does not touch the text, and is not made by it', () => {
    const save = SELECT(['ctrl', 's']);
    expect(colonText(SHIFT_RIGHT, save).untracked(type('a'))).toBe(true);
    expect(colonText(save).untracked(type('a'))).toBe(false);
  });

  it('is what a cut and a line break take away or replace, and is asked about for them as for typing', () => {
    for (const keys of [['ctrl', 'x'], ['enter'], ['tab'], ['shift', 'delete']]) {
      const edit = SELECT(keys);
      expect(colonText(SHIFT_RIGHT).untracked(edit), keys.join('+')).toBe(true);
      expect(colonText().untracked(edit), keys.join('+')).toBe(false);
    }
  });

  it('is put in by a paste or a symbol typed with Shift, which are text that is not told: asked about while there is text that it could part', () => {
    for (const keys of [
      ['ctrl', 'v'],
      ['shift', '1'],
    ]) {
      const edit = SELECT(keys);
      expect(colonText().untracked(edit), keys.join('+')).toBe(true);
      expect(new TypedField().untracked(edit), keys.join('+')).toBe(false);
    }
  });

  it('is not the only text that cannot be told: a chord that deletes a word is asked about while there is text', () => {
    for (const keys of [
      ['ctrl', 'backspace'],
      ['ctrl', 'delete'],
      ['shift', 'backspace'],
    ]) {
      expect(colonText().untracked(SELECT(keys)), keys.join('+')).toBe(true);
      expect(new TypedField().untracked(SELECT(keys)), keys.join('+')).toBe(false);
    }
  });

  it('may be there when a step that made one is not known to have been done: it is still asked about', () => {
    const field = colonText();
    field.applyUncertain(SHIFT_RIGHT);
    expect(field.untracked(type('a'))).toBe(true);
    // And a typing that is not known to have been done leaves it where it was.
    const again = colonText(SHIFT_RIGHT);
    again.applyUncertain(type('b'));
    expect(again.untracked(type('c'))).toBe(true);
  });
});

describe('a step whose outcome is not known', () => {
  it('leaves the cursor lost, so that the next piece is tried at every place, whatever the step was', () => {
    // "sk-abc", then a Home that may or may not have been done: the next piece may be at the start or at the end.
    const field = new TypedField();
    expect(run(field, [type('sk-abc')])).toEqual({ stoppedAt: null });
    field.applyUncertain(move('home'));
    expect(field.check(type('defghijklmnopqrs'))).toBe('secret');
    expect(field.check(type('de'))).toBeNull();
  });

  it('counts a piece that was typed as typed: what may be in the field is what is followed', () => {
    const field = new TypedField();
    expect(run(field, [type('sk-')])).toEqual({ stoppedAt: null });
    field.applyUncertain(type('abcdefgh'));
    expect(field.check(type('ijklmnop'))).toBe('secret');
  });

  it('is about what happens next: further typing or deleting is one that cannot be followed', () => {
    const field = new TypedField();
    field.apply(type('abc'));
    field.applyUncertain(erase('back'));
    expect(field.untracked(type('d'))).toBe(true);
    expect(field.untracked(erase('back'))).toBe(true);
    expect(field.untracked(move('left'))).toBe(false);
  });

  it('is nothing for a step that was refused by the engine: it was not done, and the field is as it was', () => {
    const field = new TypedField();
    expect(run(field, [type(FILLER)])).toEqual({ stoppedAt: null });
    // The engine did not do a Home: the cursor is at the end, and "sk-" typed there is no key.
    expect(field.check(type('sk-'))).toBeNull();
    expect(field.untracked(type('sk-'))).toBe(false);
  });
});

describe('what a chord does to a field', () => {
  it.each([
    [['a'], type('a')],
    [['z'], type('z')],
    [['7'], type('7')],
    [['shift', 'a'], type('A')],
    [['a', 'shift'], type('A')],
    [['space'], type(' ')],
    [['left'], move('left')],
    [['right'], move('right')],
    [['home'], move('home')],
    [['end'], move('end')],
    [['ctrl', 'home'], move('top')],
    [['ctrl', 'end'], move('bottom')],
    [['backspace'], erase('back')],
    [['delete'], erase('forward')],
  ] as Array<[string[], FieldEdit]>)('is %j: %j', (keys, edit) => {
    expect(editOfChord(keys)).toEqual(edit);
  });

  it.each([
    [['up']],
    [['down']],
    [['pageup']],
    [['pagedown']],
    [['ctrl', 'left']],
    [['ctrl', 'right']],
  ])('is a change of the field that cannot be followed, and takes no text away, for %j', (keys) => {
    expect(editOfChord(keys)).toEqual(LOST);
  });

  it.each([
    [['shift', 'left']],
    [['shift', 'right']],
    [['shift', 'end']],
    [['shift', 'home']],
    [['shift', 'up']],
    [['ctrl', 'a']],
    [['ctrl', 'shift', 'home']],
    [['ctrl', 'shift', 'end']],
    [['ctrl', 'shift', 'left']],
  ])('makes a selection, as far as can be told, for %j', (keys) => {
    expect(editOfChord(keys)).toEqual({ kind: 'lost', selection: 'make' });
  });

  it.each([[['escape']], [['alt', 'home']], [['alt', 'left']], [['ctrl', 's']], [['ctrl', 'c']]])(
    'leaves a selection as it is, and takes no text away, for %j',
    (keys) => {
      expect(editOfChord(keys)).toEqual({ kind: 'lost', selection: 'keep' });
    },
  );

  it.each([
    [['f1']],
    [['f2']],
    [['f4']],
    [['f5']],
    [['f9']],
    [['f12']],
    [['shift', 'f5']],
    [['ctrl', 'f5']],
    [['alt', 'f4']],
  ])(
    'is a command that a program answers as it likes, with text put in or taken away, for the function key %j',
    (keys) => {
      expect(editOfChord(keys)).toEqual({
        kind: 'lost',
        selection: 'keep',
        deletes: 'unknown',
        inserts: 'unknown',
      });
    },
  );

  it.each([[['ctrl', 'x']], [['shift', 'delete']]])(
    'takes away what is selected, whatever else it does, for %j',
    (keys) => {
      expect(editOfChord(keys)).toEqual({ kind: 'lost', deletes: 'selection' });
    },
  );

  it.each([[['enter']], [['shift', 'enter']]])(
    'is a line break that goes in at the cursor, and takes the cursor away, for %j',
    (keys) => {
      expect(editOfChord(keys)).toEqual({ kind: 'lost', deletes: 'selection', breaks: '\n' });
    },
  );

  it.each([[['tab']], [['shift', 'tab']]])(
    'is a tab that goes in at the cursor, or the move to another field, and takes the cursor away, for %j',
    (keys) => {
      expect(editOfChord(keys)).toEqual({ kind: 'lost', deletes: 'selection', breaks: '\t' });
    },
  );

  it('is a character that is not told, in place of what is selected, for a symbol typed with Shift', () => {
    expect(editOfChord(['shift', '1'])).toEqual({
      kind: 'lost',
      deletes: 'selection',
      inserts: 'unknown',
    });
  });

  it.each([[['ctrl', 'v']], [['ctrl', 'shift', 'v']], [['ctrl', 'alt', 'v']]])(
    'takes away what is selected and puts in what is on the clipboard, which is not told, for %j',
    (keys) => {
      expect(editOfChord(keys)).toEqual({ kind: 'lost', deletes: 'selection', inserts: 'unknown' });
    },
  );

  it.each([[['ctrl', 'backspace']], [['ctrl', 'delete']], [['shift', 'backspace']]])(
    'takes away text that cannot be told for %j',
    (keys) => {
      expect(editOfChord(keys)).toEqual({ kind: 'lost', deletes: 'unknown' });
    },
  );

  it.each([[['shift']], [['ctrl']], [['alt']], [['ctrl', 'shift']]])(
    'is nothing for %j, which presses no key',
    (keys) => {
      expect(editOfChord(keys)).toBeUndefined();
    },
  );
});

describe('a function key', () => {
  // Notepad puts the time and the date in where the cursor is, with F5: "4:36 AM 12/19/2026". A date ends in digits that
  // are hexadecimal, and twenty-eight more of them make a token of thirty-two.
  const STAMP = '4:36 AM 12/19/2026';
  const HEX_28 = '0123456789abcdef0123456789ab';

  it('may put text in that is not followed: what is typed after it asks, though the field was empty when it was pressed', () => {
    // What the field really holds is what makes a key; it is not what is followed.
    const real = `${STAMP}${HEX_28}`;
    expect(redactString(real)).not.toBe(real);

    const field = new TypedField();
    const f5 = editOfChord(['f5']) ?? LOST;
    // Nothing was typed that it could take apart: the key itself is let through.
    expect(run(field, [f5])).toEqual({ stoppedAt: null });
    // But what is followed is not the field any more, so the typing that would have made the token is asked about.
    expect(field.untracked(type(HEX_28))).toBe(true);
    expect(field.untracked(type('a'))).toBe(true);
    expect(field.untracked(erase('back'))).toBe(true);
  });

  it('is asked about when there is text that it could take apart, as any command that the program answers as it likes', () => {
    const field = new TypedField();
    run(field, [type('abc')]);
    expect(field.untracked(editOfChord(['f4']) ?? LOST)).toBe(true);
    const clean = new TypedField();
    expect(clean.untracked(editOfChord(['f4']) ?? LOST)).toBe(false);
  });
});

describe('for any steps that can be followed, the field never holds a key that was let through', () => {
  // The field as the program has it: text and the cursor, edited the way a text box is.
  class Truth {
    text = '';
    caret = 0;
    do(edit: FieldEdit): void {
      if (edit.kind === 'type') {
        this.text = this.text.slice(0, this.caret) + edit.text + this.text.slice(this.caret);
        this.caret += edit.text.length;
      } else if (edit.kind === 'move') {
        const to = {
          left: this.caret - 1,
          right: this.caret + 1,
          home: 0,
          end: this.text.length,
          top: 0,
          bottom: this.text.length,
        }[edit.to];
        this.caret = Math.min(this.text.length, Math.max(0, to));
      } else if (edit.kind === 'erase') {
        if (edit.direction === 'back' && this.caret > 0) {
          this.text = this.text.slice(0, this.caret - 1) + this.text.slice(this.caret);
          this.caret -= 1;
        } else if (edit.direction === 'forward') {
          this.text = this.text.slice(0, this.caret) + this.text.slice(this.caret + 1);
        }
      }
    }
  }

  const PIECES = [
    's',
    'k',
    '-',
    'sk',
    'sk-',
    'x',
    'xxxx',
    'xxxxxxxx',
    'xxxxxxxxxxxxxxxx',
    ' ',
    '.',
    '0',
    'a1',
    'Bearer ',
    'password=',
    'abcdef01',
    'abcdef0123456789',
  ];

  function step(random: Random): FieldEdit {
    const kind = random.int(0, 10);
    if (kind <= 5) return type(random.pick(PIECES));
    if (kind <= 8) return move(random.pick(['left', 'right', 'top', 'bottom'] as const));
    return erase(random.pick(['back', 'forward'] as const));
  }

  property(
    'whatever is typed in whatever order and wherever the cursor is put',
    (random) => {
      const field = new TypedField();
      const truth = new Truth();
      for (const edit of random.list(1, 60, () => step(random))) {
        if (field.check(edit) !== null) continue;
        field.apply(edit);
        truth.do(edit);
        if (redactString(truth.text) !== truth.text) {
          throw new Error(`The field holds a secret: ${JSON.stringify(truth.text)}`);
        }
      }
    },
    { runs: 400 },
  );
});
