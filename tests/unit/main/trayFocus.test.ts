/**
 * What the tray shows of focus mode (TO-16): while it is on, a line that says when it ends and an item to end it, and the hover text says so too. Where there is no focus mode, or it is not on, the menu and the hover
 * text are what they always were. The tray is made again at every change of focus (`refresh`), and the time is an hour of the day, so it needs no tick to stay right.
 */
import { describe, expect, it, vi } from 'vitest';
import type { FocusView } from '@shared/hive/tools/focus/ipc';
import { createFakeLogger } from './commands/helpers';

interface MenuItem {
  label?: string;
  type?: string;
  enabled?: boolean;
  click?: () => void;
}

const shown = vi.hoisted(() => ({ menus: [] as unknown[][], tooltips: [] as string[] }));

vi.mock('electron', () => ({
  Tray: class {
    on = vi.fn();
    setImage = vi.fn();
    setToolTip = (text: string): void => {
      shown.tooltips.push(text);
    };
    setContextMenu = vi.fn();
    isDestroyed = (): boolean => false;
    destroy = vi.fn();
  },
  Menu: {
    buildFromTemplate: (template: unknown[]): object => {
      shown.menus.push(template);
      return {};
    },
  },
  nativeImage: { createFromPath: (): { isEmpty: () => boolean } => ({ isEmpty: () => false }) },
}));

const { TrayController } = await import('@main/tray');

/** A quarter to four in the afternoon, by the clock of this PC. */
const NOW = new Date(2026, 10, 10, 15, 45, 0).getTime();
const MINUTE = 60_000;

function trayWith(options: { focus?: () => FocusView; endFocus?: () => void } = {}) {
  shown.menus.length = 0;
  shown.tooltips.length = 0;
  const tray = new TrayController({
    assetsDir: 'assets',
    actions: {
      toggleAssistant: vi.fn(),
      openCircle: vi.fn(),
      captureScreen: vi.fn(),
      startDictation: vi.fn(),
      openNotes: vi.fn(),
      openTimers: vi.fn(),
      openSettings: vi.fn(),
      setStartWithWindows: vi.fn(),
      checkForUpdates: vi.fn(),
      quit: vi.fn(),
      ...(options.endFocus === undefined ? {} : { endFocus: options.endFocus }),
    },
    startWithWindows: () => false,
    assistantHotkey: () => 'Ctrl+Shift+Space',
    version: '1.0.0',
    logger: createFakeLogger(),
    now: () => NOW,
    ...(options.focus === undefined ? {} : { focus: options.focus }),
  });
  tray.create();
  const labels = (): string[] =>
    (shown.menus.at(-1) as MenuItem[]).flatMap((item) =>
      item.label === undefined ? [] : [item.label],
    );
  const item = (label: string): MenuItem => {
    const found = (shown.menus.at(-1) as MenuItem[]).find((one) => one.label === label);
    if (found === undefined) throw new Error(`The menu has no "${label}".`);
    return found;
  };
  return { tray, labels, item };
}

const BASE = 'Beekeeper 1.0.0 (Ctrl+Shift+Space)';
const NORMAL_MENU = [
  'Open Beekeeper',
  'Circle to Search',
  'Capture screen',
  'Dictate (type with your voice)',
  'Notes',
  'Timers',
  'Settings',
  'Start with Windows',
  'Check for updates',
  'Quit',
];

describe('the tray when there is no focus', () => {
  it('is what it always was where there is no focus mode, and where focus is not on', () => {
    const none = trayWith();
    expect(none.labels()).toEqual(NORMAL_MENU);
    expect(shown.tooltips.at(-1)).toBe(BASE);
    const off = trayWith({ focus: () => ({ active: false }) });
    expect(off.labels()).toEqual(NORMAL_MENU);
    expect(shown.tooltips.at(-1)).toBe(BASE);
  });
});

describe('the tray while focus is on', () => {
  const on: FocusView = { active: true, endsAt: NOW + 35 * MINUTE, keeping: 'none' };

  it('says when it ends, in a line that is not an item to press, and has an item to end it', () => {
    const endFocus = vi.fn();
    const { labels, item } = trayWith({ focus: () => on, endFocus });
    expect(labels().slice(0, 6)).toEqual([
      'Open Beekeeper',
      'Circle to Search',
      'Capture screen',
      'Dictate (type with your voice)',
      'Focus until 4:20 PM',
      'End focus',
    ]);
    expect(item('Focus until 4:20 PM').enabled).toBe(false);
    item('End focus').click?.();
    expect(endFocus).toHaveBeenCalledTimes(1);
  });

  it('sets the focus lines apart from the rest of the menu with a separator on each side', () => {
    trayWith({ focus: () => on, endFocus: vi.fn() });
    const menu = shown.menus.at(-1) as MenuItem[];
    const at = menu.findIndex((one) => one.label === 'Focus until 4:20 PM');
    expect(menu[at - 1]).toMatchObject({ type: 'separator' });
    expect(menu[at + 2]).toMatchObject({ type: 'separator' });
  });

  it('says in the hover text when it ends, after what the hover text said already', () => {
    const { tray } = trayWith({ focus: () => on });
    expect(shown.tooltips.at(-1)).toBe(`${BASE} - focus until 4:20 PM`);
    tray.setState('listening');
    expect(shown.tooltips.at(-1)).toBe(`${BASE} - listening - focus until 4:20 PM`);
  });

  it('names the day when it ends after midnight, as the cards do', () => {
    const late = { active: true, endsAt: NOW + 9 * 60 * MINUTE, keeping: 'none' } as const;
    const { labels } = trayWith({ focus: () => late });
    expect(labels()).toContain('Focus until tomorrow at 12:45 AM');
  });

  it('is made again from what focus is at that time, when asked to refresh, and goes when focus ends', () => {
    let view: FocusView = on;
    const { tray, labels } = trayWith({ focus: () => view, endFocus: vi.fn() });
    expect(labels()).toContain('End focus');
    view = { active: true, endsAt: NOW + 50 * MINUTE, keeping: 'keeping' };
    tray.refresh();
    expect(labels()).toContain('Focus until 4:35 PM');
    view = { active: false };
    tray.refresh();
    expect(labels()).toEqual(NORMAL_MENU);
    expect(shown.tooltips.at(-1)).toBe(BASE);
  });

  it('has no item to end it where nothing can end it: a button that does nothing is not offered, and the line is', () => {
    const { labels } = trayWith({ focus: () => on });
    expect(labels()).toContain('Focus until 4:20 PM');
    expect(labels()).not.toContain('End focus');
  });
});
