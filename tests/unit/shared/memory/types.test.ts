import { describe, expect, it } from 'vitest';
import { canInvoke, canReceive } from '@shared/ipc/channels';
import {
  MEMORY_LIMITS,
  MemoryFileSchema,
  MemoryItemSchema,
  isMemoryText,
  type MemoryItem,
} from '@shared/memory/types';
import { memoryInvokeSchemas } from '@shared/ipc/areas/memory.contract';
import { WINDOW_ROLES } from '@shared/windows';

const item = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  version: 1,
  kind: 'preference',
  text: 'I prefer the Edge browser',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  ...extra,
});

describe('the text of a memory', () => {
  it.each([
    'I prefer the Edge browser',
    'मेरा पसंदीदा ब्राउज़र एज है',
    'x',
    'a'.repeat(MEMORY_LIMITS.textChars),
    'tea; and coffee (with milk) - "no sugar"',
  ])('is one line of shown text: %j', (text) => {
    expect(isMemoryText(text, MEMORY_LIMITS.textChars)).toBe(true);
  });

  it.each([
    ['nothing', ''],
    ['only blanks', '   '],
    ['blanks at the ends', ' tea '],
    ['a line break', 'tea\ncoffee'],
    ['a carriage return', 'tea\rcoffee'],
    ['a tab', 'tea\tcoffee'],
    ['a control character', 'tea\u0007coffee'],
    ['the control characters of the second block', 'tea\u0085coffee'],
    ['a line separator', 'tea\u2028coffee'],
    ['a paragraph separator', 'tea\u2029coffee'],
    ['more than the limit', 'a'.repeat(MEMORY_LIMITS.textChars + 1)],
  ])('is not: %s', (_what, text) => {
    expect(isMemoryText(text, MEMORY_LIMITS.textChars)).toBe(false);
  });

  // p5-code-review P2: the limit is in characters, and a character that is outside the Basic Multilingual Plane (an emoji, a rare Chinese character, a letter of a maths
  // alphabet) is one, though it takes two units of a string: "300 characters at most" is what the user is told, and what they count.
  describe('counted in characters, as a person counts them', () => {
    const bee = '\u{1F41D}';
    const max = MEMORY_LIMITS.textChars;

    it('keeps as many emoji as the limit, and not one more', () => {
      expect(isMemoryText(bee.repeat(max), max)).toBe(true);
      expect(isMemoryText(bee.repeat(max + 1), max)).toBe(false);
    });

    it('counts a mix of characters of one unit and of two as the number of characters', () => {
      expect(isMemoryText(bee.repeat(150) + 'a'.repeat(150), max)).toBe(true);
      expect(isMemoryText(bee.repeat(150) + 'a'.repeat(151), max)).toBe(false);
      expect(isMemoryText(bee.repeat(max - 1) + 'a', max)).toBe(true);
      expect(isMemoryText('a' + bee.repeat(max), max)).toBe(false);
    });

    it('holds the value of a typed memory to the same count', () => {
      const typed = (value: string) =>
        MemoryItemSchema.safeParse(item({ key: 'default_browser', value })).success;
      expect(typed(bee.repeat(MEMORY_LIMITS.valueChars))).toBe(true);
      expect(typed(bee.repeat(MEMORY_LIMITS.valueChars + 1))).toBe(false);
    });

    it('refuses a text of more than twice the limit in units, whatever it is made of', () => {
      expect(isMemoryText(bee.repeat(max * 100), max)).toBe(false);
      expect(isMemoryText(`${'a'.repeat(max * 2)}b`, max)).toBe(false);
      expect(isMemoryText(`${bee.repeat(max)}${bee}`, max)).toBe(false);
    });
  });
});

