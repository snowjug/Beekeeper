import { describe, expect, it } from 'vitest';
import {
  chordKind,
  KEY_NAMES,
  MAX_CHORD_KEYS,
  normaliseKey,
  parseChord,
  sameWindow,
  typedByChord,
} from '@shared/hive/drive';

describe('the keys a task may press', () => {
  it('are letters, digits, function keys, ctrl, shift, alt and the named keys, and never the Windows key', () => {
    for (const key of [
      'a',
      'z',
      '0',
      '9',
      'f1',
      'f12',
      'ctrl',
      'shift',
      'alt',
      'enter',
      'pagedown',
      'left',
    ]) {
      expect(KEY_NAMES.has(key), key).toBe(true);
    }
    for (const key of [
      'win',
      'windows',
      'meta',
      'super',
      'cmd',
      'command',
      'f13',
      'capslock',
      '',
    ]) {
      expect(KEY_NAMES.has(key), key).toBe(false);
    }
  });

  it('are named the way a person writes them: case, spaces, esc and return', () => {
    expect(normaliseKey(' Ctrl ')).toBe('ctrl');
    expect(normaliseKey('ESC')).toBe('escape');
    expect(normaliseKey('Return')).toBe('enter');
    expect(normaliseKey('Enter')).toBe('enter');
  });
});

describe('a chord', () => {
  it('is one to four known keys, with at most one that is not a modifier', () => {
    expect(parseChord(['Ctrl', 'S'])).toEqual({ ok: true, keys: ['ctrl', 's'] });
    expect(parseChord(['enter'])).toEqual({ ok: true, keys: ['enter'] });
    expect(parseChord(['ctrl', 'shift', 'alt', 'f5'])).toEqual({
      ok: true,
      keys: ['ctrl', 'shift', 'alt', 'f5'],
    });
  });

  it.each([
    ['no keys', []],
    ['more keys than a hand has', ['ctrl', 'shift', 'alt', 'f', 'g']],
    ['the Windows key', ['win', 'r']],
    ['an unknown key', ['hyper']],
    ['two keys that are not modifiers', ['a', 'b']],
    ['a key twice', ['ctrl', 'ctrl']],
  ])('is refused with %s, in words', (_label, keys) => {
    const chord = parseChord(keys);
    expect(chord.ok).toBe(false);
    if (!chord.ok) expect(chord.message.length).toBeGreaterThan(10);
  });

  it('says which key was not known, shortened, and that the Windows key is never allowed', () => {
    const chord = parseChord(['x'.repeat(50) + 'win']);
    expect(chord).toMatchObject({ ok: false });
    if (!chord.ok) {
      expect(chord.message).toContain('Windows key is never allowed');
      expect(chord.message.length).toBeLessThan(120);
    }
    expect(MAX_CHORD_KEYS).toBe(4);
  });

  it('is the kind of step it comes to: closing a window and deleting are the ones that must always ask', () => {
    expect(chordKind(['alt', 'f4'])).toBe('app.close');
    expect(chordKind(['delete'])).toBe('input.delete');
    expect(chordKind(['shift', 'delete'])).toBe('input.delete');
    expect(chordKind(['ctrl', 's'])).toBe('input.key');
    expect(chordKind(['backspace'])).toBe('input.key');
  });

  it.each([[['ctrl', 'v']], [['v', 'ctrl']], [['ctrl', 'shift', 'v']], [['ctrl', 'alt', 'v']]])(
    'knows that %j pastes from the clipboard',
    (keys) => {
      expect(chordKind(keys)).toBe('clipboard.paste');
    },
  );

  it.each([[['v']], [['shift', 'v']], [['ctrl', 'c']], [['ctrl', 'x']], [['ctrl', 'z']]])(
    'does not take %j for a paste',
    (keys) => {
      expect(chordKind(keys)).toBe('input.key');
    },
  );
});

describe('what a chord types', () => {
  it.each([
    [['a'], 'a'],
    [['z'], 'z'],
    [['7'], '7'],
    [['shift', 'a'], 'A'],
    [['a', 'shift'], 'A'],
    [['space'], ' '],
    [['enter'], '\n'],
    [['tab'], '\t'],
  ])('is %j: %j', (keys, typed) => {
    expect(typedByChord(keys)).toBe(typed);
  });

  it.each([
    [['ctrl', 'e']],
    [['alt', 'a']],
    [['ctrl', 'shift', 'a']],
    [['shift']],
    [['f5']],
    [['escape']],
    [['backspace']],
    [['delete']],
    [['left']],
    [['home']],
  ])('is nothing for %j, which types no text', (keys) => {
    expect(typedByChord(keys)).toBeUndefined();
  });
});

describe('the window in front', () => {
  const notepad = { title: 'Untitled - Notepad', app: 'notepad' };

  it('is the same when nothing is known of either, or when both say the same', () => {
    expect(sameWindow(null, null)).toBe(true);
    expect(sameWindow(notepad, { ...notepad })).toBe(true);
  });

  it('is not the same when one is unknown, or the program or the title differs', () => {
    expect(sameWindow(null, notepad)).toBe(false);
    expect(sameWindow(notepad, null)).toBe(false);
    expect(sameWindow(notepad, { ...notepad, title: 'Other - Notepad' })).toBe(false);
    expect(sameWindow(notepad, { ...notepad, app: 'wordpad' })).toBe(false);
    expect(sameWindow({ title: 'x', app: null }, { title: 'x', app: null })).toBe(true);
  });
});
