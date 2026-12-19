import { describe, expect, it } from 'vitest';
import { CHECK_REQUEST, readVerdict } from '@main/hive/queen/check';

describe('reading what a model says after it checked its work', () => {
  it.each([
    ['CHECKED: the report is open', { kind: 'done', detail: 'the report is open' }],
    [
      'checked - the title now reads report.docx',
      { kind: 'done', detail: 'the title now reads report.docx' },
    ],
    ['**Checked:** the list shows two files', { kind: 'done', detail: 'the list shows two files' }],
    ['Done: it is saved', { kind: 'done', detail: 'it is saved' }],
    ['NOT DONE: the file is not saved', { kind: 'not-done', detail: 'the file is not saved' }],
    ['> Not done \u2014 no dialog opened', { kind: 'not-done', detail: 'no dialog opened' }],
    ['not done', { kind: 'not-done', detail: '' }],
    ['CHECKED', { kind: 'done', detail: '' }],
  ])('reads %j', (text, expected) => {
    expect(readVerdict(text)).toEqual(expected);
  });

  it('reads the first line only, and skips empty lines before it', () => {
    expect(readVerdict('\n\n  CHECKED: it is open\nNOT DONE: something else')).toEqual({
      kind: 'done',
      detail: 'it is open',
    });
  });

  it.each([
    'Looks fine to me',
    'I checked it and it is done',
    'Not sure',
    'CHECKEDX: yes',
    '',
    '   ',
    // A sentence that only starts with the word is not a verdict: what follows the word must be set off from it.
    'Checked the screen and the file is not saved',
    'Done but the dialog is still open',
    'Not done yet, but nearly',
    'Checked it',
  ])('finds no verdict in %j', (text) => {
    expect(readVerdict(text)).toBeNull();
  });

  it.each([
    ['Checked.', { kind: 'done', detail: '' }],
    ['**Not done**', { kind: 'not-done', detail: '' }],
    ['NOT DONE!', { kind: 'not-done', detail: '' }],
    ['Checked \u2013 the list is sorted', { kind: 'done', detail: 'the list is sorted' }],
  ])(
    'reads a verdict that is set off from what follows, or has nothing after it: %j',
    (text, expected) => {
      expect(readVerdict(text)).toEqual(expected);
    },
  );

  // A model that says that the work is not done is believed, whichever mark it puts after the words: the other way costs
  // the user a task that ends well on work that was not done.
  it.each([
    ['NOT DONE. the file is not saved', 'the file is not saved'],
    ['Not done, the dialog is still open', 'the dialog is still open'],
    ['**NOT DONE.** No title yet.', 'No title yet.'],
    ['not done! nothing was typed', 'nothing was typed'],
    ['> NOT DONE; the list is empty', 'the list is empty'],
  ])('reads a not-done verdict that a mark sets off from its reason: %j', (text, detail) => {
    expect(readVerdict(text)).toEqual({ kind: 'not-done', detail });
  });

  it.each(['Not done yet, but nearly', 'Not done yet. Wait', 'Not doneness is a word'])(
    'still finds no verdict where the words "not done" go on into a sentence: %j',
    (text) => {
      expect(readVerdict(text)).toBeNull();
    },
  );

  it('does not take a "checked" or "done" that is only set off by a period or a comma for a verdict: only not-done is', () => {
    for (const text of ['Checked. The file is saved', 'Done, it is saved']) {
      expect(readVerdict(text)).toBeNull();
    }
  });

  it('keeps what a model saw to one line of at most 300 characters', () => {
    const long = `CHECKED: ${'the window shows it '.repeat(40)}\nnext line`;
    const verdict = readVerdict(long);
    expect(verdict?.kind).toBe('done');
    expect(verdict?.detail.length).toBeLessThanOrEqual(300);
    expect(verdict?.detail).not.toContain('\n');
  });

  it('is asked for in the words the reader knows', () => {
    expect(CHECK_REQUEST).toContain('CHECKED:');
    expect(CHECK_REQUEST).toContain('NOT DONE:');
  });
});