describe('one memory', () => {
  it('is what its schema says, and nothing more: a field that is not in it is refused', () => {
    expect(MemoryItemSchema.safeParse(item()).success).toBe(true);
    expect(MemoryItemSchema.safeParse(item({ uses: 3 })).success).toBe(false);
    expect(MemoryItemSchema.safeParse(item({ lastUsedAt: 1 })).success).toBe(false);
  });

  it.each([
    ['a kind that is not one', { kind: 'secret' }],
    ['no id', { id: '' }],
    ['an id with a slash in it', { id: 'a/b/c/d/e/f/g/h' }],
    ['an id that is too short', { id: 'abc' }],
    ['an id that is too long', { id: 'a'.repeat(MEMORY_LIMITS.idChars + 1) }],
    ['a version of zero', { version: 0 }],
    ['a version that is not a whole number', { version: 1.5 }],
    ['a time before 1970', { createdAt: -1 }],
    ['a text of two lines', { text: 'one\ntwo' }],
    ['a text of nothing', { text: '' }],
  ])('is refused with %s', (_what, extra) => {
    expect(MemoryItemSchema.safeParse(item(extra)).success).toBe(false);
  });

  it('may be a typed one, with a key and a value together, and not one of them alone', () => {
    expect(
      MemoryItemSchema.safeParse(item({ key: 'default_browser', value: 'msedge' })).success,
    ).toBe(true);
    expect(MemoryItemSchema.safeParse(item({ key: 'default_browser' })).success).toBe(false);
    expect(MemoryItemSchema.safeParse(item({ value: 'msedge' })).success).toBe(false);
  });

  it.each([
    ['a key with capitals', { key: 'Default', value: 'x' }],
    ['a key that begins with a digit', { key: '1abc', value: 'x' }],
    ['a key with a space', { key: 'a b', value: 'x' }],
    ['a key that is too long', { key: 'a'.repeat(MEMORY_LIMITS.keyChars + 1), value: 'x' }],
    ['a value of two lines', { key: 'abc', value: 'a\nb' }],
    ['a value that is too long', { key: 'abc', value: 'a'.repeat(MEMORY_LIMITS.valueChars + 1) }],
  ])('is refused with %s', (_what, extra) => {
    expect(MemoryItemSchema.safeParse(item(extra)).success).toBe(false);
  });
});

describe('the file that holds the memories once it is opened', () => {
  const file = (items: unknown[], extra: Record<string, unknown> = {}) => ({
    version: 1,
    items,
    ...extra,
  });
  const many = (count: number): MemoryItem[] =>
    Array.from({ length: count }, (_, index) =>
      MemoryItemSchema.parse(item({ id: `id-number-${String(index).padStart(6, '0')}` })),
    );

  it('holds at most the memories that the limit says, with ids that are all different', () => {
    expect(MemoryFileSchema.safeParse(file(many(MEMORY_LIMITS.items))).success).toBe(true);
    expect(MemoryFileSchema.safeParse(file(many(MEMORY_LIMITS.items + 1))).success).toBe(false);
    expect(MemoryFileSchema.safeParse(file([item(), item()])).success).toBe(false);
  });

  it('has the version of its format, and nothing else in it', () => {
    expect(MemoryFileSchema.safeParse(file([])).success).toBe(true);
    expect(MemoryFileSchema.safeParse(file([], { version: 2 })).success).toBe(false);
    expect(MemoryFileSchema.safeParse(file([], { extra: true })).success).toBe(false);
    expect(MemoryFileSchema.safeParse({ items: [] }).success).toBe(false);
  });
});

