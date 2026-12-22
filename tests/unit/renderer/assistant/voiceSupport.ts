import { vi, type Mock } from 'vitest';
import type { SpeechPackState, SpeechState, VoiceModelState } from '@shared/ipc/types';
import type { SpeechPackId } from '@shared/speech/packs';
import type { AssistantSettings } from '@renderer/assistant/store';
import type { MicSession } from '@renderer/lib/voice/mic';
import { VIEW } from './support';

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

/** A promise that the test settles when it wants to. */
export function deferred<T = void>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** Lets everything that can already go on go on (every settled promise runs its continuations). */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export interface FakeMic {
  session: MicSession;
  /** Runs when the microphone is let go of. */
  stop: Mock<() => void>;
  /** What the level meter reports: 0 is silence, 0.1 is somebody speaking. */
  level: number;
  /** The worklet hands one second of audio to whoever listens. */
  hear: () => void;
  /** The worklet hands one frame of 100 ms to whoever listens, as it does ten times in a second; `ageMs` after it was heard. */
  feed: (samples?: Float32Array, ageMs?: number) => void;
}

export function fakeMic(sampleRate = 16_000): FakeMic {
  let listener: ((samples: Float32Array, sampleRate: number, ageMs?: number) => void) | null = null;
  const stop = vi.fn<() => void>();
  const mic: FakeMic = {
    level: 0,
    stop,
    hear: () => listener?.(new Float32Array(16_000), 16_000),
    feed: (samples = new Float32Array(1_600), ageMs) => listener?.(samples, 16_000, ageMs),
    session: {
      sampleRate,
      readLevel: () => mic.level,
      onSamples: (next) => {
        listener = next;
      },
      stop,
    },
  };
  return mic;
}

export interface FakeSource {
  buffer: { duration: number } | null;
  connect: () => void;
  disconnect: () => void;
  start: Mock<(when: number) => void>;
  stop: Mock<() => void>;
}

/** An audio context whose clock moves, and whose state changes, only when a test does it. */
export function fakeAudioContext() {
  const sources: FakeSource[] = [];
  const context = {
    currentTime: 1,
    state: 'running',
    destination: {},
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createBuffer: (_channels: number, length: number, rate: number) => {
      const data = new Float32Array(length);
      return { duration: length / rate, getChannelData: () => data };
    },
    createBufferSource: () => {
      const source: FakeSource = {
        buffer: null,
        connect: () => undefined,
        disconnect: () => undefined,
        start: vi.fn<(when: number) => void>(),
        stop: vi.fn<() => void>(),
      };
      sources.push(source);
      return source;
    },
  };
  return { context, sources };
}

export interface Frames {
  /** How many animation frames wait to run. */
  readonly waiting: number;
  /** Runs `count` frames, 100 ms apart. */
  run: (count?: number) => void;
}

/** The animation frames of the page, run only when the test says so. */
export function installFrames(): Frames {
  let clock = 0;
  let nextId = 1;
  const queue = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
    const id = nextId;
    nextId += 1;
    queue.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
    queue.delete(id);
  });
  return {
    get waiting() {
      return queue.size;
    },
    run(count = 1) {
      for (let index = 0; index < count; index += 1) {
        // Whole milliseconds keep every step of 100 ms exact. With a fraction in the clock, the sums of the
        // detector (8000, 2600, 1200 ms) fall a hair short of their limits once the clock crosses a power of two.
        clock = Math.max(clock, Math.ceil(performance.now())) + 100;
        const due = [...queue.values()];
        queue.clear();
        for (const callback of due) callback(clock);
      }
    },
  };
}

export class FakeUtterance {
  voice: SpeechSynthesisVoice | null = null;
  lang = '';
  rate = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onboundary: (() => void) | null = null;
  constructor(readonly text: string) {}
}

export interface FakeSpeechSynthesis {
  speak: Mock<(utterance: FakeUtterance) => void>;
  cancel: Mock<() => void>;
  /** The Windows voices have been listed (`voiceschanged`). */
  arrive: (voices: SpeechSynthesisVoice[]) => void;
}

/** `window.speechSynthesis` with the voices that are there at the start; others can arrive later. */
export function installSpeechSynthesis(voices: SpeechSynthesisVoice[] = []): FakeSpeechSynthesis {
  let installed = voices;
  const listeners = new Set<() => void>();
  const speak = vi.fn<(utterance: FakeUtterance) => void>();
  const cancel = vi.fn<() => void>();
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => installed,
    speak,
    cancel,
    addEventListener: (_type: string, listener: () => void): void => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void): void => {
      listeners.delete(listener);
    },
  });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  return {
    speak,
    cancel,
    arrive(next) {
      installed = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

export const ZIRA: SpeechSynthesisVoice = {
  default: false,
  lang: 'en-US',
  localService: true,
  name: 'Microsoft Zira',
  voiceURI: 'zira',
};

export const DAVID: SpeechSynthesisVoice = {
  default: false,
  lang: 'en-US',
  localService: true,
  name: 'Microsoft David',
  voiceURI: 'david',
};

/** What the main process reports about the speech packs: only the ones in `ready` are installed. */
export function speechState(ready: readonly SpeechPackId[]): SpeechState {
  const pack = (id: SpeechPackId): SpeechPackState => ({
    id,
    state: ready.includes(id) ? 'ready' : 'missing',
    receivedBytes: 0,
    totalBytes: 0,
    bytesPerSecond: 0,
    etaSeconds: null,
  });
  return {
    packs: {
      'supertonic-3': pack('supertonic-3'),
      'whisper-small': pack('whisper-small'),
      'whisper-base': pack('whisper-base'),
    },
    engine: 'idle',
    loaded: { tts: false, stt: null },
  };
}

export function modelStatus(state: VoiceModelState['state'] = 'missing'): VoiceModelState {
  return {
    state,
    receivedBytes: 0,
    totalBytes: 0,
    bytesPerSecond: 0,
    etaSeconds: null,
    attempt: 0,
    maxAttempts: 3,
    modelUrl: state === 'ready' ? 'app://voice/model' : null,
    displayName: 'Small English model',
  };
}

/** The settings of the tests, changed by `edit`. */
export function settingsWith(edit: (view: AssistantSettings) => void): AssistantSettings {
  const view = structuredClone(VIEW);
  edit(view);
  return view;
}
