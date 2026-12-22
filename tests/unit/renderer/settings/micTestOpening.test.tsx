/**
 * A microphone test that ends while the microphone is still opening: the stream that the opening holds already is let go of
 * at once, however long the rest of the opening takes (or if it never ends). The real `openMic` runs over a fake browser
 * whose capture module does not load until the test says so.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicTestRow } from '@renderer/settings/sections/voice/MicTestRow';
import { microphoneWorld, type MicWorld } from '../voice/micWorld';

const row = (deviceId: string, allowed: boolean) =>
  createElement(MicTestRow, { deviceId, allowed });

describe('a microphone test that ends while the microphone is opening', () => {
  let world: MicWorld | undefined;

  afterEach(() => {
    world?.restore();
    world = undefined;
    vi.restoreAllMocks();
  });

  it.each<[string, (view: ReturnType<typeof render>) => void]>([
    ['the microphone is switched off', (view) => view.rerender(row('default', false))],
    ['another device is chosen', (view) => view.rerender(row('usb', true))],
    ['the section is left', (view) => view.unmount()],
    ['the window is closed', () => fireEvent(window, new Event('pagehide'))],
    [
      'the window is hidden',
      () => {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        fireEvent(document, new Event('visibilitychange'));
      },
    ],
  ])('lets go of the stream at once when %s', async (_name, end) => {
    world = microphoneWorld({}, { hold: ['addModule'] });
    world.install();
    const view = render(row('default', true));
    fireEvent.click(screen.getByRole('button', { name: 'Test microphone' }));
    await waitFor(() => expect(world?.contexts).toHaveLength(1));
    for (const track of world.tracks) expect(track.stop).not.toHaveBeenCalled();

    end(view);

    for (const track of world.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(world.contexts[0]?.closes).toBe(1);
  });
});
