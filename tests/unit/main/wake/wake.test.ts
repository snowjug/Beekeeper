import { describe, expect, it, vi } from 'vitest';
import { silentLogger, type Logger } from '@shared/logger';
import { SettingsSchema, type Settings } from '@shared/settings';
import { isBatterySaverOn, parseEnergySaver } from '@main/wake/batterySaver';
import { WakeWordController, type WakeWordDeps } from '@main/wake/controller';
import { createFakeLogger, loggedText } from '../commands/helpers';

function setup(
  voice: Partial<Settings['voice']> = {},
  options: {
    modelUrl?: string | null;
    saver?: boolean;
    phrase?: string | null;
    logger?: Logger;
  } = {},
) {
  let current = SettingsSchema.parse({ voice: { wakeWord: true, ...voice } });
  let phrase = options.phrase;
  let saver = options.saver ?? false;
  const run = vi.fn();
  const stop = vi.fn();
  const publish = vi.fn();
  const setArmed = vi.fn();
  const wake = vi.fn();
  const deps: WakeWordDeps = {
    getSettings: () => current,
    modelUrl: () =>
      options.modelUrl === undefined ? 'beekeeper://app/models/m.tar.gz' : options.modelUrl,
    worker: { run, stop },
    publish,
    setArmed,
    wake,
    batterySaverOn: () => Promise.resolve(saver),
    logger: options.logger ?? silentLogger,
    ...(options.phrase === undefined ? {} : { wakePhrase: () => phrase }),
  };
  const controller = new WakeWordController(deps);
  return {
    controller,
    run,
    stop,
    publish,
    setArmed,
    wake,
    update: (voiceChange: Partial<Settings['voice']>) => {
      current = SettingsSchema.parse({ ...current, voice: { ...current.voice, ...voiceChange } });
    },
    allowMicrophone: (allowed: boolean) => {
      current = SettingsSchema.parse({
        ...current,
        voice: { ...current.voice, microphoneAllowed: allowed },
      });
    },
    editPhrase: (next: string | null) => {
      phrase = next;
    },
    setSaver: (next: boolean) => {
      saver = next;
    },
  };
}

describe('WakeWordController.evaluate', () => {
  it('runs the worker when enabled and the model is ready', () => {
    const { controller, run } = setup({ micDeviceId: 'mic-1' });
    controller.evaluate();
    expect(run).toHaveBeenCalledWith(
      {
        enabled: true,
        micDeviceId: 'mic-1',
        modelUrl: 'beekeeper://app/models/m.tar.gz',
        phrases: ['hey beekeeper'],
      },
      false,
    );
  });

  it('stays off when the setting is off (the default)', () => {
    const { controller, run, stop, publish } = setup({ wakeWord: false });
    controller.evaluate();
    expect(run).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(controller.status.state).toBe('off');
  });

  it('explains a missing voice model instead of starting', () => {
    const { controller, run, publish } = setup({}, { modelUrl: null });
    controller.evaluate();
    expect(run).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith({
      state: 'off',
      message: 'Download the voice model to use the wake word.',
    });
  });

  // GU-01: the worker window, and with it the microphone, is closed while the user has switched the microphone off.
  it('closes the worker while the microphone is switched off in Guardian, says why, and believes nothing that the closing worker says', () => {
    const { controller, run, stop, publish, setArmed, allowMicrophone } = setup();
    controller.evaluate();
    controller.handleStatus({ state: 'armed' });
    allowMicrophone(false);
    run.mockClear();
    controller.evaluate();
    expect(run).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
    expect(publish).toHaveBeenLastCalledWith({
      state: 'off',
      message: 'The microphone is switched off in Settings > Guardian.',
    });
    controller.handleStatus({ state: 'armed' });
    expect(controller.status.state).toBe('off');
    expect(setArmed).toHaveBeenLastCalledWith(false);

    allowMicrophone(true);
    controller.evaluate();
    expect(run).toHaveBeenCalled();
  });

  it('pauses the worker while the assistant bar is open', () => {
    const { controller, run } = setup();
    controller.setAssistantOpen(true);
    expect(run).toHaveBeenLastCalledWith(expect.anything(), true);
    controller.setAssistantOpen(false);
    expect(run).toHaveBeenLastCalledWith(expect.anything(), false);
  });
});

