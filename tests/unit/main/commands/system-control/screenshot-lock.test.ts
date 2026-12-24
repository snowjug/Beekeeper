import { describe, expect, it, vi } from 'vitest';
import { screenshotCommand } from '@main/commands/system-control/screenshot';
import { lockCommand } from '@main/commands/system-control/lock';
import { createScreenshotApi } from '@main/system/screenshots';
import type { SystemFs } from '@main/system/systemFs';
import { ScreenshotLeftBehind, SystemError } from '@main/system/types';
import { createHarness, match, runCommand, scoreOf } from '../apps-web/support';
import { createFakeLogger, loggedText } from '../helpers';

describe('screenshot matching', () => {
  it.each(screenshotCommand.examples)('matches its own example "%s"', (example) => {
    expect(match(screenshotCommand, example)).not.toBeNull();
  });

  it.each([
    'take a screenshot',
    'take screenshot',
    'screenshot',
    'screenshots',
    'take a screen shot',
    'screen shot',
    'grab a screenshot',
    'make a screenshot',
    'take me a screenshot',
    'get a screenshot',
    'do a screen capture',
    'take a screen capture',
    'screen capture',
    'screen grab',
    'capture the screen',
    'capture my screen',
    'capture the whole screen',
    'capture the entire display',
    'snap my screen',
    'snap the screen',
    'grab the desktop',
    'take a screenshot of my screen',
    'take a screenshot of the whole desktop',
    'take a picture of the screen',
    'take a photo of my display',
    'take a snapshot of the monitor',
    'screenshot the screen',
    'screenshot this',
    'take a screenshot of this window',
    'capture this window',
    'screenshot this page',
    'Hey Beekeeper, take a screenshot please',
  ])('recognises "%s"', (text) => {
    expect(scoreOf(screenshotCommand, text)).toBe(0.95);
  });

  it.each(['take a screnshot', 'print screen', 'grab a screnshot', 'capture the scren'])(
    'tolerates the garbled "%s" with less confidence',
    (text) => {
      expect(scoreOf(screenshotCommand, text)).toBeGreaterThanOrEqual(0.85);
      expect(scoreOf(screenshotCommand, text)).toBeLessThan(0.95);
    },
  );

  it.each([
    'take a picture',
    'take a note',
    'take a screenshot settings',
    'what is a screenshot',
    'search my screen',
    'circle to search',
    'record my screen',
    'screen',
    'lock screen',
    'open the screen',
    'how do i take a screenshot on a mac',
  ])('does not claim "%s"', (text) => {
    expect(match(screenshotCommand, text)).toBeNull();
  });
});

