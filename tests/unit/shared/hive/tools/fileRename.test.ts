import { describe, expect, it } from 'vitest';
import {
  EVERY_FILE,
  MAX_RENAME_STEPS,
  RenameRequestSchema,
  RenameStepSchema,
  type RenameRequest,
} from '@shared/hive/tools/fileRename';

const request = (over: Partial<RenameRequest> = {}): unknown => ({
  folder: 'Downloads',
  selection: EVERY_FILE,
  steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
  ...over,
});
const accepts = (value: unknown): boolean => RenameRequestSchema.safeParse(value).success;
const stepAccepted = (value: unknown): boolean => RenameStepSchema.safeParse(value).success;

describe('a request to rename files', () => {
  it('takes a folder, a selection and one to eight steps', () => {
    expect(accepts(request())).toBe(true);
    expect(accepts(request({ steps: [] }))).toBe(false);
    const step = { op: 'prefix', text: 'a' } as const;
    expect(accepts(request({ steps: Array.from({ length: MAX_RENAME_STEPS }, () => step) }))).toBe(
      true,
    );
    expect(
      accepts(request({ steps: Array.from({ length: MAX_RENAME_STEPS + 1 }, () => step) })),
    ).toBe(false);
  });

  it('takes one numbering at most', () => {
    const numbering = { op: 'number', start: 1, digits: 2, name: null, order: 'name' } as const;
    expect(accepts(request({ steps: [numbering] }))).toBe(true);
    expect(accepts(request({ steps: [numbering, numbering] }))).toBe(false);
  });

  it('takes nothing that it does not know: not a step, not a key, not a kind', () => {
    expect(stepAccepted({ op: 'regex', find: '.*', with: '' })).toBe(false);
    expect(stepAccepted({ op: 'prefix', text: 'a', extra: 1 })).toBe(false);
    expect(accepts({ ...(request() as object), extra: 1 })).toBe(false);
    expect(
      accepts(request({ selection: { kinds: ['program'], extensions: [], words: [] } as never })),
    ).toBe(false);
  });

  it('takes a selection of kinds, extensions without a dot in lower case, and up to three words', () => {
    const selection = { kinds: ['image'], extensions: ['heic', 'png'], words: ['a', 'b', 'c'] };
    expect(accepts(request({ selection: selection as never }))).toBe(true);
    expect(accepts(request({ selection: { ...selection, extensions: ['.png'] } as never }))).toBe(
      false,
    );
    expect(accepts(request({ selection: { ...selection, extensions: ['PNG'] } as never }))).toBe(
      false,
    );
    expect(
      accepts(request({ selection: { ...selection, words: ['a', 'b', 'c', 'd'] } as never })),
    ).toBe(false);
    expect(accepts(request({ selection: { ...selection, words: [''] } as never }))).toBe(false);
  });

  it('takes at most eight extensions, eight kinds and words of forty characters', () => {
    const base = { kinds: [], extensions: [], words: [] };
    const extensions = (count: number) => Array.from({ length: count }, (_, n) => `e${String(n)}`);
    expect(accepts(request({ selection: { ...base, extensions: extensions(8) } }))).toBe(true);
    expect(accepts(request({ selection: { ...base, extensions: extensions(9) } }))).toBe(false);
    expect(accepts(request({ selection: { ...base, extensions: ['a'.repeat(10)] } }))).toBe(true);
    expect(accepts(request({ selection: { ...base, extensions: ['a'.repeat(11)] } }))).toBe(false);
    const kinds = (count: number) => Array.from({ length: count }, () => 'image' as const);
    expect(accepts(request({ selection: { ...base, kinds: kinds(8) } }))).toBe(true);
    expect(accepts(request({ selection: { ...base, kinds: kinds(9) } }))).toBe(false);
    expect(accepts(request({ selection: { ...base, words: ['a'.repeat(40)] } }))).toBe(true);
    expect(accepts(request({ selection: { ...base, words: ['a'.repeat(41)] } }))).toBe(false);
    expect(accepts(request({ folder: 'a'.repeat(60) }))).toBe(true);
    expect(accepts(request({ folder: 'a'.repeat(61) }))).toBe(false);
    expect(accepts(request({ folder: '' }))).toBe(false);
  });
});

