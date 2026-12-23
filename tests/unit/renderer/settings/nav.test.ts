import { describe, expect, it } from 'vitest';
import { SETTINGS_PAGES } from '@shared/ipc/schemas';
import {
  DEFAULT_SECTION,
  isSettingsPage,
  nextTabIndex,
  parseSection,
  SECTIONS,
  sectionMeta,
} from '@renderer/settings/lib/nav';
import { friendlyError } from '@renderer/settings/lib/errors';

describe('sections', () => {
  it('cover exactly the pages the main process knows about, in order', () => {
    expect(SECTIONS.map((section) => section.id)).toEqual([...SETTINGS_PAGES]);
    expect(sectionMeta('ai').title).toBe('AI (optional)');
  });

  it('has the Memory page between AI and Privacy, with the heading, the sentence and the icon that it is given', () => {
    const ids = SECTIONS.map((section) => section.id);
    expect(ids.indexOf('memory')).toBe(ids.indexOf('ai') + 1);
    expect(ids.indexOf('workflows')).toBe(ids.indexOf('memory') + 1);
    expect(ids.indexOf('hive')).toBe(ids.indexOf('workflows') + 1);
    expect(ids.indexOf('privacy')).toBe(ids.indexOf('hive') + 1);
    expect(sectionMeta('memory')).toEqual({
      id: 'memory',
      label: 'Memory',
      title: 'Memory',
      description:
        'What Beekeeper remembers when you ask it to. It stays on this PC and is sealed so that only you, on this PC, can read it.',
      icon: 'note',
    });
    expect(isSettingsPage('memory')).toBe(true);
    expect(parseSection('?section=memory')).toBe('memory');
  });

  it('has the Workflows page after Memory, with the heading, the sentence and the icon that it is given', () => {
    expect(sectionMeta('workflows')).toEqual({
      id: 'workflows',
      label: 'Workflows',
      title: 'Workflows',
      description:
        'Steps that you kept from a task. A workflow runs only when you press Run and confirm every step in a window of Windows.',
      icon: 'bolt',
    });
    expect(isSettingsPage('workflows')).toBe(true);
    expect(parseSection('?section=workflows')).toBe('workflows');
  });

  it('has the Hive page after Workflows, with the heading, the sentence and the icon that it is given', () => {
    expect(sectionMeta('hive')).toEqual({
      id: 'hive',
      label: 'Hive',
      title: 'Hive',
      description: 'What your bees are doing right now, and how the tasks of this session went.',
      icon: 'history',
    });
    expect(isSettingsPage('hive')).toBe(true);
    expect(parseSection('?section=hive')).toBe('hive');
  });

  it.each([
    ['?section=voice', 'voice'],
    ['?section=about&x=1', 'about'],
    ['?section=nope', DEFAULT_SECTION],
    ['', DEFAULT_SECTION],
    ['?section=', DEFAULT_SECTION],
  ])('parseSection(%j) = %s', (search, expected) => {
    expect(parseSection(search)).toBe(expected);
  });

  it('isSettingsPage only accepts known ids', () => {
    expect(isSettingsPage('hotkeys')).toBe(true);
    expect(isSettingsPage('Hotkeys')).toBe(false);
    expect(isSettingsPage(3)).toBe(false);
  });
});

describe('nextTabIndex (roving focus)', () => {
  it.each([
    [0, 'ArrowDown', 1],
    [7, 'ArrowDown', 0],
    [0, 'ArrowUp', 7],
    [3, 'ArrowRight', 4],
    [3, 'ArrowLeft', 2],
    [5, 'Home', 0],
    [2, 'End', 7],
    [2, 'Enter', null],
    [2, 'a', null],
  ])('index %i + %s -> %s', (index, key, expected) => {
    expect(nextTabIndex(index, key, 8)).toBe(expected);
  });

  it('does nothing for an empty list', () => {
    expect(nextTabIndex(0, 'ArrowDown', 0)).toBeNull();
  });
});

describe('friendlyError', () => {
  it.each([
    [
      "Error invoking remote method 'ai:setKey': Error: Secure storage is not available.",
      'Secure storage is not available.',
    ],
    ['Error: Plain failure', 'Plain failure'],
    ["Error invoking remote method 'x': Forbidden", 'fallback'],
    ['', 'fallback'],
    ['z'.repeat(300), 'fallback'],
  ])('%j', (message, expected) => {
    expect(friendlyError(new Error(message), 'fallback')).toBe(expected);
  });

  it('copes with non-errors', () => {
    expect(friendlyError('text only', 'fallback')).toBe('text only');
    expect(friendlyError(undefined, 'fallback')).toBe('fallback');
  });
});
