import { describe, expect, it, vi } from 'vitest';
import { createFakeLogger } from './commands/helpers';

/** What the tray was told to show as its hover text, in the order that it was told. */
const shown = vi.hoisted(() => ({ tooltips: [] as string[] }));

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
  Menu: { buildFromTemplate: (): object => ({}) },
  nativeImage: { createFromPath: (): { isEmpty: () => boolean } => ({ isEmpty: () => false }) },
}));

const { TrayController } = await import('@main/tray');

const BASE = 'Beekeeper 1.0.0 (Ctrl+Shift+Space)';
/** The most that Windows shows of the hover text of a tray icon. */
const WINDOWS_SHOWS = 127;

function trayWith(wakePhrase?: () => string) {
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
    },
    startWithWindows: () => false,
    assistantHotkey: () => 'Ctrl+Shift+Space',
    version: '1.0.0',
    logger: createFakeLogger(),
    ...(wakePhrase === undefined ? {} : { wakePhrase }),
  });
  tray.create();
  return tray;
}

function armed(wakePhrase?: () => string) {
  const tray = trayWith(wakePhrase);
  tray.setState('armed');
  return tray;
}

describe('what the tooltip of the tray says that it is listening for', () => {
  it.each([
    ['no phrase is given to the tray', undefined],
    ['none was chosen', () => ''],
    ['what was chosen is only spaces', () => '  \t '],
  ])('is the built-in phrase when %s', (_what, wakePhrase) => {
    expect(armed(wakePhrase).snapshot().tooltip).toBe(`${BASE} - listening for "Hey Beekeeper"`);
  });

  it.each([
    ['okay hive', 'okay hive'],
    ['  Okay   HIVE ', 'okay hive'],
    ["o'neil-smith band", "o'neil-smith band"],
  ])('is the phrase that was chosen (%j), as the recognizer is given it', (chosen, named) => {
    expect(armed(() => chosen).snapshot().tooltip).toBe(`${BASE} - listening for "${named}"`);
  });

  it('follows a change of the phrase when the tray is refreshed, which a change of the settings does: it is not made once', () => {
    let chosen = '';
    const tray = armed(() => chosen);
    expect(shown.tooltips.at(-1)).toBe(`${BASE} - listening for "Hey Beekeeper"`);

    chosen = 'okay hive';
    tray.refresh();
    expect(shown.tooltips.at(-1)).toBe(`${BASE} - listening for "okay hive"`);

    chosen = '';
    tray.refresh();
    expect(shown.tooltips.at(-1)).toBe(`${BASE} - listening for "Hey Beekeeper"`);
  });

  it.each([
    ['a quote in it', 'he said "hello there"'],
    ['a text far longer than a phrase', 'a'.repeat(300)],
    ['more words than a phrase has', 'okay hive please wake up now'],
    ['a word that may not be in one', 'stop it'],
  ])(
    'writes none of the text that was chosen when it has %s, which is not a phrase that is listened for',
    (_what, chosen) => {
      const { tooltip } = armed(() => chosen).snapshot();
      expect(tooltip).toBe(`${BASE} - listening for the wake phrase`);
      expect(tooltip.length).toBeLessThanOrEqual(WINDOWS_SHOWS);
    },
  );

  it('cuts the longest phrase that may be chosen where Windows would cut it, with a sign that it was cut, and keeps a phrase that fits whole', () => {
    const longest = ['abcdefghijklmnopqrs', 'abcdefghijklmnopqrt', 'abcdefghijklmnopqru'];
    const phrase = [...longest, 'abcdefghijklmnopqrv'].join(' ');
    const { tooltip } = armed(() => phrase).snapshot();
    const whole = `${BASE} - listening for "${phrase}"`;
    expect(whole.length).toBeGreaterThan(WINDOWS_SHOWS);
    expect(tooltip).toBe(`${whole.slice(0, WINDOWS_SHOWS - 1)}\u2026`);
    expect(tooltip.length).toBe(WINDOWS_SHOWS);

    const fitting = [longest[0], longest[1]].join(' ');
    const fits = armed(() => fitting).snapshot().tooltip;
    expect(fits).toBe(`${BASE} - listening for "${fitting}"`);
  });

  it('names no phrase when the tray is idle, nor while the person is being listened to', () => {
    const tray = trayWith(() => 'okay hive');
    expect(tray.snapshot().tooltip).toBe(BASE);
    tray.setState('listening');
    try {
      expect(tray.snapshot().tooltip).toBe(`${BASE} - listening`);
    } finally {
      tray.destroy();
    }
  });
});