describe('what a window may ask of the memory', () => {
  const forget = memoryInvokeSchemas['memory:forget'].input;
  const everything = memoryInvokeSchemas['memory:forgetAll'].input;
  const fresh = memoryInvokeSchemas['memory:startFresh'].input;

  it('is for the settings window alone: no other window lists, edits, forgets or is told of the memory', () => {
    for (const role of WINDOW_ROLES) {
      const only = role === 'settings';
      for (const channel of [
        'memory:view',
        'memory:edit',
        'memory:forget',
        'memory:forgetAll',
        'memory:startFresh',
      ]) {
        expect(canInvoke(role, channel), `${role} ${channel}`).toBe(only);
      }
      expect(canReceive(role, 'memory:changed'), `${role} memory:changed`).toBe(only);
    }
  });
  it('names the memory that it forgets, by its id and the version that it saw', () => {
    expect(forget.safeParse({ id: 'a1b2c3d4-e5f6-7890', version: 3 }).success).toBe(true);
    expect(forget.safeParse({ id: 'a1b2c3d4-e5f6-7890' }).success).toBe(false);
    expect(forget.safeParse({ version: 3 }).success).toBe(false);
    expect(forget.safeParse({ id: 'a1b2c3d4-e5f6-7890', version: 3, text: 'x' }).success).toBe(
      false,
    );
  });

  it('says that it means it, to start afresh', () => {
    expect(fresh.safeParse({ confirm: true }).success).toBe(true);
    expect(fresh.safeParse({ confirm: false }).success).toBe(false);
    expect(fresh.safeParse({}).success).toBe(false);
    expect(fresh.safeParse(undefined).success).toBe(false);
  });

  // p5-code-review P0 #5: a request to forget all of it names the list that the user confirmed, by its snapshot, so that what was kept after the
  // list was shown is not forgotten unseen.
  it('says that it means it, and names the list that it forgets all of, to forget everything', () => {
    const snapshot = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    expect(everything.safeParse({ confirm: true, snapshot }).success).toBe(true);
    for (const bad of [
      { confirm: true },
      { snapshot },
      { confirm: false, snapshot },
      { confirm: true, snapshot: 'abc' },
      { confirm: true, snapshot: snapshot.toUpperCase() },
      { confirm: true, snapshot: `${snapshot}0` },
      { confirm: true, snapshot: 42 },
      { confirm: true, snapshot, extra: 1 },
      {},
      undefined,
    ]) {
      expect(everything.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  describe('to edit one thing', () => {
    const edit = memoryInvokeSchemas['memory:edit'].input;
    const asked = { id: 'a1b2c3d4-e5f6-7890', version: 3, text: 'I prefer Edge' };

    it('names the memory by its id and the version that it saw, and gives the new words', () => {
      expect(edit.parse(asked)).toEqual(asked);
    });

    it.each(['id', 'version', 'text'])('does not take a request that has no %s', (field) => {
      const without = Object.fromEntries(Object.entries(asked).filter(([key]) => key !== field));
      expect(edit.safeParse(without).success).toBe(false);
    });

    it.each([undefined, null, 'text', 5, []])('does not take %j in place of the three', (value) => {
      expect(edit.safeParse(value).success).toBe(false);
    });

    it('has nothing in it that is not those three: a field that is not one is refused', () => {
      expect(edit.safeParse({ ...asked, kind: 'note' }).success).toBe(false);
      expect(edit.safeParse({ ...asked, key: 'default_browser', value: 'Edge' }).success).toBe(
        false,
      );
    });

    it('takes words of one to 300 characters, once the blanks at their ends are cut, and hands on the words that were cut', () => {
      const longest = 'a'.repeat(MEMORY_LIMITS.textChars);
      expect(edit.parse({ ...asked, text: '  I prefer Edge  ' }).text).toBe('I prefer Edge');
      expect(edit.parse({ ...asked, text: longest }).text).toBe(longest);
      expect(edit.parse({ ...asked, text: ` ${longest} ` }).text).toBe(longest);
      expect(edit.safeParse({ ...asked, text: `${longest}a` }).success).toBe(false);
      expect(edit.safeParse({ ...asked, text: '' }).success).toBe(false);
      expect(edit.safeParse({ ...asked, text: ' \t  ' }).success).toBe(false);
    });

    it('asks no more of the words than their length: what makes them one line is for the memory to say, in an answer that the page shows', () => {
      expect(edit.safeParse({ ...asked, text: 'two\nlines' }).success).toBe(true);
    });

    it('counts the words as the memory counts them, in characters as a person does: 300 emoji are 300, and 301 are too many', () => {
      const bee = '\u{1F41D}';
      expect(edit.safeParse({ ...asked, text: bee.repeat(MEMORY_LIMITS.textChars) }).success).toBe(
        true,
      );
      expect(
        edit.safeParse({ ...asked, text: bee.repeat(MEMORY_LIMITS.textChars + 1) }).success,
      ).toBe(false);
      expect(
        edit.safeParse({ ...asked, text: `${bee.repeat(150)}${'a'.repeat(150)}` }).success,
      ).toBe(true);
      expect(
        edit.safeParse({ ...asked, text: bee.repeat(MEMORY_LIMITS.textChars * 100) }).success,
      ).toBe(false);
    });

    it.each([
      ['a version of 0', { version: 0 }],
      ['a version that is a fraction', { version: 1.5 }],
      ['a version that is text', { version: '3' }],
      ['a version past the largest', { version: 1_000_001 }],
      ['an id that is too short', { id: 'short' }],
      ['an id with a character that no id has', { id: 'a1b2c3d4 e5f6' }],
      ['an id of more than 64 characters', { id: 'a'.repeat(65) }],
      ['words that are not text', { text: 5 }],
    ])('does not take %s', (_what, change) => {
      expect(edit.safeParse({ ...asked, ...change }).success).toBe(false);
    });

    it('takes the smallest version and the largest', () => {
      expect(edit.safeParse({ ...asked, version: 1 }).success).toBe(true);
      expect(edit.safeParse({ ...asked, version: 1_000_000 }).success).toBe(true);
    });
  });
});