describe('the text that a step puts into a name', () => {
  it('may be nothing for the text that takes the place of what is found, and for no other text', () => {
    expect(stepAccepted({ op: 'replace', find: 'a', with: '' })).toBe(true);
    expect(stepAccepted({ op: 'replace', find: '', with: 'a' })).toBe(false);
    expect(stepAccepted({ op: 'prefix', text: '' })).toBe(false);
    expect(stepAccepted({ op: 'suffix', text: '' })).toBe(false);
  });

  it('is no more than sixty characters', () => {
    expect(stepAccepted({ op: 'prefix', text: 'a'.repeat(60) })).toBe(true);
    expect(stepAccepted({ op: 'prefix', text: 'a'.repeat(61) })).toBe(false);
    expect(stepAccepted({ op: 'replace', find: 'a'.repeat(61), with: '' })).toBe(false);
  });

  it('is nothing that a disk would not take in a name, nor anything that cannot be seen', () => {
    for (const bad of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\tb']) {
      expect(stepAccepted({ op: 'prefix', text: bad })).toBe(false);
      expect(stepAccepted({ op: 'replace', find: 'a', with: bad })).toBe(false);
    }
    for (const hidden of ['a\u200bb', 'a\u202eb', 'a\u00adb', 'a\u2060b']) {
      expect(stepAccepted({ op: 'suffix', text: hidden })).toBe(false);
      expect(stepAccepted({ op: 'replace', find: hidden, with: 'x' })).toBe(false);
      expect(accepts(request({ selection: { kinds: [], extensions: [], words: [hidden] } }))).toBe(
        false,
      );
    }
    expect(stepAccepted({ op: 'prefix', text: '2026 \u00e9\u00e8 \u4e2d\u6587 ' })).toBe(true);
  });

  it('is not made of what cannot be seen, whichever of the three kinds of such characters it is: one that formats (Cf), one that is a control above the first thirty-two (Cc), one that is ignored by default and is neither', () => {
    for (const hidden of ['a\u0600b', 'a\u0085b', 'a\u007fb', 'a\u034fb', 'a\u115fb']) {
      expect(stepAccepted({ op: 'prefix', text: hidden }), JSON.stringify(hidden)).toBe(false);
    }
  });

  it('takes no word of a selection that is not an extension: not nothing, not more than ten letters or digits', () => {
    const extensions = (list: string[]) =>
      accepts(request({ selection: { kinds: [], extensions: list, words: [] } }));
    expect(extensions(['pdf', 'jpeg2000'])).toBe(true);
    expect(extensions([''])).toBe(false);
    expect(extensions(['a'.repeat(11)])).toBe(false);
    expect(extensions(['PDF'])).toBe(false);
  });

  it('may be what a name may not end with, since more is put after it, and may be what is searched for even when no name has it', () => {
    expect(stepAccepted({ op: 'prefix', text: 'a. ' })).toBe(true);
    expect(stepAccepted({ op: 'replace', find: ':', with: '-' })).toBe(true);
  });

  it('has a number that is a whole number in range, and digits from one to six', () => {
    const number = { op: 'number', start: 1, digits: 3, name: null, order: 'date' } as const;
    expect(stepAccepted(number)).toBe(true);
    expect(stepAccepted({ ...number, start: -1 })).toBe(false);
    expect(stepAccepted({ ...number, start: 1.5 })).toBe(false);
    expect(stepAccepted({ ...number, start: 1_000_000 })).toBe(false);
    expect(stepAccepted({ ...number, digits: 0 })).toBe(false);
    expect(stepAccepted({ ...number, digits: 1.5 })).toBe(false);
    expect(stepAccepted({ ...number, digits: 7 })).toBe(false);
    expect(stepAccepted({ ...number, order: 'size' })).toBe(false);
    expect(stepAccepted({ ...number, name: 'Holiday' })).toBe(true);
    expect(stepAccepted({ ...number, name: '' })).toBe(false);
    expect(stepAccepted({ ...number, name: 'a/b' })).toBe(false);
  });
});
