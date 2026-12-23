import { describe, expect, it } from 'vitest';
import {
  isBrowserRequest,
  preferredBrowser,
  typedMemoryOf,
} from '../../../../src/main/memory/typed';
import type { MemoryItem, MemoryView } from '@shared/memory/types';

describe('typedMemoryOf: what is an explicit statement of the browser', () => {
  it.each([
    ['my browser is Edge', 'Edge'],
    ['My default browser is Microsoft Edge', 'Edge'],
    ['my favourite web browser is Google Chrome', 'Chrome'],
    ['my main browser is the Brave', 'Brave'],
    ['I prefer Firefox', 'Firefox'],
    ['I prefer Chrome as my browser', 'Chrome'],
    ['prefer Opera for my default browser', 'Opera'],
    // Opera and Opera GX are two apps, with two shortcuts and two profiles: each is its own browser (c-win 232603 F1).
    ['my browser is Opera GX', 'Opera GX'],
    ['I prefer Opera GX', 'Opera GX'],
    ['Opera GX is my default browser', 'Opera GX'],
    ['use opera  gx as my browser', 'Opera GX'],
    ['my browser is Opera', 'Opera'],
    ['use Edge as my browser', 'Edge'],
    ['use Mozilla Firefox as my default browser', 'Firefox'],
    ['I use Vivaldi as my main browser', 'Vivaldi'],
    ['I always use Edge as my browser', 'Edge'],
    ['Edge is my browser', 'Edge'],
    ['Chrome is my default web browser', 'Chrome'],
    ['MY BROWSER IS EDGE', 'Edge'],
    ['my  browser   is   edge', 'Edge'],
  ])('takes %j as the browser %j', (said, browser) => {
    expect(typedMemoryOf(said)).toEqual({ key: 'default_browser', value: browser });
  });

  it('reads the words as a person reads them: look-alike letters and what is not seen do not hide the name', () => {
    expect(typedMemoryOf('my browser is \uff25dge')).toEqual({
      key: 'default_browser',
      value: 'Edge',
    });
    expect(typedMemoryOf('my brow\u200bser is Edge')).toEqual({
      key: 'default_browser',
      value: 'Edge',
    });
  });

  // c-cor 014445 F5, the code review of the phase 5 delta: what is said to remember has its full stop, its exclamation mark and its dots cut off before it is read
  // (`parseRemember`), and the words of an edit from the page of the settings come as the user wrote them: a statement is one with the end that a sentence has.
  it.each([
    ['my browser is Chrome.', 'Chrome'],
    ['My browser is Chrome.', 'Chrome'],
    ['I prefer Edge!', 'Edge'],
    ['I prefer Edge...', 'Edge'],
    ['I prefer Edge\u2026', 'Edge'],
    ['use Firefox as my browser. ', 'Firefox'],
    ['Edge is my browser .', 'Edge'],
    ['my browser is Opera GX!!', 'Opera GX'],
  ])('takes %j, with the end of a sentence, as the browser %j', (said, browser) => {
    expect(typedMemoryOf(said)).toEqual({ key: 'default_browser', value: browser });
  });

  it.each([
    'my browser is Chrome?',
    'my browser is Chrome. I like it',
    'my browser is Chrome.. but not at work',
    'my browser is. Chrome',
    '.',
    '...',
    '.my browser is Chrome',
  ])('gives no browser for %j: the end of a sentence is no statement that is not one', (said) => {
    expect(typedMemoryOf(said)).toBeNull();
  });

  it.each([
    'I do not like Chrome',
    "I don't prefer Edge",
    'my browser is not Edge',
    'I never use Firefox as my browser',
    "Chrome isn't my browser",
    'I no longer use Edge as my browser',
    'I prefer Edge over Chrome',
    'I prefer Edge to Chrome',
    'my browser is Edge or Chrome',
    'my browser is Edge and Chrome',
    'I use Edge at work and Chrome at home',
    'if I am at work my browser is Edge',
    'my browser is Edge when I am at work',
    'sometimes I prefer Firefox',
    'I prefer Edge for banking',
    'my browser is Edge but I like Chrome more',
    'I think about Edge',
    'Edge',
    'I prefer Netscape',
    'my browser is Safari',
    'my editor is Edge',
    'I prefer Edgewater hotel',
    'my browser is Edgeless',
  ])('gives no browser for %j: it is not an explicit statement of one', (said) => {
    expect(typedMemoryOf(said)).toBeNull();
  });

  it('gives the same browser for every way of writing its name', () => {
    for (const name of ['edge', 'Edge', 'Microsoft Edge', 'MS Edge']) {
      expect(typedMemoryOf(`my browser is ${name}`)?.value).toBe('Edge');
    }
    for (const name of ['chrome', 'Google Chrome']) {
      expect(typedMemoryOf(`my browser is ${name}`)?.value).toBe('Chrome');
    }
  });
});

function item(key: string | undefined, value: string | undefined, id = 'memory-aaaa'): MemoryItem {
  return {
    id,
    version: 1,
    kind: 'preference',
    text: 'x',
    createdAt: 1,
    updatedAt: 1,
    ...(key === undefined || value === undefined ? {} : { key, value }),
  };
}

