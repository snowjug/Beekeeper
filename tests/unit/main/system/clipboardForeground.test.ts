import { describe, expect, it } from 'vitest';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { createClipboardForeground } from '@main/system/clipboardForeground';

const window = (extra: Partial<ProbedWindow> = {}): ProbedWindow => ({
  id: '1234',
  pid: 100,
  app: 'notepad.exe',
  title: 'notes.txt - Notepad',
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  own: false,
  ...extra,
});

describe('the window in front, as the clipboard history names a program', () => {
  it('names the process, the program and the caption of the window, and nothing else of it', async () => {
    const foreground = createClipboardForeground({ foreground: () => Promise.resolve(window()) });
    expect(await foreground()).toEqual({
      pid: 100,
      app: 'notepad.exe',
      title: 'notes.txt - Notepad',
    });
  });

  it('says that a caption was cut, because a rule for a caption must not be held to a part of it', async () => {
    const foreground = createClipboardForeground({
      foreground: () => Promise.resolve(window({ titleCut: true })),
    });
    expect(await foreground()).toEqual({
      pid: 100,
      app: 'notepad.exe',
      title: 'notes.txt - Notepad',
      titleCut: true,
    });
  });

  it('leaves out an empty caption, which may be one that cannot be read, so that a rule for a caption holds', async () => {
    const foreground = createClipboardForeground({
      foreground: () => Promise.resolve(window({ title: '' })),
    });
    expect(await foreground()).toEqual({ pid: 100, app: 'notepad.exe' });
  });

  it('keeps a program that cannot be told as one that is not known', async () => {
    const foreground = createClipboardForeground({
      foreground: () => Promise.resolve(window({ app: null })),
    });
    expect(await foreground()).toMatchObject({ pid: 100, app: null });
  });

  it('tells nothing when there is no window in front, or when the probe fails', async () => {
    expect(await createClipboardForeground({ foreground: () => Promise.resolve(null) })()).toBe(
      null,
    );
    expect(
      await createClipboardForeground({ foreground: () => Promise.reject(new Error('no')) })(),
    ).toBe(null);
    expect(
      await createClipboardForeground({
        foreground: () => {
          throw new Error('thrown at once');
        },
      })(),
    ).toBe(null);
  });

  it('asks the probe with a signal that is not aborted, a new one for each question', async () => {
    const signals: AbortSignal[] = [];
    const foreground = createClipboardForeground({
      foreground: (signal) => {
        signals.push(signal);
        return Promise.resolve(null);
      },
    });
    await foreground();
    await foreground();
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    expect(signals[0]).not.toBe(signals[1]);
  });
});
