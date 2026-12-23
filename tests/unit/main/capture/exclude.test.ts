/**
 * GU-06: what of the pictures that the user takes is blacked out: every window of a program that is never touched, whole, whatever lies over it. Electron's pictures are a fake.
 */
import { describe, expect, it, vi } from 'vitest';
import type { PixelRect } from '@shared/hive/drive';
import type { ProbedWindow } from '@main/hive/drive/windows';

const made = vi.hoisted(() => ({ painted: [] as Buffer[] }));

vi.mock('electron', () => ({
  nativeImage: {
    createFromBitmap: (bitmap: Buffer) => {
      made.painted.push(bitmap);
      return { painted: made.painted.length };
    },
  },
}));

const { captureExcluding, excludedParts } = await import('@main/capture/exclude');
const { CaptureNotChecked } = await import('@main/capture/notChecked');

const SCREEN: PixelRect = { x: 0, y: 0, width: 100, height: 50 };
const at = (x: number, y: number, width: number, height: number): PixelRect => ({
  x,
  y,
  width,
  height,
});

function win(app: string | null, bounds: PixelRect, extra: Partial<ProbedWindow> = {}) {
  return { id: `${app}-${bounds.x}`, pid: 1, app, title: app ?? '', bounds, own: false, ...extra };
}

const isVault = (window: ProbedWindow): boolean => window.app === 'vault.exe';

describe('the parts of the windows that are never touched', () => {
  it('are each such window inside the frame of the picture, and no other window', () => {
    const windows = [
      win('notepad.exe', at(0, 0, 10, 10)),
      win('vault.exe', at(90, 40, 30, 30)),
      win('vault.exe', at(200, 0, 10, 10)),
    ];

    expect(excludedParts(windows, SCREEN, isVault)).toEqual([at(90, 40, 10, 10)]);
  });

  it('are cut at every edge of the frame', () => {
    const windows = [win('vault.exe', at(-5, -5, 20, 15)), win('vault.exe', at(95, 45, 30, 30))];

    expect(excludedParts(windows, SCREEN, isVault)).toEqual([at(0, 0, 15, 10), at(95, 45, 5, 5)]);
  });

  it('are painted whole, also where a window lies over them: it may be see-through, or gone before the picture is taken', () => {
    const vault = win('vault.exe', at(10, 10, 40, 30));
    for (const above of [
      win('browser.exe', at(0, 0, 100, 50)),
      win('notepad.exe', at(20, 20, 10, 10)),
      win('overlay.exe', at(0, 0, 100, 50), { clickThrough: true }),
      win('widget.exe', at(0, 0, 100, 50), { topmost: true }),
      win('beekeeper.exe', at(0, 0, 100, 50), { own: true }),
    ]) {
      expect(excludedParts([above, vault], SCREEN, isVault), above.app ?? '').toEqual([
        at(10, 10, 40, 30),
      ]);
    }
  });

  it('are of Beekeeper itself too, when the user excluded it: its Settings window is on the screen', () => {
    const settings = win('beekeeper.exe', at(0, 0, 30, 20), { own: true });
    expect(excludedParts([settings], SCREEN, (window) => window.app === 'beekeeper.exe')).toEqual([
      at(0, 0, 30, 20),
    ]);
  });
});

function picture(width = 100, height = 50) {
  const bitmap = Buffer.alloc(width * height * 4, 7);
  const image = { toBitmap: () => bitmap };
  return { image: image as unknown as Electron.NativeImage, width, height };
}

const blackAt = (bitmap: Buffer, width: number, x: number, y: number): boolean =>
  bitmap[(y * width + x) * 4] === 0 && bitmap[(y * width + x) * 4 + 3] === 0xff;