describe('Battery Saver', () => {
  it('pauses on Battery Saver only when the option is on', async () => {
    const on = setup({ wakeWordPauseOnBatterySaver: true }, { saver: true });
    await on.controller.refreshPower();
    expect(on.run).toHaveBeenLastCalledWith(expect.anything(), true);

    const off = setup({ wakeWordPauseOnBatterySaver: false }, { saver: true });
    await off.controller.refreshPower();
    expect(off.run).not.toHaveBeenCalled();
  });

  it('parses the WinRT status and treats failures as "off"', async () => {
    expect(parseEnergySaver('On\r\n')).toBe(true);
    expect(parseEnergySaver('Off')).toBe(false);
    expect(parseEnergySaver('Disabled')).toBe(false);
    expect(await isBatterySaverOn(() => Promise.resolve('On\n'), 'C:\\Windows')).toBe(true);
    expect(
      await isBatterySaverOn(() => Promise.reject(new Error('no powershell')), 'C:\\Windows'),
    ).toBe(false);
  });

  it('runs powershell.exe from System32 with a fixed script and no shell', async () => {
    const run = vi.fn(() => Promise.resolve('Off'));
    await isBatterySaverOn(run, 'C:\\Windows');
    const [file, args] = run.mock.calls[0] as unknown as [string, string[]];
    expect(file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
  });
});

describe('worker reports', () => {
  it('relays status, updates the tray and wakes the assistant', () => {
    const { controller, publish, setArmed, wake } = setup();
    controller.handleStatus({ state: 'armed' });
    expect(publish).toHaveBeenCalledWith({ state: 'armed' });
    expect(setArmed).toHaveBeenLastCalledWith(true);
    controller.handleStatus({ state: 'armed' });
    expect(publish).toHaveBeenCalledTimes(1);

    controller.handleDetected();
    expect(wake).toHaveBeenCalledOnce();
    controller.setAssistantOpen(true);
    controller.handleDetected();
    expect(wake).toHaveBeenCalledOnce();
  });

  it('ignores reports and detections when the wake word is off', () => {
    const { controller, publish, wake } = setup({ wakeWord: false });
    controller.handleStatus({ state: 'armed' });
    controller.handleDetected();
    expect(publish).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
  });

  it('writes that the worker reported an error and not what it said, which can hold a path, and still relays it', () => {
    const logger = createFakeLogger();
    const { controller, publish } = setup({}, { logger });
    const message = 'Could not load C:\\Users\\Priya\\quietly\\tango.tar.gz';
    controller.handleStatus({ state: 'error', message });
    expect(logger.warn).toHaveBeenCalledWith('Wake word error');
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
    expect(publish).toHaveBeenCalledWith({ state: 'error', message });
  });

  // A page of the worker that is gone heard nothing more, though the tray went on saying that it listened.
  it('clears the armed state when the page of the worker is gone, and says nothing over a reason already given', () => {
    const { controller, publish, setArmed, update } = setup();
    controller.handleStatus({ state: 'armed' });
    controller.workerGone();
    expect(setArmed).toHaveBeenLastCalledWith(false);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'off' }));

    update({ wakeWord: false });
    controller.evaluate();
    publish.mockClear();
    controller.workerGone();
    expect(publish).not.toHaveBeenCalled();
  });

  // c-cor 032112 F3: a worker that is lost while it loads the voice model says `loading`.
  it('says that a worker that was lost while it was loading stopped', () => {
    const { controller, publish } = setup();
    controller.handleStatus({ state: 'loading' });
    controller.workerGone();
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'off' }));
  });

  it('dispose stops the worker and clears the armed state', () => {
    const { controller, stop, setArmed, update } = setup();
    update({ wakeWord: true });
    controller.dispose();
    expect(stop).toHaveBeenCalled();
    expect(setArmed).toHaveBeenLastCalledWith(false);
    controller.evaluate();
  });

  it.each(['paused', 'loading', 'off', 'error'] as const)(
    'ignores a detection that comes while the worker is %s',
    (state) => {
      const { controller, wake } = setup();
      controller.handleStatus({ state });
      controller.handleDetected();
      expect(wake).not.toHaveBeenCalled();
    },
  );

  it('ignores a detection that comes after the pause that evaluate published', () => {
    const { controller, wake } = setup();
    controller.handleStatus({ state: 'armed' });
    controller.setAssistantOpen(true);
    controller.setAssistantOpen(false);
    controller.handleDetected();
    expect(wake).not.toHaveBeenCalled();
    controller.handleStatus({ state: 'armed' });
    controller.handleDetected();
    expect(wake).toHaveBeenCalledOnce();
  });
});

