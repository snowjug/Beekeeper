/**
 * Esc and the Stop buttons abort the signal of the command that is under way. A command that changes something on the PC
 * hands that signal to the call that does it, so that the helper that is working (the PowerShell of the volume, the lock,
 * the theme, the brightness, a page of the settings) is ended, and not only whatever would come after it.
 */
import { describe, expect, it, type Mock } from 'vitest';
import { brightnessCommand } from '@main/commands/system-control/brightness';
import { darkModeCommand } from '@main/commands/system-control/dark-mode';
import { lockCommand } from '@main/commands/system-control/lock';
import { settingsPagesCommand } from '@main/commands/system-control/settings-pages';
import { volumeCommand } from '@main/commands/system-control/volume';
import { SystemError, type SystemApi } from '@main/system/types';
import type { CommandModule } from '@main/commands/types';
import { createHarness, slotsOf, type Harness } from '../apps-web/support';

const VOLUME = { percent: 40, muted: false };

async function say<S>(command: CommandModule<S>, text: string, harness: Harness): Promise<void> {
  const slots = slotsOf(command, text);
  if (slots === null) throw new Error(`"${text}" is not understood by ${command.id}`);
  await command.run(slots, harness.ctx);
}

const CASES: ReadonlyArray<
  readonly [string, (harness: Harness) => Promise<void>, keyof SystemApi]
> = [
  ['volume up', (h) => say(volumeCommand, 'volume up', h), 'adjustVolume'],
  ['set volume to 30', (h) => say(volumeCommand, 'set volume to 30', h), 'setVolume'],
  ['mute', (h) => say(volumeCommand, 'mute', h), 'setMuted'],
  ['unmute', (h) => say(volumeCommand, 'unmute', h), 'setMuted'],
  ['lock my pc', (h) => say(lockCommand, 'lock my pc', h), 'lockWorkstation'],
  ['turn on dark mode', (h) => say(darkModeCommand, 'turn on dark mode', h), 'setDarkMode'],
  [
    'set brightness to 40',
    (h) => say(brightnessCommand, 'set brightness to 40', h),
    'setBrightness',
  ],
  [
    'decrease brightness by 20',
    (h) => say(brightnessCommand, 'decrease brightness by 20', h),
    'setBrightness',
  ],
  [
    'open wifi settings',
    (h) => say(settingsPagesCommand, 'open wifi settings', h),
    'openSettingsPage',
  ],
];

describe('the commands that change something on the PC', () => {
  it('say nothing, and do not apologise, when the helper was ended because the run was stopped', async () => {
    const harness = createHarness({
      system: {
        setVolume: () => Promise.reject(new SystemError('failed', 'The helper was ended.')),
      },
    });
    const stopped = { ...harness.ctx, signal: AbortSignal.abort() };
    const slots = slotsOf(volumeCommand, 'set volume to 30');
    if (slots === null) throw new Error('"set volume to 30" is not understood');
    expect(await volumeCommand.run(slots, stopped)).toEqual({ cards: [], failed: true });

    // The same failure of a run that was not stopped is a step that did not work, and says so.
    const failed = await volumeCommand.run(slots, harness.ctx);
    expect(failed.cards[0]).toMatchObject({ kind: 'status', tone: 'error' });
    expect(failed.failed).toBe(true);
  });

  it.each(CASES)(
    'hand the signal of their run to the call that does it: "%s"',
    async (_text, run, call) => {
      const harness = createHarness({
        system: {
          adjustVolume: () => Promise.resolve(VOLUME),
          setVolume: () => Promise.resolve(VOLUME),
          setMuted: () => Promise.resolve(VOLUME),
          lockWorkstation: () => Promise.resolve(),
          setDarkMode: () => Promise.resolve('dark'),
          getBrightness: () => Promise.resolve(50),
          setBrightness: () => Promise.resolve(40),
          openSettingsPage: () => Promise.resolve(),
        },
      });
      await run(harness);
      const calls = (harness.system[call] as Mock<(...args: unknown[]) => unknown>).mock.calls;
      expect(calls).toHaveLength(1);
      expect(calls[0]?.at(-1)).toBe(harness.ctx.signal);
    },
  );
});