describe('a picture that the user takes', () => {
  const rules = (windows: () => Promise<readonly ProbedWindow[] | null>, enabled = true) => ({
    enabled: () => enabled,
    windows: vi.fn(windows),
    excluded: isVault,
  });

  it('is taken as it is, and no window is asked about, while the switch is off', async () => {
    const deps = rules(() => Promise.resolve([win('vault.exe', SCREEN)]), false);
    const shot = picture();

    await expect(
      captureExcluding(
        deps,
        () => SCREEN,
        () => Promise.resolve(shot),
      ),
    ).resolves.toBe(shot);
    expect(deps.windows).not.toHaveBeenCalled();
  });

  it('blacks out a window that was there when it was begun or when it was done, and a program that cannot be named', async () => {
    let calls = 0;
    const deps = rules(() => {
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? [win('vault.exe', at(0, 0, 10, 10)), win('notepad.exe', at(60, 0, 10, 10))]
          : [win(null, at(20, 0, 10, 10))],
      );
    });
    made.painted.length = 0;

    const result = await captureExcluding(
      deps,
      () => SCREEN,
      () => Promise.resolve(picture()),
    );

    expect(result.image).toEqual({ painted: 1 });
    const bitmap = made.painted[0]!;
    expect(blackAt(bitmap, 100, 0, 0)).toBe(true);
    expect(blackAt(bitmap, 100, 9, 9)).toBe(true);
    expect(blackAt(bitmap, 100, 25, 5)).toBe(true);
    expect(blackAt(bitmap, 100, 10, 0)).toBe(false);
    expect(blackAt(bitmap, 100, 65, 5)).toBe(false);
  });

  it('finds the windows in a picture of another size than the display, and rounds the boxes outwards', async () => {
    const deps = rules(() => Promise.resolve([win('vault.exe', at(1001, 500, 4, 3))]));
    made.painted.length = 0;

    await captureExcluding(
      deps,
      () => at(1000, 500, 200, 100),
      () => Promise.resolve(picture(100, 50)),
    );

    const bitmap = made.painted[0]!;
    // From 0.5 to 2.5 across and 0 to 1.5 down: the pixels 0 to 2, rows 0 and 1.
    expect([0, 1, 2, 3].map((x) => blackAt(bitmap, 100, x, 0))).toEqual([true, true, true, false]);
    expect([0, 1, 2].map((y) => blackAt(bitmap, 100, 1, y))).toEqual([true, true, false]);
  });

  it('is left as it is where no window of the list is in it', async () => {
    const deps = rules(() => Promise.resolve([win('notepad.exe', SCREEN)]));
    const shot = picture();

    await expect(
      captureExcluding(
        deps,
        () => SCREEN,
        () => Promise.resolve(shot),
      ),
    ).resolves.toBe(shot);
  });

  // c-cor 083725 F1: the signal of the time limit was aborted and nothing waited for it: a probe that never answered held the picture for ever.
  it('is not taken when the windows are not told within the time, however the probe takes its signal', async () => {
    const take = vi.fn(() => Promise.resolve(picture()));
    await expect(
      captureExcluding(
        rules(() => new Promise(() => undefined)),
        () => SCREEN,
        take,
      ),
    ).rejects.toBeInstanceOf(CaptureNotChecked);
    expect(take).not.toHaveBeenCalled();
  });

  it('is not taken, or not given, where the windows cannot be told', async () => {
    const take = vi.fn(() => Promise.resolve(picture()));
    for (const windows of [
      () => Promise.resolve(null),
      () => Promise.reject(new Error('the probe broke')),
    ]) {
      await expect(captureExcluding(rules(windows), () => SCREEN, take)).rejects.toBeInstanceOf(
        CaptureNotChecked,
      );
    }
    expect(take).not.toHaveBeenCalled();

    let calls = 0;
    const later = rules(() => Promise.resolve((calls += 1) === 1 ? [] : null));
    await expect(captureExcluding(later, () => SCREEN, take)).rejects.toBeInstanceOf(
      CaptureNotChecked,
    );
  });

  it('is not given where the pixels of it cannot be painted', async () => {
    const deps = rules(() => Promise.resolve([win('vault.exe', SCREEN)]));
    const broken = { ...picture(), width: 101 };

    await expect(
      captureExcluding(
        deps,
        () => SCREEN,
        () => Promise.resolve(broken),
      ),
    ).rejects.toBeInstanceOf(CaptureNotChecked);
  });
});
