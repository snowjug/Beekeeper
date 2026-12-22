import { describe, expect, it } from 'vitest';
import type { AppPrefView, BrowserPrefView, PrefView } from '@shared/hive/extras/prefs';
import {
  neighborsOf,
  rowOf,
  rowOfRequest,
  type PreferInput,
} from '@renderer/extras/learned/PrefsList';
import { around } from '@renderer/extras/learned/places';

const CODE = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' } as const;

const appPref = (subject: string, state: AppPrefView['state'] = 'suggested'): AppPrefView => ({
  id: `app:${subject}`,
  kind: 'app',
  subject,
  state,
  app: CODE,
  evidence: { picked: 4, of: 5 },
  candidates: [{ ...CODE, picked: 4 }],
});

const browserPref = (state: BrowserPrefView['state']): BrowserPrefView => ({
  id: 'browser',
  kind: 'browser',
  state,
  browser: 'Edge',
  evidence: { opened: 9, of: 10 },
});

describe('around: the places that are next to a place in a list', () => {
  const NAMES = ['a', 'b', 'c', 'd'];

  it('gives the one after it first, and the one before it next', () => {
    expect(around(NAMES, 'b')).toEqual(['c', 'a']);
    expect(around(NAMES, 'c')).toEqual(['d', 'b']);
  });

  it('gives only the one after the first, and only the one before the last', () => {
    expect(around(NAMES, 'a')).toEqual(['b']);
    expect(around(NAMES, 'd')).toEqual(['c']);
  });

  it('gives none for the only place, or for one that is not in the list: a place that is not known has no neighbours', () => {
    expect(around(['a'], 'a')).toEqual([]);
    expect(around(NAMES, 'z')).toEqual([]);
    expect(around([], 'a')).toEqual([]);
  });
});

describe('the lines of the preferences are called by what they are, and a browser by its state', () => {
  it('calls an app by its id and a browser by the state of its line, so that the two browsers that a list may hold are two lines', () => {
    expect(rowOf(appPref('code'))).toBe('app:code');
    expect(rowOf(browserPref('suggested'))).toBe('browser:suggested');
    expect(rowOf(browserPref('off'))).toBe('browser:off');
  });

  it('knows the line that a request is about once it is made: a browser that was said no to, or forgotten, is a line of "no"; one that is kept is the line of a suggestion', () => {
    const asked = (request: PreferInput): string => rowOfRequest(request, true);
    expect(asked({ op: 'use', subject: 'code', key: CODE.key, kind: 'shortcut' })).toBe('app:code');
    expect(asked({ op: 'decline', subject: 'code', key: CODE.key, kind: 'shortcut' })).toBe(
      'app:code',
    );
    expect(asked({ op: 'forget', id: 'app:code' })).toBe('app:code');
    expect(asked({ op: 'forget', id: 'browser' })).toBe('browser:off');
    expect(asked({ op: 'declineBrowser', value: 'Edge' })).toBe('browser:off');
    expect(asked({ op: 'rememberBrowser', value: 'Edge' })).toBe('browser:suggested');
    // A "no" that could not be kept leaves the suggestion where it was.
    expect(rowOfRequest({ op: 'declineBrowser', value: 'Edge' }, false)).toBe('browser:suggested');
  });

  it('finds the neighbours of a line by the name of the line, so that the line of a browser is not the line of the other one', () => {
    const prefs: PrefView[] = [
      browserPref('suggested'),
      appPref('code'),
      browserPref('off'),
      appPref('mail', 'on'),
    ];
    expect(neighborsOf(prefs, 'browser:suggested')).toEqual(['app:code']);
    expect(neighborsOf(prefs, 'app:code')).toEqual(['browser:off', 'browser:suggested']);
    expect(neighborsOf(prefs, 'browser:off')).toEqual(['app:mail', 'app:code']);
    // The name of a browser as the stored preference calls it is no line of the list.
    expect(neighborsOf(prefs, 'browser')).toEqual([]);
  });
});
