import { describe, expect, it, vi } from 'vitest';
import type { OcrResult, OcrWord } from '@main/capture/ocr';
import { createScreenText, MAX_READ_WORDS } from '@main/capture/screenText';
import { pngOf } from '../hive/drive/fakeScreenText';

const word = (text: string, x: number, y: number, width = 50, height = 12): OcrWord => ({
  text,
  confidence: 90,
  bbox: { x, y, width, height },
  lineIndex: 0,
});

const resultOf = (...words: OcrWord[]): OcrResult => ({
  text: words.map((one) => one.text).join(' '),
  confidence: 90,
  lines: [],
  words,
  durationMs: 1,
});

const signal = new AbortController().signal;

describe('the words of a picture of the screen', () => {
  it('are read once for the text and for where each word is', async () => {
    const recognize = vi.fn(() =>
      Promise.resolve(resultOf(word('Send', 10, 20), word('Cancel', 90, 20))),
    );
    const screenText = createScreenText({ recognize });
    const png = pngOf(1280, 720);
    expect(await screenText.read(png, signal)).toBe('Send Cancel');
    expect(await screenText.find?.(png, signal)).toEqual({
      width: 1280,
      height: 720,
      words: [
        { text: 'Send', x: 10, y: 20, width: 50, height: 12, line: 0 },
        { text: 'Cancel', x: 90, y: 20, width: 50, height: 12, line: 0 },
      ],
    });
    expect(recognize).toHaveBeenCalledTimes(1);
  });

  it('are read again for another picture, and for the same one after another was read', async () => {
    const recognize = vi.fn(() => Promise.resolve(resultOf(word('Send', 10, 20))));
    const screenText = createScreenText({ recognize });
    const one = pngOf(1280, 720, 'a');
    const two = pngOf(1280, 720, 'b');
    await screenText.read(one, signal);
    await screenText.find?.(two, signal);
    expect(recognize).toHaveBeenCalledTimes(2);
    await screenText.read(one, signal);
    expect(recognize).toHaveBeenCalledTimes(3);
  });

  it('are handed to the reading with the picture and the signal that were given', async () => {
    const recognize = vi.fn((_image: Uint8Array, _options?: { signal?: AbortSignal }) =>
      Promise.resolve(resultOf()),
    );
    const screenText = createScreenText({ recognize });
    const png = pngOf(640, 480);
    await screenText.read(png, signal);
    const [image, options] = recognize.mock.calls[0] ?? [];
    expect(Buffer.from(image ?? new Uint8Array()).toString('base64')).toBe(png);
    expect(options?.signal).toBe(signal);
  });

  it('are not located when the picture is not one whose size can be told', async () => {
    const recognize = vi.fn(() => Promise.resolve(resultOf(word('Send', 10, 20))));
    const screenText = createScreenText({ recognize });
    const notAnImage = Buffer.from('not an image at all, only words').toString('base64');
    expect(await screenText.read(notAnImage, signal)).toBe('Send');
    expect(await screenText.find?.(notAnImage, signal)).toBeNull();
  });

  it('fail together when the reading fails, and are tried again the next time', async () => {
    const recognize = vi
      .fn<() => Promise<OcrResult>>()
      .mockRejectedValueOnce(new Error('the worker died'))
      .mockResolvedValue(resultOf(word('Send', 10, 20)));
    const screenText = createScreenText({ recognize });
    const png = pngOf(1280, 720);
    const [text, where] = await Promise.allSettled([
      screenText.read(png, signal),
      screenText.find?.(png, signal),
    ]);
    expect(text.status).toBe('rejected');
    expect(where.status).toBe('rejected');
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(await screenText.read(png, signal)).toBe('Send');
    expect(recognize).toHaveBeenCalledTimes(2);
  });

  it('are not known whole when there are more of them than a page can hold, so there is no reading of where they are', async () => {
    // What was cut off could be the very word that makes a step risky, and the words that were kept would be trusted
    // as the whole picture: a reading that is not whole is as good as one that could not be made.
    const many = Array.from({ length: MAX_READ_WORDS + 1 }, (_, index) =>
      word(`w${index}`, index % 1000, 0),
    );
    const screenText = createScreenText({ recognize: () => Promise.resolve(resultOf(...many)) });
    expect(await screenText.find?.(pngOf(1280, 720), signal)).toBeNull();
    // The text that goes to the model is the whole of it, as before.
    expect((await screenText.read(pngOf(1280, 720), signal)).split(' ')).toHaveLength(
      MAX_READ_WORDS + 1,
    );
  });

  it('are kept with their places when there are exactly as many as a page can hold', async () => {
    const exact = Array.from({ length: MAX_READ_WORDS }, (_, index) =>
      word(`w${index}`, index % 1000, 0),
    );
    const screenText = createScreenText({ recognize: () => Promise.resolve(resultOf(...exact)) });
    const found = await screenText.find?.(pngOf(1280, 720), signal);
    expect(found?.words).toHaveLength(MAX_READ_WORDS);
    expect(found?.words[0]?.text).toBe('w0');
  });

  it('are not kept once the task is over: the picture is let go, and the same picture is read afresh', async () => {
    const recognize = vi.fn(() => Promise.resolve(resultOf(word('Send', 10, 20))));
    const screenText = createScreenText({ recognize });
    const png = pngOf(1280, 720);
    await screenText.read(png, signal);
    await screenText.find?.(png, signal);
    expect(recognize).toHaveBeenCalledTimes(1);
    screenText.release?.();
    await screenText.read(png, signal);
    expect(recognize).toHaveBeenCalledTimes(2);
  });

  it('are not put back by a reading that was still under way when the task ended', async () => {
    let finish: (result: OcrResult) => void = () => undefined;
    const recognize = vi
      .fn<() => Promise<OcrResult>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockImplementation(() => Promise.resolve(resultOf(word('Send', 10, 20))));
    const screenText = createScreenText({ recognize });
    const png = pngOf(1280, 720);
    const under = screenText.read(png, signal);
    screenText.release?.();
    finish(resultOf(word('Send', 10, 20)));
    expect(await under).toBe('Send');
    // The picture was not kept for the next task: reading it again is a new reading.
    await screenText.read(png, signal);
    expect(recognize).toHaveBeenCalledTimes(2);
  });
});