const view = (items: MemoryItem[], extra: Partial<MemoryView> = {}): MemoryView => ({
  state: 'ready',
  enabled: true,
  private: false,
  snapshot: '0'.repeat(32),
  items,
  ...extra,
});

describe('preferredBrowser: what the memory says of the browser of the user', () => {
  it('knows the browser that was said', () => {
    expect(preferredBrowser(view([item('default_browser', 'Edge')]))).toEqual({
      state: 'known',
      browser: 'Edge',
    });
  });

  it('does not know one that was never said, whatever else is kept', () => {
    expect(preferredBrowser(view([]))).toEqual({ state: 'unknown' });
    expect(
      preferredBrowser(
        view([item(undefined, undefined), item('other_key', 'Edge', 'memory-bbbb')]),
      ),
    ).toEqual({
      state: 'unknown',
    });
  });

  it('knows the browser when the same one was kept twice, however it is written', () => {
    expect(
      preferredBrowser(
        view([item('default_browser', 'Edge'), item('default_browser', 'edge', 'memory-bbbb')]),
      ),
    ).toEqual({ state: 'known', browser: 'Edge' });
  });

  it('says that there are two, names them in order, and takes none of them, when two different ones were kept', () => {
    expect(
      preferredBrowser(
        view([item('default_browser', 'Edge'), item('default_browser', 'Chrome', 'memory-bbbb')]),
      ),
    ).toEqual({ state: 'conflict', browsers: ['Chrome', 'Edge'] });
  });

  it('names every browser that was kept, once, when there are three, whatever order they were kept in', () => {
    expect(
      preferredBrowser(
        view([
          item('default_browser', 'Firefox'),
          item('default_browser', 'edge', 'memory-bbbb'),
          item('default_browser', 'Brave', 'memory-cccc'),
          item('default_browser', 'Microsoft Edge', 'memory-dddd'),
        ]),
      ),
    ).toEqual({ state: 'conflict', browsers: ['Brave', 'Edge', 'Firefox'] });
  });

  it('names Opera and Opera GX as two when both were kept: they are two apps, and neither is taken for the other', () => {
    expect(preferredBrowser(view([item('default_browser', 'Opera GX')]))).toEqual({
      state: 'known',
      browser: 'Opera GX',
    });
    expect(
      preferredBrowser(
        view([
          item('default_browser', 'opera gx'),
          item('default_browser', 'Opera', 'memory-bbbb'),
        ]),
      ),
    ).toEqual({ state: 'conflict', browsers: ['Opera', 'Opera GX'] });
  });

  it('does not read a memory that is off, and says that it is off', () => {
    expect(preferredBrowser(view([item('default_browser', 'Edge')], { enabled: false }))).toEqual({
      state: 'off',
    });
  });

  it('reads a memory in a private session, which only forbids changes', () => {
    expect(preferredBrowser(view([item('default_browser', 'Edge')], { private: true }))).toEqual({
      state: 'known',
      browser: 'Edge',
    });
  });

  it.each(['locked', 'damaged', 'unavailable'] as const)(
    'says that it cannot read a memory that is %s',
    (state) => {
      expect(preferredBrowser(view([], { state }))).toEqual({ state: 'unavailable' });
    },
  );

  it('does not know a browser in a memory that was never written', () => {
    expect(preferredBrowser(view([], { state: 'absent' }))).toEqual({ state: 'unknown' });
  });

  it('does not take a value that is not a browser that it knows for one', () => {
    expect(preferredBrowser(view([item('default_browser', 'Netscape')]))).toEqual({
      state: 'unknown',
    });
  });

  it('does not take a thing that has the key and no value for a browser: the file does not allow one, and a damaged one is not trusted', () => {
    const keyOnly = { ...item('default_browser', 'Edge') } as Partial<MemoryItem>;
    delete keyOnly.value;
    expect(preferredBrowser(view([keyOnly as MemoryItem]))).toEqual({ state: 'unknown' });
  });
});

describe('isBrowserRequest: what asks for the browser of the user and not for an app', () => {
  it.each([
    'browser',
    'my browser',
    'the browser',
    'default browser',
    'my default browser',
    'the default browser',
    'web browser',
    'my web browser',
    'internet browser',
    'main browser',
    'my favourite browser',
    'my favorite browser',
    'preferred browser',
    'my usual browser',
    'default web browser',
    'BROWSER',
    '  My   Browser ',
    'my browser.',
  ])('takes "%s" for a request for the browser of the user', (query) => {
    expect(isBrowserRequest(query)).toBe(true);
  });

  it.each([
    '',
    'the',
    'browsers',
    'a browser',
    'edge browser',
    'my edge browser',
    'browser history',
    'my browser history',
    'your browser',
    'my own browser',
    'old browser',
    'default default browser',
    'chrome',
    'edge',
    'default',
  ])('does not take "%s" for one: it names an app, or something else', (query) => {
    expect(isBrowserRequest(query)).toBe(false);
  });

  it('is not made to say yes by characters that are not seen', () => {
    expect(isBrowserRequest('my\u200b browser')).toBe(true);
    expect(isBrowserRequest('my \uff42rowser')).toBe(true);
  });
});