describe('screenshot run', () => {
  it('shows the saved file with open and reveal buttons', async () => {
    const path = 'C:\\Users\\me\\Pictures\\Beekeeper\\Screenshot 2026-11-10 16-20-53.png';
    const harness = createHarness({
      system: { takeScreenshot: () => Promise.resolve({ path, width: 1920, height: 1080 }) },
    });
    const result = await runCommand(screenshotCommand, {}, harness);

    expect(result.cards).toEqual([
      {
        kind: 'screenshot',
        id: 'card-1',
        createdAt: harness.ctx.now.getTime(),
        path,
        width: 1920,
        height: 1080,
        copyText: path,
        actions: [
          { type: 'path', label: 'Open', path, mode: 'open' },
          { type: 'path', label: 'Show in folder', path, mode: 'reveal' },
        ],
      },
    ]);
    expect(result.speech).toBe('Screenshot saved.');
  });

  it('takes nothing for a window or a page alone, and offers the whole screen', async () => {
    const takeScreenshot = vi.fn();
    const harness = createHarness({ system: { takeScreenshot } });
    const slots = match(screenshotCommand, 'capture this window')?.slots ?? {};
    const result = await runCommand(screenshotCommand, slots, harness);
    expect(takeScreenshot).not.toHaveBeenCalled();
    expect(result.cards[0]).toMatchObject({ actions: [{ text: 'take a screenshot' }] });
    expect(match(screenshotCommand, 'screenshot this')?.slots).toEqual({});
  });

  it('opens the saved screenshot in Capture Studio', async () => {
    const path = 'C:\\Users\\me\\Pictures\\Beekeeper\\Screenshot 2026-11-10 16-20-53.png';
    const harness = createHarness({
      system: { takeScreenshot: () => Promise.resolve({ path, width: 1920, height: 1080 }) },
    });
    await runCommand(screenshotCommand, {}, harness);

    expect(harness.ui.openCaptureStudio).toHaveBeenCalledTimes(1);
    expect(harness.ui.openCaptureStudio).toHaveBeenCalledWith({ path, width: 1920, height: 1080 });
  });

  it('does not open Capture Studio when the screenshot failed', async () => {
    const harness = createHarness({
      system: {
        takeScreenshot: () =>
          Promise.reject(new SystemError('failed', 'Could not capture the screen.')),
      },
    });
    await runCommand(screenshotCommand, {}, harness);
    expect(harness.ui.openCaptureStudio).not.toHaveBeenCalled();
  });

  it('still shows the saved file when the preview cannot be opened: a picture that is on the disk is never turned into a failure', async () => {
    const path = 'C:\\Users\\me\\Pictures\\Beekeeper\\Screenshot 2026-11-10 16-20-53.png';
    const harness = createHarness({
      system: { takeScreenshot: () => Promise.resolve({ path, width: 1920, height: 1080 }) },
    });
    harness.ui.openCaptureStudio.mockImplementation(() => {
      throw new Error('Capture Studio is not there');
    });
    const result = await runCommand(screenshotCommand, {}, harness);

    expect(result.failed).toBeUndefined();
    expect(result.cards).toMatchObject([{ kind: 'screenshot', path, copyText: path }]);
    expect(result.speech).toBe('Screenshot saved.');
  });

  it('writes that the preview could not be opened and what kind of failure it was, but not what the failure said', async () => {
    const harness = createHarness({
      system: {
        takeScreenshot: () =>
          Promise.resolve({ path: 'C:\\Users\\me\\Pictures\\s.png', width: 1920, height: 1080 }),
      },
    });
    harness.ui.openCaptureStudio.mockImplementation(() => {
      throw new RangeError('Priya quietly tango');
    });
    const logger = createFakeLogger();
    await screenshotCommand.run({}, { ...harness.ctx, logger });

    expect(logger.warn).toHaveBeenCalledWith(
      'The preview of a screenshot could not be opened',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
  });

  it('explains a failed capture', async () => {
    const harness = createHarness({
      system: {
        takeScreenshot: () =>
          Promise.reject(new SystemError('failed', 'Could not capture the screen.')),
      },
    });
    const result = await runCommand(screenshotCommand, {}, harness);
    expect(result.cards[0]).toMatchObject({
      kind: 'status',
      tone: 'error',
      title: "I couldn't take a screenshot",
      detail: 'Could not capture the screen.',
    });
    expect(result.speech).toBe("Sorry, I couldn't take a screenshot.");
  });
});

describe('screenshot run of a request that is replaced', () => {
  const picturesDir = 'C:\\Users\\me\\Pictures\\Beekeeper';
  const path = `${picturesDir}\\Screenshot 2026-11-10 16-20-53.png`;
  const reason = new Error('replaced');

  /** The command run with the signal of a request that the test can replace. */
  function replaceable(harness: ReturnType<typeof createHarness>) {
    const request = new AbortController();
    return { request, run: { ...harness, ctx: { ...harness.ctx, signal: request.signal } } };
  }

  it('is given the signal of its request', async () => {
    const harness = createHarness({
      system: { takeScreenshot: () => Promise.resolve({ path, width: 1, height: 1 }) },
    });
    const { run } = replaceable(harness);
    await runCommand(screenshotCommand, {}, run);
    expect(harness.system.takeScreenshot).toHaveBeenCalledWith(run.ctx.signal);
  });

  it('does not open Capture Studio when the request was replaced as the picture was saved', async () => {
    const harness = createHarness();
    const { request, run } = replaceable(harness);
    harness.system.takeScreenshot.mockImplementation(() => {
      request.abort(reason);
      return Promise.resolve({ path, width: 1, height: 1 });
    });
    const result = await runCommand(screenshotCommand, {}, run);
    expect(harness.ui.openCaptureStudio).not.toHaveBeenCalled();
    expect(result.cards).toEqual([]);
  });

  /** The way a picture is really taken and saved, with the steps that take time under the control of the test. */
  function taken() {
    // What is on the disk: a file that was written and not taken away again.
    const saved: string[] = [];
    const gates = {
      capture: Promise.resolve(),
      folder: Promise.resolve(),
      write: Promise.resolve(),
    };
    const entered = { capture: false, folder: false, write: false };
    const fs: SystemFs = {
      kind: () => Promise.resolve(null),
      driveKind: () => Promise.resolve('local'),
      readdir: () => Promise.resolve([]),
      exists: () => Promise.resolve(false),
      mkdir: () => {
        entered.folder = true;
        return gates.folder;
      },
      async writeNewFile(written) {
        entered.write = true;
        await gates.write;
        saved.push(written);
      },
      remove(gone) {
        const at = saved.indexOf(gone);
        if (at >= 0) saved.splice(at, 1);
        return Promise.resolve();
      },
      removeWhileHolding(gone) {
        return this.remove(gone).then(() => 'removed' as const);
      },
      fingerprint: () => Promise.resolve(null),
      fingerprintPartOf: () => Promise.resolve(null),
    };
    const api = createScreenshotApi({
      capture: async () => {
        entered.capture = true;
        await gates.capture;
        return { png: Buffer.from([1, 2, 3]), width: 2, height: 1 };
      },
      picturesDir,
      fs,
      now: () => new Date(2026, 10, 10, 16, 20, 53).getTime(),
    });
    return { saved, gates, entered, takeScreenshot: api.takeScreenshot };
  }

  it.each(['capture', 'folder', 'write'] as const)(
    'saves nothing and opens nothing when the request is replaced while the %s is awaited',
    async (step) => {
      const { saved, gates, entered, takeScreenshot } = taken();
      let release: () => void = () => undefined;
      gates[step] = new Promise<void>((resolve) => {
        release = resolve;
      });
      const harness = createHarness({ system: { takeScreenshot } });
      const { request, run } = replaceable(harness);

      const running = runCommand(screenshotCommand, {}, run);
      // The request is replaced while that very step is waited for, and not before it began.
      await vi.waitFor(() => expect(entered[step]).toBe(true));
      request.abort(reason);
      release();
      const result = await running;

      expect(saved).toEqual([]);
      expect(harness.ui.openCaptureStudio).not.toHaveBeenCalled();
      expect(result.cards.every((card) => card.kind !== 'screenshot')).toBe(true);
    },
  );

  it('saves the picture and opens it as usual while the request stands', async () => {
    const { saved, takeScreenshot } = taken();
    const harness = createHarness({ system: { takeScreenshot } });
    const { run } = replaceable(harness);
    const result = await runCommand(screenshotCommand, {}, run);
    expect(saved).toEqual([path]);
    expect(harness.ui.openCaptureStudio).toHaveBeenCalledTimes(1);
    expect(result.cards[0]).toMatchObject({ kind: 'screenshot', path });
  });

  it('says nothing of a request that was stopped and failed, but says where a picture is that could not be taken away again', async () => {
    const quiet = createHarness();
    const stopped = replaceable(quiet);
    quiet.system.takeScreenshot.mockImplementation(() => {
      stopped.request.abort(reason);
      return Promise.reject(new SystemError('failed', 'Could not save the screenshot.'));
    });
    expect((await runCommand(screenshotCommand, {}, stopped.run)).cards).toEqual([]);

    const harness = createHarness();
    const { request, run } = replaceable(harness);
    harness.system.takeScreenshot.mockImplementation(() => {
      request.abort(reason);
      return Promise.reject(new ScreenshotLeftBehind(path, new Error('EBUSY')));
    });
    const result = await runCommand(screenshotCommand, {}, run);
    const [card] = result.cards;
    expect(result.cards).toHaveLength(1);
    expect(card).toMatchObject({
      kind: 'status',
      tone: 'warning',
      title: 'A screenshot was left behind',
      actions: [{ type: 'path', label: 'Show in folder', path, mode: 'reveal' }],
    });
    expect(card?.kind === 'status' ? card.detail : undefined).toContain(path);
    expect(harness.ui.openCaptureStudio).not.toHaveBeenCalled();
  });
});

describe('lock matching', () => {
  it.each(lockCommand.examples)('matches its own example "%s"', (example) => {
    expect(match(lockCommand, example)).not.toBeNull();
  });

  it.each([
    'lock my pc',
    'lock the computer',
    'lock screen',
    'lock the screen',
    'lock workstation',
    'lock my laptop',
    'lock this computer',
    'lock my machine',
    'lock windows',
    'lock the system',
    'lock my desktop',
    'lock the pc now',
    'lock my pc please',
    'Hey Beekeeper, lock my computer',
  ])('recognises "%s"', (text) => {
    expect(scoreOf(lockCommand, text)).toBe(0.95);
  });

  it('accepts a bare "lock" with less certainty and tolerates a typo in the verb', () => {
    expect(scoreOf(lockCommand, 'lock')).toBe(0.8);
    expect(scoreOf(lockCommand, 'lcok my pc')).toBe(0.85);
    expect(match(lockCommand, 'lcok')).toBeNull();
  });

  it.each([
    'lock the door',
    'lock my notes',
    'lock screen settings',
    'unlock my pc',
    'open the lock screen settings',
    'block my pc',
    'what is a lock screen',
    'shut down my pc',
  ])('does not claim "%s"', (text) => {
    expect(match(lockCommand, text)).toBeNull();
  });
});

describe('lock run', () => {
  it('locks the PC', async () => {
    const harness = createHarness({ system: { lockWorkstation: () => Promise.resolve() } });
    const result = await runCommand(lockCommand, {}, harness);
    expect(harness.system.lockWorkstation).toHaveBeenCalledTimes(1);
    expect(result.cards[0]).toMatchObject({
      kind: 'status',
      tone: 'success',
      icon: 'lock',
      title: 'Locking your PC',
    });
    expect(result.speech).toBe('Locking your PC.');
    expect(result.autoCloseMs).toBe(1000);
  });

  it('explains a failure', async () => {
    const harness = createHarness({
      system: {
        lockWorkstation: () => Promise.reject(new SystemError('failed', 'rundll32 failed.')),
      },
    });
    const result = await runCommand(lockCommand, {}, harness);
    expect(result.cards[0]).toMatchObject({ tone: 'error', title: "I couldn't lock your PC" });
  });
});