describe('a status of the worker that comes late', () => {
  it('does not undo the pause of Battery Saver: it is not armed while that holds, and a wake that it hears is not one', async () => {
    const { controller, wake, setArmed } = setup(
      { wakeWordPauseOnBatterySaver: true },
      { saver: true },
    );
    controller.evaluate();
    controller.handleStatus({ state: 'armed' });
    await controller.refreshPower();
    expect(controller.status.state).toBe('paused');

    controller.handleStatus({ state: 'armed' });
    controller.handleDetected({ phrase: 'hey beekeeper' });

    expect(controller.status.state).toBe('paused');
    expect(setArmed).toHaveBeenLastCalledWith(false);
    expect(wake).not.toHaveBeenCalled();
  });

  it('does not undo the pause of the bar that is open, and is believed again once the bar is closed', () => {
    const { controller, wake, setArmed } = setup();
    controller.evaluate();
    controller.setAssistantOpen(true);

    controller.handleStatus({ state: 'armed' });
    controller.handleDetected();
    expect(controller.status.state).toBe('paused');
    expect(setArmed).toHaveBeenLastCalledWith(false);
    expect(wake).not.toHaveBeenCalled();

    controller.setAssistantOpen(false);
    controller.handleStatus({ state: 'armed' });
    expect(controller.status.state).toBe('armed');
    controller.handleDetected();
    expect(wake).toHaveBeenCalledOnce();
  });

  it('is believed again once Battery Saver is off, and is never a pause when the user does not want Battery Saver to pause it', async () => {
    const pausing = setup({ wakeWordPauseOnBatterySaver: true }, { saver: true });
    await pausing.controller.refreshPower();
    pausing.controller.handleStatus({ state: 'armed' });
    expect(pausing.controller.status.state).toBe('paused');
    pausing.setSaver(false);
    await pausing.controller.refreshPower();
    pausing.controller.handleStatus({ state: 'armed' });
    expect(pausing.controller.status.state).toBe('armed');

    const free = setup({ wakeWordPauseOnBatterySaver: false }, { saver: true });
    await free.controller.refreshPower();
    free.controller.handleStatus({ state: 'armed' });
    expect(free.controller.status.state).toBe('armed');
    free.controller.handleDetected();
    expect(free.wake).toHaveBeenCalledOnce();

    // The user turns the option off while Battery Saver is on: that is no pause any more, though the power was read before.
    const turnedOff = setup({ wakeWordPauseOnBatterySaver: true }, { saver: true });
    await turnedOff.controller.refreshPower();
    turnedOff.update({ wakeWordPauseOnBatterySaver: false });
    turnedOff.controller.evaluate();
    expect(turnedOff.run).toHaveBeenLastCalledWith(expect.anything(), false);
    turnedOff.controller.handleStatus({ state: 'armed' });
    expect(turnedOff.controller.status.state).toBe('armed');
  });
});

