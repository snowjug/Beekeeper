/**
 * GU-07: painting over a picture of the screen before it goes to a model, and where `app.ts` puts it in. Electron's pictures are a fake.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const made = vi.hoisted(() => ({ bitmaps: [] as Buffer[] }));

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: (data: Buffer) => ({
      isEmpty: () => data.toString() === 'broken',
      getSize: () => ({ width: 4, height: 2 }),
      toBitmap: () => Buffer.alloc(4 * 2 * 4, 9),
    }),
    createFromBitmap: (bitmap: Buffer) => {
      made.bitmaps.push(bitmap);
      return { toPNG: () => Buffer.from('painted') };
    },
  },
}));

const { createPictureCover, paintBoxes } = await import('@main/capture/coverPicture');

const base64 = (text: string): string => Buffer.from(text).toString('base64');
const pixel = (bitmap: Buffer, x: number, y: number): number[] => [
  ...bitmap.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4),
];

describe('painting over a picture', () => {
  it('makes the pixels of the boxes opaque black, kept inside the picture, and changes no other and not what it was given', () => {
    const given = Buffer.alloc(4 * 2 * 4, 9);

    const painted = paintBoxes(given, 4, 2, [
      { x: 1, y: 0, width: 2, height: 1 },
      { x: 3, y: 1, width: 5, height: 5 },
    ]);

    expect(pixel(painted, 1, 0)).toEqual([0, 0, 0, 255]);
    expect(pixel(painted, 2, 0)).toEqual([0, 0, 0, 255]);
    expect(pixel(painted, 3, 1)).toEqual([0, 0, 0, 255]);
    expect(pixel(painted, 0, 0)).toEqual([9, 9, 9, 9]);
    expect(pixel(painted, 3, 0)).toEqual([9, 9, 9, 9]);
    expect(given.every((byte) => byte === 9)).toBe(true);
  });

  it('gives the painted picture as a PNG, and nothing for a picture that is broken or of another size', async () => {
    const cover = createPictureCover();
    const boxes = [{ x: 0, y: 0, width: 1, height: 1 }];

    expect(await cover(base64('png'), { width: 4, height: 2 }, boxes)).toBe(base64('painted'));
    expect(pixel(made.bitmaps.at(-1) ?? Buffer.alloc(32), 0, 0)).toEqual([0, 0, 0, 255]);
    expect(await cover(base64('png'), { width: 8, height: 2 }, boxes)).toBeNull();
    expect(await cover(base64('broken'), { width: 4, height: 2 }, boxes)).toBeNull();
    expect(made.bitmaps).toHaveLength(1);
  });
});

describe('app.ts', () => {
  const app = readFileSync(
    join(resolve(__dirname, '..', '..', '..', '..'), 'src/main/app.ts'),
    'utf8',
  ).replace(/\s+/g, ' ');

  it('gives the screen tools the painter, and the Guardian Bee the hiding of passwords while the user asks for it', () => {
    expect(app).toContain('screenText: createScreenText(ocr), cover: createPictureCover(),');
    expect(app).toContain(
      'reviewer: createStepReviewer({ model: chat, hide: (text) => (settings.get().guardian.hideSecrets ? hideSensitive(text).text : text), }),',
    );
  });

  // GU-06: every picture that the user takes goes through the same check of the windows.
  it('takes the screenshots, Capture Studio pictures and Circle pictures through the black-out of the programs that are never touched', () => {
    expect(app).toContain('enabled: () => settings.get().guardian.coverInCaptures,');
    expect(app).toContain('isOffLimits( settings.get().guardian, {');
    // The display under the pointer, or the one asked for; either way through takePicture, which blacks out.
    expect(app).toContain(
      'screen.getAllDisplays().find((each) => each.id === displayId) ?? displayUnderCursor(); const capture = await takePicture(display);',
    );
    expect(app).toContain(
      'logger, capture: (display) => takePicture(display).finally(() => edgeGlow.resume()),',
    );
    expect(
      app.match(/captureDisplay\(display, screen\.getAllDisplays\(\), logger\)/g),
    ).toHaveLength(3);
  });

  // GU-01: the switch of the microphone reaches the permissions, and what holds the microphone lets go of it or is destroyed.
  it('denies the microphone to every page while it is switched off, and takes it from whatever holds it', () => {
    expect(app).toContain('microphoneAllowed: () => settings.get().voice.microphoneAllowed,');
    expect(app).toContain('mayRecord: (contents) => recordsSound(windows.roleOf(contents)),');
    expect(app).toContain('microphoneGranted: (contentsId) => microphoneGrants.add(contentsId),');
    expect(app).toContain(
      "if (previous.voice.microphoneAllowed && !next.voice.microphoneAllowed) { features?.dictation.cancel('mic-off'); revokeMicrophone({ windows, grants: microphoneGrants, assistant, openers, glow: edgeGlow, tray: trayState, settings, notSaved: NOT_SAVED, }); }",
    );
    // No stop of the bar is sent for it: that would end an answer being read, which the bar's own settings listener leaves.
    expect(app).not.toMatch(/microphoneAllowed\) \{[^}]*assistant:stopListening/);
  });
});
