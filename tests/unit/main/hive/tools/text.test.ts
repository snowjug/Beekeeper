import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import { line, literal, paragraph, plainLine, UNSEEN_PROBLEM } from '@main/hive/tools/text';

/** What a shape says is wrong with a value: nothing when it is taken. */
const problems = (shape: ZodType, value: unknown): string[] => {
  const result = shape.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe('the shapes of text that a tool takes from a model', () => {
  it('has line for words that nothing saves or sends (a name, a label): one line, no control character, and a character that is not seen is not its business', () => {
    const shape = line(20);
    expect(shape.safeParse('  Paste  ').data).toBe('Paste');
    expect(shape.safeParse('Pa\u200bste').success).toBe(true);
    for (const bad of ['', '   ', 'a\nb', 'a\u0000b', 'x'.repeat(21)]) {
      expect(problems(shape, bad), JSON.stringify(bad)).not.toEqual([]);
    }
  });

  it('has plainLine for a line that a step saves, sends or drafts: no character that is not seen either, and the reason said once', () => {
    const shape = plainLine(20);
    expect(shape.safeParse('  best pizza  ').data).toBe('best pizza');
    expect(shape.safeParse('\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645').success).toBe(true);
    for (const bad of ['a\u200bb', 'a\u2764\u200d\u2764', '\u202eabc', 'abc\u2060']) {
      expect(problems(shape, bad), JSON.stringify(bad)).toEqual([UNSEEN_PROBLEM]);
    }
    expect(problems(shape, 'a\u0007b')).toEqual(['Use one line of plain text.']);
    expect(problems(shape, 'a\nb')).toEqual(['Use one line of plain text.']);
    expect(problems(shape, 'x'.repeat(21))).not.toEqual([]);
  });

  it('has paragraph for a few lines: line breaks and tabs, no control character, no character that is not seen', () => {
    const shape = paragraph(50);
    expect(problems(shape, 'milk\n\teggs')).toEqual([]);
    expect(problems(shape, 'a\u0000b')).toEqual(['Use plain text without control characters.']);
    expect(problems(shape, 'a\u200bb')).toEqual([UNSEEN_PROBLEM]);
    expect(problems(shape, 'a\u2764\u200d\u2764')).toEqual([UNSEEN_PROBLEM]);
    expect(
      problems(shape, '\u{1F468}\u200d\u{1F469}\u200d\u{1F467} \u0645\u06cc\u200c\u062e'),
    ).toEqual([]);
  });

  it('has literal for a text that is typed as it is given: the blanks at its ends stay, and a character that is not seen is for the tool that types it to look at, after it has looked for a secret', () => {
    const shape = literal(20);
    expect(shape.safeParse('  a \n').data).toBe('  a \n');
    expect(shape.safeParse('a\u200bb').success).toBe(true);
    for (const bad of ['', '   ', 'a\u0000b', 'x'.repeat(21)]) {
      expect(problems(shape, bad), JSON.stringify(bad)).not.toEqual([]);
    }
  });
});
