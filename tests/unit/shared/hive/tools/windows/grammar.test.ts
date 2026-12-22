import { describe, expect, it } from 'vitest';
import { parseArrange, type ParsedArrange } from '@shared/hive/tools/windows/grammar';
import type { ArrangeRequest } from '@shared/hive/tools/windows/types';

const request = (parsed: ParsedArrange | null): ArrangeRequest => {
  if (parsed?.kind !== 'arrange')
    throw new Error(`not a request to arrange: ${JSON.stringify(parsed)}`);
  return parsed.request;
};

describe('the words that snap a window to a place of its monitor', () => {
  it.each([
    ['snap this window left', 'left'],
    ['snap this window to the left', 'left'],
    ['snap this window to the left half', 'left'],
    ['snap window right', 'right'],
    ['snap left', 'left'],
    ['snap to the right side', 'right'],
    ['put this window on the left', 'left'],
    ['move this window to the right half', 'right'],
    ['dock this window to the top', 'top'],
    ['move this window to the bottom half', 'bottom'],
    ['snap this window to the top left', 'top-left'],
    ['snap this window to the top-right corner', 'top-right'],
    ['put this window in the bottom left corner', 'bottom-left'],
    ['move this to the lower right quarter', 'bottom-right'],
    ['snap this window to the left third', 'left-third'],
    ['snap this window to the middle third', 'middle-third'],
    ['snap this window to the right third', 'right-third'],
    ['snap this window to the left two thirds', 'left-two-thirds'],
    ['snap this window to the right two thirds', 'right-two-thirds'],
    ['put the current window on the right', 'right'],
    ['center this window', 'center'],
    ['centre the window', 'center'],
    ['put this window in the center', 'center'],
  ])('"%s"', (words, where) => {
    expect(request(parseArrange(words))).toEqual({
      operation: { kind: 'snap', where },
      subject: { kind: 'this' },
    });
  });

  it('names the programs when a program is named', () => {
    expect(request(parseArrange('snap chrome to the left'))).toEqual({
      operation: { kind: 'snap', where: 'left' },
      subject: { kind: 'apps', names: ['chrome'] },
    });
  });

  it.each([
    ['snap this app to the left', 'left'],
    ['snap this program to the right', 'right'],
    ['snap app left', 'left'],
    ['snap program to the top', 'top'],
  ])('"%s": an app or a program is a window too', (words, where) => {
    expect(request(parseArrange(words))).toEqual({
      operation: { kind: 'snap', where },
      subject: { kind: 'this' },
    });
  });

  it('does not take a word that is no name, a name of one letter or only digits, or one that is too long, for a program', () => {
    expect(parseArrange('snap it left')).toBeNull();
    expect(parseArrange('snap x to the left')).toBeNull();
    expect(parseArrange('snap 123 left')).toBeNull();
    expect(parseArrange(`snap ${'a'.repeat(31)} to the left`)).toBeNull();
    expect(request(parseArrange(`snap ${'a'.repeat(30)} to the left`)).subject).toEqual({
      kind: 'apps',
      names: ['a'.repeat(30)],
    });
  });
});

describe('the words that maximize, minimize and restore', () => {
  it.each([
    ['maximize this window', 'maximize'],
    ['maximise this window', 'maximize'],
    ['maximize this', 'maximize'],
    ['maximize the window', 'maximize'],
    ['minimize this window', 'minimize'],
    ['minimise the current window', 'minimize'],
    ['restore this window', 'restore'],
    ['maximize this program', 'maximize'],
    ['minimize this app', 'minimize'],
  ])('"%s"', (words, state) => {
    expect(request(parseArrange(words))).toEqual({
      operation: { kind: 'state', state },
      subject: { kind: 'this' },
    });
  });

  it.each([
    'minimize everything',
    'minimize all windows',
    'minimize all my windows',
    'minimize all',
    'minimise my windows',
  ])('"%s" is every window', (words) => {
    expect(request(parseArrange(words))).toEqual({
      operation: { kind: 'state', state: 'minimize' },
      subject: { kind: 'all' },
    });
  });

  it('names the programs when a program is named', () => {
    expect(request(parseArrange('minimize chrome'))).toEqual({
      operation: { kind: 'state', state: 'minimize' },
      subject: { kind: 'apps', names: ['chrome'] },
    });
    expect(request(parseArrange('maximize notepad and code'))).toEqual({
      operation: { kind: 'state', state: 'maximize' },
      subject: { kind: 'apps', names: ['notepad', 'code'] },
    });
  });
});

