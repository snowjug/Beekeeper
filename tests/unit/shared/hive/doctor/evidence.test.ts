import { describe, expect, it } from 'vitest';
import {
  EvidenceBook,
  MAX_LABEL_CHARS,
  MAX_RECORDS,
  MAX_VALUE_CHARS,
  RECORD_ID,
  RECORD_KINDS,
  type EvidenceInput,
} from '@shared/hive/doctor/evidence';
import { property } from '../../../support/property';

const memory: EvidenceInput = {
  id: 'mem.used',
  kind: 'metric',
  label: 'Memory in use',
  value: '93% (14.8 of 15.9 GB)',
  at: 1_000,
};

describe('the evidence book', () => {
  it('hands back the id of what it was given, and gives the record back by it, in the order that they were made', () => {
    const book = new EvidenceBook();
    expect(book.cite(memory)).toBe('mem.used');
    expect(book.cite({ ...memory, id: 'cpu.busy', label: 'Processor busy', value: '91%' })).toBe(
      'cpu.busy',
    );
    expect(book.get('mem.used')).toEqual(memory);
    expect(book.has('cpu.busy')).toBe(true);
    expect(book.has('disk.c')).toBe(false);
    expect(book.get('disk.c')).toBeUndefined();
    expect(book.records().map((record) => record.id)).toEqual(['mem.used', 'cpu.busy']);
    expect(book.size).toBe(2);
  });

  it('takes the same record twice as the same record', () => {
    const book = new EvidenceBook();
    book.cite(memory);
    expect(book.cite({ ...memory })).toBe('mem.used');
    expect(book.size).toBe(1);
  });

  it('refuses an id that is already used for other words, in any part of them, and keeps the first', () => {
    const book = new EvidenceBook();
    book.cite(memory);
    for (const other of [
      { ...memory, value: '94% (14.9 of 15.9 GB)' },
      { ...memory, label: 'Memory used' },
      { ...memory, kind: 'program' as const },
    ]) {
      expect(() => book.cite(other)).toThrow(/already made, with other words/);
    }
    expect(book.get('mem.used')).toEqual(memory);
  });

  it.each([
    '',
    'Mem.used',
    '1mem',
    'mem used',
    'mem/used',
    '-mem',
    'mem\u200bused',
    'a'.repeat(65),
  ])('refuses %j as an id', (id) => {
    expect(() => new EvidenceBook().cite({ ...memory, id })).toThrow(/is not the id of a record/);
  });

  it('takes the longest id that is allowed', () => {
    expect(RECORD_ID.test(`a${'b'.repeat(63)}`)).toBe(true);
    expect(new EvidenceBook().cite({ ...memory, id: `a${'b'.repeat(63)}` })).toHaveLength(64);
  });

  it('refuses a kind of record that there is not', () => {
    expect(() =>
      new EvidenceBook().cite({ ...memory, kind: 'secret' as unknown as EvidenceInput['kind'] }),
    ).toThrow(/is not a kind of record/);
    expect(RECORD_KINDS).toContain('metric');
  });

  it('makes the words one plain line and cuts them, so that nothing that the PC wrote is kept as it came', () => {
    const book = new EvidenceBook();
    book.cite({
      ...memory,
      label: `Line one\nline two\u202e${'x'.repeat(200)}`,
      value: `a\u200bb\tc ${'y'.repeat(400)}`,
    });
    const record = book.get('mem.used');
    expect(record?.label).not.toMatch(/[\n\u202e]/);
    expect(Array.from(record?.label ?? '').length).toBeLessThanOrEqual(MAX_LABEL_CHARS);
    expect(record?.value).toMatch(/^ab c y+\u2026$/);
    expect(Array.from(record?.value ?? '').length).toBeLessThanOrEqual(MAX_VALUE_CHARS);
  });

  it('holds no more records than a diagnosis may', () => {
    const book = new EvidenceBook();
    for (let index = 0; index < MAX_RECORDS; index += 1) {
      book.cite({ ...memory, id: `rec.${index.toString()}` });
    }
    expect(() => book.cite({ ...memory, id: 'one.too.many' })).toThrow(/so many records/);
    // What is there is still there, and what was made is still the same record.
    expect(book.cite({ ...memory, id: 'rec.0' })).toBe('rec.0');
    expect(book.size).toBe(MAX_RECORDS);
  });

  property('keeps the words of every record plain whatever it was given', (random) => {
    const book = new EvidenceBook();
    const id = book.cite({
      id: 'x.y',
      kind: random.pick(RECORD_KINDS),
      label: random.text(0, 120),
      value: random.text(0, 250),
      at: random.int(0, 10_000),
    });
    const record = book.get(id);
    for (const words of [record?.label ?? '', record?.value ?? '']) {
      expect(words).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
      expect(words).toBe(words.trim());
    }
  });
});
