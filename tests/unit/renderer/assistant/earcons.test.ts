import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EARCON_NOTES,
  Earcons,
  earconLength,
  type EarconKind,
} from '@renderer/assistant/voice/earcons';

const KINDS = Object.keys(EARCON_NOTES) as EarconKind[];

/** An audio context that makes no sound, and counts what is started in it. */
function installAudio(options: { fails?: boolean } = {}) {
  const started: number[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  class FakeAudioContext {
    state = 'running';
    currentTime = 5;
    destination = {};
    constructor() {
      if (options.fails) throw new Error('there is no audio output');
    }
    createOscillator() {
      return {
        type: 'sine',
        frequency: { value: 0 },
        connect: (next: unknown) => next,
        start: (at: number) => started.push(at),
        stop: vi.fn(),
      };
    }
    createGain() {
      return { gain: param(), connect: (next: unknown) => next };
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
  return { started };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the earcons', () => {
  it.each(KINDS)(
    'say for how long the %s earcon sounds, which is the time that its last note ends: a voice over an answer cannot be judged until then',
    (kind) => {
      const { started } = installAudio();

      const seconds = new Earcons().play(kind);

      expect(seconds).toBe(earconLength(kind));
      expect(seconds).toBeGreaterThan(0.2);
      // Every note is two tones, the note and a partial above it, and all of them are scheduled.
      expect(started).toHaveLength(2 * EARCON_NOTES[kind].length);
    },
  );

  it('say that nothing sounds when there is no audio output', () => {
    installAudio({ fails: true });
    expect(new Earcons().play('chime')).toBe(0);
  });
});
