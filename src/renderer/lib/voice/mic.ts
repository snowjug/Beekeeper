import captureWorkletUrl from './capture.worklet.js?url';

export type MicErrorKind = 'denied' | 'no-device' | 'busy' | 'unknown';

export class MicError extends Error {
  constructor(
    readonly kind: MicErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'MicError';
  }
}

export function toMicError(error: unknown): MicError {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new MicError('denied', 'Microphone access is blocked.');
    case 'NotFoundError':
    case 'OverconstrainedError':
    case 'DevicesNotFoundError':
      return new MicError('no-device', 'No microphone was found.');
    case 'NotReadableError':
    case 'AbortError':
      return new MicError('busy', 'The microphone is being used by another app.');
    default:
      return new MicError('unknown', error instanceof Error ? error.message : 'Microphone error.');
  }
}

export const MIC_ERROR_HELP: Record<MicErrorKind, string> = {
  denied:
    'Microphone access is turned off. Allow the microphone in Settings > Guardian, and let desktop apps use it in Windows Settings, then try again.',
  'no-device':
    'I cannot find a microphone. Plug one in or pick another device in Settings > Voice.',
  busy: 'Another app is using the microphone. Close it and try again.',
  unknown: 'Something went wrong while opening the microphone.',
};

export interface MicSession {
  /** Sample rate of the chunks delivered to `onSamples` (16 kHz unless another was asked for). */
  readonly sampleRate: number;
  /** Current time-domain RMS, 0..1. Call once per animation frame. */
  readLevel(): number;
  /** `ageMs` is how long ago the chunk was heard: more than a moment only when the page was busy. */
  onSamples(listener: (samples: Float32Array, sampleRate: number, ageMs?: number) => void): void;
  stop(): void;
}

/** What the capture worklet posts: a chunk, and where it ends on the clock of the audio context, in seconds. */
interface CapturedChunk {
  readonly samples: Float32Array;
  readonly end: number;
}

const SAMPLE_RATE = 16_000;

export interface OpenMicOptions {
  /** Gives the attempt up when it aborts, as long as the microphone is not open: see `openMic`. */
  signal?: AbortSignal;
  /** The rate that is asked for (a browser may give its own instead: the session says which). */
  sampleRate?: number;
  /** The samples of one chunk (1600 by default, 100 ms at 16 kHz). */
  chunkSamples?: number;
}

/** What a microphone that is being opened holds. Until a session is returned nobody but `openMic` can let go of it. */
interface Held {
  stream: MediaStream;
  context: AudioContext | null;
  nodes: AudioNode[];
  /** All of it was let go of: a failure, an abort and `stop()` may each ask for it, and it is done once. */
  released: boolean;
}

/** A step of letting go that fails neither keeps the next ones from being done nor replaces the error that is on its way. */
function attempt(step: () => void): void {
  try {
    step();
  } catch {
    // Nothing more can be done about it.
  }
}

/** Lets go of all that is held: the nodes, every track of the stream and the context. */
function letGo(held: Held): void {
  if (held.released) return;
  held.released = true;
  for (const node of held.nodes) attempt(() => node.disconnect());
  for (const track of held.stream.getTracks()) attempt(() => track.stop());
  const { context } = held;
  if (context) attempt(() => void context.close().catch(() => undefined));
}

/**
 * Opens the selected microphone (getUserMedia) and exposes (a) an analyser level for the orb and
 * waveform and (b) 100 ms Float32 chunks from an AudioWorklet for the recognizer. Everything is
 * released by `stop()` so the mic is only active while listening (spec 6), and by `openMic` itself
 * when something fails after the stream was given: the error that is thrown is that of the step that failed.
 * `signal` gives the attempt up: what is held is let go of at once, whatever is being waited for (the permission, the
 * capture module, the context), and the reason of the abort is what is thrown.
 */
export async function openMic(deviceId: string, options: OpenMicOptions = {}): Promise<MicSession> {
  const { signal } = options;
  signal?.throwIfAborted();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: {
        ...(deviceId && deviceId !== 'default' ? { deviceId: { exact: deviceId } } : {}),
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (error) {
    throw toMicError(error);
  }

  const held: Held = { stream, context: null, nodes: [], released: false };
  const letGoNow = (): void => letGo(held);
  signal?.addEventListener('abort', letGoNow, { once: true });
  try {
    // The stream came after the attempt was given up: it is let go of by the catch below, and nothing is set up for it.
    signal?.throwIfAborted();
    return await startCapture(held, options);
  } catch (error) {
    letGo(held);
    // What failed after the abort failed because of it (the context was closed under the step that waited): the abort is the reason.
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', letGoNow);
  }
}

/** What comes after the stream: the context, the capture module, the nodes and the session. What fails here is let go of by the caller. */
async function startCapture(held: Held, options: OpenMicOptions): Promise<MicSession> {
  const { signal, sampleRate = SAMPLE_RATE, chunkSamples } = options;
  const { stream } = held;
  const hold = <T extends AudioNode>(node: T): T => {
    held.nodes.push(node);
    return node;
  };

  let context: AudioContext;
  try {
    context = new AudioContext({ sampleRate, latencyHint: 'interactive' });
  } catch {
    context = new AudioContext({ latencyHint: 'interactive' });
  }
  held.context = context;

  try {
    await context.audioWorklet.addModule(captureWorkletUrl);
  } catch (error) {
    throw new MicError('unknown', error instanceof Error ? error.message : 'Audio capture failed.');
  }
  if (context.state === 'suspended') await context.resume();
  // Given up while the module was added or the context resumed: nothing is built on a context that was let go of.
  signal?.throwIfAborted();

  const source = hold(context.createMediaStreamSource(stream));
  const analyser = hold(context.createAnalyser());
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0;
  const worklet = hold(
    new AudioWorkletNode(context, 'beekeeper-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      ...(chunkSamples === undefined ? {} : { processorOptions: { chunkSamples } }),
    }),
  );
  const mute = hold(context.createGain());
  mute.gain.value = 0;
  source.connect(analyser);
  source.connect(worklet);
  worklet.connect(mute).connect(context.destination);

  const buffer = new Float32Array(analyser.fftSize);
  const listeners = new Set<(samples: Float32Array, sampleRate: number, ageMs: number) => void>();
  worklet.port.onmessage = (event: MessageEvent<CapturedChunk>) => {
    const { samples, end } = event.data;
    // The audio clock runs on while the page is busy: the chunk waited that long.
    const age = (context.currentTime - end) * 1000;
    const ageMs = Number.isFinite(age) && age > 0 ? age : 0;
    for (const listener of listeners) listener(samples, context.sampleRate, ageMs);
  };

  let stopped = false;
  return {
    sampleRate: context.sampleRate,
    readLevel() {
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (const sample of buffer) sum += sample * sample;
      return Math.sqrt(sum / buffer.length);
    },
    onSamples(listener) {
      listeners.add(listener);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      listeners.clear();
      worklet.port.onmessage = null;
      letGo(held);
    },
  };
}
