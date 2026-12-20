import { vi, type Mock } from 'vitest';

/**
 * The steps of opening a microphone that a test can make fail. The first ones are what `openMic` does, in order;
 * the last three are what letting go of it does, and fail to show that one of them does not stop the others.
 */
export type MicStep =
  | 'getUserMedia'
  | 'context'
  | 'fallbackContext'
  | 'addModule'
  | 'resume'
  | 'source'
  | 'analyser'
  | 'worklet'
  | 'gain'
  | 'connect'
  | 'stop'
  | 'disconnect'
  | 'close';

/** What each step throws, or rejects with; a step that is not named works. */
export type MicFails = Partial<Record<MicStep, Error>>;

/** The level that every analyser reads: a steady half of full scale. */
export const ANALYSER_LEVEL = 0.5;

export class FakeTrack {
  readonly stop: Mock<() => void>;

  constructor(failure?: Error) {
    this.stop = vi.fn(() => {
      if (failure) throw failure;
    });
  }
}

export class FakeNode {
  disconnects = 0;

  constructor(
    readonly kind: string,
    protected readonly fails: MicFails,
  ) {}

  connect<T>(target: T): T {
    if (this.kind === 'source' && this.fails.connect) throw this.fails.connect;
    return target;
  }

  disconnect(): void {
    this.disconnects += 1;
    if (this.fails.disconnect) throw this.fails.disconnect;
  }
}

class FakeAnalyser extends FakeNode {
  fftSize = 2048;
  smoothingTimeConstant = 0.8;

  constructor(fails: MicFails) {
    super('analyser', fails);
  }

  getFloatTimeDomainData(buffer: Float32Array): void {
    buffer.fill(ANALYSER_LEVEL);
  }
}

class FakeGain extends FakeNode {
  readonly gain = { value: 1 };

  constructor(fails: MicFails) {
    super('gain', fails);
  }
}

export class FakeWorklet extends FakeNode {
  readonly port: { onmessage: ((event: { data: Float32Array }) => void) | null } = {
    onmessage: null,
  };

  constructor(
    readonly name: string,
    fails: MicFails,
  ) {
    super('worklet', fails);
  }

  /** What the capture worklet does every 100 ms. */
  post(samples: Float32Array): void {
    this.port.onmessage?.({ data: samples });
  }
}

export interface FakeContext {
  readonly options: { sampleRate?: number; latencyHint?: string };
  readonly sampleRate: number;
  state: 'suspended' | 'running' | 'closed';
  closes: number;
}

export interface MicWorld {
  readonly tracks: readonly FakeTrack[];
  /** The contexts that were made: one that a constructor refused is not in the list. */
  readonly contexts: readonly FakeContext[];
  /** The nodes that were made, in order; one that a factory refused is not in the list. */
  readonly nodes: readonly FakeNode[];
  readonly getUserMedia: Mock<(constraints: MediaStreamConstraints) => Promise<MediaStream>>;
  /** The node of a kind (`source`, `analyser`, `gain`); it is there, or the test is wrong. */
  nodeOf(kind: string): FakeNode;
  /** The capture node, which a test makes post what the worklet posts. */
  worklet(): FakeWorklet;
  /** Puts the fakes where the page has `navigator.mediaDevices`, `AudioContext` and `AudioWorkletNode`. */
  install(): void;
  restore(): void;
}

/**
 * A browser that is made of fakes at the places where `openMic` meets it: the stream and its two tracks, an
 * AudioContext that Chromium starts suspended, and the nodes. What is not asked to fail works. The real `openMic` runs
 * over it, so what a test sees is what its code does at the edge of the page. Every stream that is asked for is the
 * same one: a caller that asks twice and lets go twice stops each track twice.
 */
export function microphoneWorld(
  fails: MicFails = {},
  settings: { state?: 'suspended' | 'running' } = {},
): MicWorld {
  const tracks = [new FakeTrack(fails.stop), new FakeTrack()];
  const stream = { getTracks: () => [...tracks] } as unknown as MediaStream;
  const contexts: FakeContext[] = [];
  const nodes: FakeNode[] = [];
  let constructions = 0;

  const made = <T extends FakeNode>(node: T): T => {
    nodes.push(node);
    return node;
  };

  class Context implements FakeContext {
    readonly sampleRate: number;
    state: 'suspended' | 'running' | 'closed';
    closes = 0;
    readonly destination = {};
    readonly audioWorklet = {
      addModule: (_url: string): Promise<void> =>
        fails.addModule ? Promise.reject(fails.addModule) : Promise.resolve(),
    };

    constructor(readonly options: { sampleRate?: number; latencyHint?: string } = {}) {
      constructions += 1;
      const refusal = constructions === 1 ? fails.context : fails.fallbackContext;
      if (refusal) throw refusal;
      this.sampleRate = options.sampleRate ?? 48_000;
      this.state = settings.state ?? 'suspended';
      contexts.push(this);
    }

    resume(): Promise<void> {
      if (fails.resume) return Promise.reject(fails.resume);
      this.state = 'running';
      return Promise.resolve();
    }

    close(): Promise<void> {
      this.closes += 1;
      this.state = 'closed';
      return fails.close ? Promise.reject(fails.close) : Promise.resolve();
    }

    createMediaStreamSource(_stream: unknown): FakeNode {
      if (fails.source) throw fails.source;
      return made(new FakeNode('source', fails));
    }

    createAnalyser(): FakeAnalyser {
      if (fails.analyser) throw fails.analyser;
      return made(new FakeAnalyser(fails));
    }

    createGain(): FakeGain {
      if (fails.gain) throw fails.gain;
      return made(new FakeGain(fails));
    }
  }

  class Worklet extends FakeWorklet {
    constructor(_context: unknown, name: string, _options?: unknown) {
      if (fails.worklet) throw fails.worklet;
      super(name, fails);
      made(this);
    }
  }

  const getUserMedia = vi.fn((_constraints: MediaStreamConstraints): Promise<MediaStream> =>
    fails.getUserMedia ? Promise.reject(fails.getUserMedia) : Promise.resolve(stream),
  );

  return {
    tracks,
    contexts,
    nodes,
    getUserMedia,
    nodeOf(kind) {
      const found = nodes.find((node) => node.kind === kind);
      if (!found) throw new Error(`No ${kind} node was made.`);
      return found;
    },
    worklet() {
      const found = nodes.find((node): node is FakeWorklet => node instanceof FakeWorklet);
      if (!found) throw new Error('No capture node was made.');
      return found;
    },
    install() {
      vi.stubGlobal('AudioContext', Context);
      vi.stubGlobal('AudioWorkletNode', Worklet);
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia },
      });
    },
    restore() {
      vi.unstubAllGlobals();
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    },
  };
}