describe('the words that move a window to another monitor', () => {
  it.each([
    ['move this window to my other monitor', 'next'],
    ['move this window to the next screen', 'next'],
    ['send this window to the other display', 'next'],
    ['move this to my second monitor', 'second'],
    ['move this window to the previous monitor', 'previous'],
    ['move this window to the left monitor', 'left'],
    ['move this window to the right screen', 'right'],
    ['send this window to my last display', 'last'],
    ['move this window to my monitor', 'next'],
    ['move this program to my other monitor', 'next'],
    ['send this app to the previous screen', 'previous'],
  ])('"%s"', (words, to) => {
    expect(request(parseArrange(words))).toEqual({
      operation: { kind: 'monitor', to },
      subject: { kind: 'this' },
    });
  });
});

describe('the words that tile windows', () => {
  it.each([
    ['tile my windows', 'grid'],
    ['tile my windows side by side', 'side-by-side'],
    ['tile all my windows in a grid', 'grid'],
    ['arrange my windows stacked', 'stacked'],
    ['arrange my open windows on top of each other', 'stacked'],
    ['line up my windows horizontally', 'side-by-side'],
    ['cascade my windows', 'cascade'],
    ['stack my windows', 'stacked'],
    ['arrange all of my windows in a cascade', 'cascade'],
    ['lay out my windows', 'grid'],
    ['organize my windows side by side', 'side-by-side'],
  ])('"%s"', (words, how) => {
    expect(request(parseArrange(words))).toEqual({
      operation: { kind: 'tile', how },
      subject: { kind: 'all' },
    });
  });

  it.each([
    ['put chrome and notepad side by side', ['chrome', 'notepad'], 'side-by-side'],
    ['show chrome, code and notepad in a grid', ['chrome', 'code', 'notepad'], 'grid'],
    ['arrange word and excel stacked', ['word', 'excel'], 'stacked'],
    [
      'put visual studio code and chrome next to each other',
      ['visual studio code', 'chrome'],
      'side-by-side',
    ],
    ['put notepad and file explorer side by side', ['notepad', 'file explorer'], 'side-by-side'],
  ])('"%s" names the programs', (words, names, how) => {
    expect(request(parseArrange(words))).toEqual({
      operation: { kind: 'tile', how },
      subject: { kind: 'apps', names },
    });
  });

  it('does not name more than four programs, and names four', () => {
    expect(parseArrange('put alpha, bravo, charlie, delta and echo side by side')).toBeNull();
    expect(
      request(parseArrange('put alpha, bravo, charlie and delta side by side')).subject,
    ).toEqual({
      kind: 'apps',
      names: ['alpha', 'bravo', 'charlie', 'delta'],
    });
    expect(parseArrange('maximize alpha, bravo, charlie, delta and echo')).toBeNull();
    expect(request(parseArrange('maximize alpha, bravo, charlie and delta')).subject).toEqual({
      kind: 'apps',
      names: ['alpha', 'bravo', 'charlie', 'delta'],
    });
  });

  it('does not tile one program, or a name that is no name, or a digit', () => {
    expect(parseArrange('put chrome side by side')).toBeNull();
    expect(parseArrange('put chrome and 42 side by side')).toBeNull();
    expect(parseArrange('maximize 42')).toBeNull();
    expect(parseArrange('put a and b side by side')).toBeNull();
    expect(parseArrange('maximize x and y')).toBeNull();
  });
});

describe('the words that put the windows back', () => {
  it.each([
    'put my windows back',
    'put the windows back',
    'put my windows back where they were',
    'undo the window arrangement',
    'undo the layout',
    'undo the snap',
    'undo window snapping',
    'restore my layout',
    'put this window back',
    'undo the last window move',
  ])('"%s"', (words) => {
    expect(parseArrange(words)).toEqual({ kind: 'undo' });
  });
});

describe('what is not a request to arrange windows', () => {
  it.each([
    'open chrome',
    'close this window',
    'what is the weather',
    'snap a picture',
    'take a screenshot of this window',
    'move the mouse left',
    'maximize the volume',
    'center the text',
    'undo',
    'undo that',
    'restore',
    'minimize',
    'tile',
    'put the file back',
    'put chrome and notepad together',
    'put chrome side by side',
    'snap this window',
    'move this window',
    'put my notes on the left',
    'tile my files',
    'copy that',
  ])('"%s"', (words) => {
    expect(parseArrange(words)).toBeNull();
  });
});