describe('the phrase that wakes it', () => {
  it.each([[undefined], [null], [''], ['   ']])(
    'listens for the built-in phrase when the chosen one is %j',
    (chosen) => {
      const { controller, run } = setup({}, chosen === undefined ? {} : { phrase: chosen });
      controller.evaluate();
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({ phrases: ['hey beekeeper'] }),
        false,
      );
    },
  );

  it('sends the chosen phrase as it is kept: in lower case, the spaces between the words one each', () => {
    const { controller, run } = setup({}, { phrase: '  Hey   JARVIS ' });
    controller.evaluate();
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ phrases: ['hey jarvis'] }), false);
  });

  it.each(['stop', 'stop it', 'hey cancel', 'ok computer', 'hey 5', 'hey', 'hey beekeeper!'])(
    'does not start the worker for %j, and says that the phrase is not valid',
    (chosen) => {
      const { controller, run, stop, publish, setArmed } = setup({}, { phrase: chosen });
      controller.evaluate();
      expect(run).not.toHaveBeenCalled();
      expect(stop).toHaveBeenCalled();
      expect(publish).toHaveBeenCalledExactlyOnceWith({
        state: 'off',
        message: 'The wake phrase is not valid. Choose another one in Settings > Voice.',
      });
      expect(setArmed).not.toHaveBeenCalledWith(true);
    },
  );

  it('starts the worker once the phrase is one that may wake it', () => {
    const { controller, run, editPhrase } = setup({}, { phrase: 'stop it' });
    controller.evaluate();
    expect(run).not.toHaveBeenCalled();
    editPhrase('hey nova');
    controller.evaluate();
    expect(run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ phrases: ['hey nova'] }),
      false,
    );
  });

  it('gives the running worker the new phrase when it is edited', () => {
    const { controller, run, editPhrase } = setup({}, { phrase: 'hey jarvis' });
    controller.evaluate();
    editPhrase('hey nova');
    controller.evaluate();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ phrases: ['hey nova'] }), false);
  });

  it('never arms the wake word by editing the phrase: only the setting does', () => {
    const { controller, run, publish, setArmed, editPhrase, update } = setup(
      { wakeWord: false },
      { phrase: 'hey jarvis' },
    );
    controller.evaluate();
    editPhrase('hey nova');
    controller.evaluate();
    editPhrase('stop it');
    controller.evaluate();
    expect(run).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(setArmed).not.toHaveBeenCalledWith(true);
    expect(controller.status).toEqual({ state: 'off' });

    editPhrase('hey nova');
    update({ wakeWord: true });
    controller.evaluate();
    expect(run).toHaveBeenCalledOnce();
  });

  it('ignores a detection of a phrase that is not the one that is listened for', () => {
    const { controller, wake, editPhrase } = setup({}, { phrase: 'hey jarvis' });
    controller.evaluate();
    controller.handleStatus({ state: 'armed' });
    controller.handleDetected({ phrase: 'hey beekeeper' });
    expect(wake).not.toHaveBeenCalled();
    controller.handleDetected({ phrase: 'hey jarvis' });
    expect(wake).toHaveBeenCalledOnce();

    editPhrase('hey nova');
    controller.evaluate();
    controller.handleDetected({ phrase: 'hey jarvis' });
    expect(wake).toHaveBeenCalledOnce();
    controller.handleDetected({ phrase: 'hey nova' });
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it('takes a detection that does not say which phrase it was, as an older worker sends it', () => {
    const { controller, wake } = setup({}, { phrase: 'hey jarvis' });
    controller.evaluate();
    controller.handleStatus({ state: 'armed' });
    controller.handleDetected();
    expect(wake).toHaveBeenCalledOnce();
  });
});
