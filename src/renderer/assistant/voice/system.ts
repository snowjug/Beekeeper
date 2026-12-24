import type { MutableRefObject } from 'react';
import type { Card } from '@shared/cards';
import { isTaskFinished, MAX_ANSWER_CHARS } from '@shared/hive/task';
import type { Bridge } from '@shared/ipc/bridge';
import type {
  AssistantShowEvent,
  SpeechPackState,
  SpeechState,
  SpeechTokenResult,
  VoiceModelState,
} from '@shared/ipc/types';
import { SPEECH_PACK_IDS, whisperPackFor, type SpeechPackId } from '@shared/speech/packs';
import { isJunkRequest } from '@shared/speech/junk';
import { bargeInAvailable, resolveEngines, type EngineAvailability } from '@shared/voiceEngines';
import {
  EndpointDetector,
  type EndpointEvent,
  type EndpointOptions,
  DEFAULT_ENDPOINT_OPTIONS,
} from '@renderer/lib/voice/vad';
import { MIC_ERROR_HELP, MicError, openMic, type MicSession } from '@renderer/lib/voice/mic';
import {
  ModelHost,
  RecognitionSession,
  type RecognitionHandlers,
} from '@renderer/lib/voice/recognizer';
import { WhisperRecognitionSession } from '@renderer/lib/voice/whisperSession';
import { smoothTowards } from '@renderer/motion/math';
import type { EarconKind, VoiceHooks, VoiceReply } from '../controller';
import type { LiveLoop, LiveLoopHandlers } from '../live/loop';
import { liveEndedText, liveFailedText, liveUnavailableText } from '../live/words';
import { useAssistantStore, type AssistantSettings, type Notice } from '../store';
import {
  AzureRecognitionSession,
  AzureSpeaker,
  loadSpeechSdk,
  type Recognition,
  type SpeechSdk,
} from './azure';
import { Earcons } from './earcons';
import {
  BARGE_MONITOR_DEFAULTS,
  BargeMonitor,
  OWN_SOUND_TAIL_MS,
  switchable,
  type BargeDetectorLike,
} from './bargeMonitor';
import { PlayedReference, type PlayedSink } from './playedReference';
import {
  idleVoice,
  voiceStep,
  type VoiceEffect,
  type VoiceEvent,
  type VoiceNotice,
  type VoiceState,
} from './machine';
import { NaturalSpeaker } from './natural';
import { Speaker } from './tts';

export interface VoiceSystem {
  hooks: VoiceHooks;
  /** Smoothed mic level 0..1 for the orb and waveform. */
  levelRef: MutableRefObject<number>;
  toggleListening: () => void;
  /** Begins a conversation (the loop listens again after every answer, until it is ended), or ends the one that is on. */
  toggleConversation: () => void;
  dispose: () => void;
}

/** What listening for a voice over an answer needs of the page: the sound that is played, and a judge of it. */
export interface BargeSupport {
  /** What what is played is written to, and the monitor reads: nothing is kept past a few seconds. */
  ring: PlayedSink;
  /** A detector for the answer that is about to be said. */
  createDetector(): BargeDetectorLike;
}

export interface VoiceSystemDeps {
  bridge: Bridge<'assistant'>;
  /**
   * Sends a request, and answers with the words to say once its answer is whole (see `VoiceReply`). `superseded` says that the
   * loop has gone on since (a new request, a stop): the answer then acts on nothing.
   */
  submit: (text: string, superseded: () => boolean) => Promise<VoiceReply>;
  /** Gives the words that the user said to the question of a task, and says whether the task took them. */
  answer: (taskId: string, questionId: number, text: string) => Promise<boolean>;
  /** Closes a bar that the wake word opened and that heard no request; without it, the bar says that it heard nothing. */
  dismiss?: () => void;
  /** What a voice over the answer that is said is told from the answer by; none: nothing listens over an answer. */
  barge?: BargeSupport;
  /**
   * A live conversation (LV-02), when the page can hold one. It is a mode of this system: every way here to the microphone or to a
   * voice ends it or is refused while it is on.
   */
  live?: (handlers: LiveLoopHandlers) => LiveLoop;
}

/** The question of a task that the loop listens for the answer to. */
interface Question {
  taskId: string;
  questionId: number;
}

/** What the loop listens for, and the capture that it is for: only that capture is an answer. */
interface AnswerRoute extends Question {
  epoch: number;
}

/** What a start that waited for a download goes on with when it is done: the listening that was asked for, and the question that it was for. */
interface Restart {
  mode: 'one-shot' | 'conversation';
  question: Question | null;
}

/** What the bar says when the request for a download fails. */
const DOWNLOAD_FAILED =
  'The voice model could not be downloaded right now. Try again from Settings > Voice.';

/** What the bar says when the state of the voice model cannot be read, which a start needs to choose what hears the user. */
const STATUS_FAILED = 'Voice recognition did not answer just now. Try again, or type your request.';

/** What the bar says to a start of listening while the microphone is switched off (GU-01). */
const MICROPHONE_OFF = 'The microphone is off in Settings > Guardian.';

/**
 * What a stop that was said to the question of a task is sent as: the request itself, and not the words that were said. Other parts of the
 * assistant take some of the same words ("forget that" is a request of the memory when a list was shown), and the stop of the user is not
 * to be taken for anything else.
 */
const STOP_REQUEST = 'stop';

/** Whether Azure Speech may hear the user: it is the engine that was chosen, and the switch that lets what is heard go to it is on. */
function azureWanted(settings: AssistantSettings | null): boolean {
  return settings?.voice.sttEngine === 'azure' && settings.ai.useAzureSpeech;
}

/** Whether a pack is being downloaded, checked or unpacked: the bar has nothing to offer for it, only to wait for it. */
function packWorking(entry: SpeechPackState | undefined): boolean {
  return (
    entry?.state === 'downloading' || entry?.state === 'verifying' || entry?.state === 'extracting'
  );
}

/** Whether the bar still shows this question, which is what its button is on. */
function questionOpen(cards: readonly Card[], question: Question): boolean {
  return cards.some(
    (card) =>
      card.kind === 'task' &&
      card.task.id === question.taskId &&
      card.task.question !== undefined &&
      card.task.questionId === question.questionId,
  );
}

/**
 * Whether a question that words were heard for has closed since: the card of its task no longer shows it, or a bar that is shown holds no card of the task. A bar that was put away has let its cards go, which closes
 * nothing (a click away does not take back what was said).
 */
function questionClosed(cards: readonly Card[], shown: boolean, question: Question): boolean {
  return (
    !questionOpen(cards, question) &&
    (shown || cards.some((card) => card.kind === 'task' && card.task.id === question.taskId))
  );
}

/** Whether the bar shows the task as one that is not over: running, or paused. */
function taskGoesOn(cards: readonly Card[], taskId: string): boolean {
  return cards.some(
    (card) => card.kind === 'task' && card.task.id === taskId && !isTaskFinished(card.task.state),
  );
}

/** What the user said, as much of it as an answer may hold (the main process refuses more). */
function asAnswer(text: string): string {
  return text.slice(0, MAX_ANSWER_CHARS).trimEnd();
}

const PTT_SILENCE_MS = 2600;
/** The rate that a voice over an answer is judged at. How long a frame of the microphone is, what is assumed of the room and how much of a voice is kept are `BARGE_MONITOR_DEFAULTS`. */
const BARGE_RATE = 16_000;
/** The most that is kept of what the microphone hears while the recognizer for a voice over an answer is being chosen (3 s). */
const HANDOVER_FRAMES = 30;
/** What an answer may take to be said at the least, and for each character of it: a speech that is longer than this is given up. */
const SPEECH_BASE_MS = 15_000;
const SPEECH_PER_CHAR_MS = 150;
const UPGRADE_NOTICE_KEY = 'bk.voiceUpgrade11';

interface ListeningSession {
  mic: MicSession;
  recognition: Recognition | null;
  /** Which engine hears this utterance: Whisper only returns text once the utterance is over. */
  engine: 'whisper' | 'offline' | 'azure';
  detector: EndpointDetector;
  frame: number;
  lastFrame: number;
  source: AssistantShowEvent['source'];
  /** The epoch of the capture that this session hears: what the machine says of a capture is said with it. */
  epoch: number;
  /** A stop came while the utterance was being decoded: what the decode returns is not sent. */
  cancelled: boolean;
  /** Whether the words are the answer to a question: a task's, as the capture began, or a command's, as main says when the capture is read. */
  answers: { task: boolean; command: boolean };
}

/** The microphone that listens for a voice over the answer that is said, and then, for a moment, is the capture of what the voice says. */
interface Monitor {
  /** With one place for what it hears (see `switchable`): the judge first, then what keeps the voice while a recognizer is chosen, then the capture. */
  mic: MicSession;
  /** What the microphone heard since the voice began, and while the recognizer for it is chosen: the capture is given it first. */
  heard: Float32Array[];
  /** The judge of what the microphone hears: it is told of the sounds that the page plays itself. */
  watcher: BargeMonitor;
}

/** What hears an utterance, as `chooseEngine` chose it. */
interface Chosen {
  engine: ListeningSession['engine'];
  azure: { sdk: SpeechSdk; token: SpeechTokenResult } | null;
  status: VoiceModelState;
  fallbackNotice: string | null;
}

/** What the user is told when the machine ends a request. The microphone that could not be opened is told where it failed. */
const NOTICES: Record<Exclude<VoiceNotice, 'mic-failed'>, string> = {
  'nothing-heard': "I didn't hear anything. Try again, or type your request.",
  'look-at-screen': 'Please look at the screen.',
  'conversation-ended': 'The conversation is over.',
};

/** The level of a frame of the microphone: what its level meter reports of the same sound. */
function levelOf(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length);
}

function endpointOptionsFor(pushToTalk: boolean): EndpointOptions {
  return pushToTalk
    ? { ...DEFAULT_ENDPOINT_OPTIONS, silenceMs: PTT_SILENCE_MS }
    : DEFAULT_ENDPOINT_OPTIONS;
}

/**
 * The assistant's voice pipeline: microphone -> VAD + Vosk (offline) -> live transcript -> command,
 * and TTS / earcons on the way out. Only one listening session exists at a time and the microphone
 * (plus the edge glow) is released the moment it ends. What the loop is doing (asking for the microphone, listening, reading
 * the words, giving the answer) is the machine's (machine.ts): this code tells it what happened and does what it answers, and
 * what comes back for a capture that is over is dropped by its epoch.
 */
export function createVoiceSystem({
  bridge,
  submit,
  answer,
  dismiss,
  barge,
  live: makeLive,
}: VoiceSystemDeps): VoiceSystem {
  const store = useAssistantStore;
  const levelRef: MutableRefObject<number> = { current: 0 };
  const earcons = new Earcons();
  const speaker = new Speaker();
  const azureSpeaker = new AzureSpeaker();
  /** What listens over an answer, when the page gives it: the judge, and the sound that was played as the ring is given it. */
  const listening =
    barge === undefined ? undefined : { support: barge, played: new PlayedReference(barge.ring) };
  const naturalSpeaker = new NaturalSpeaker(
    bridge,
    listening === undefined
      ? {}
      : {
          // What is played, with the volume that it is played at: a voice over the answer is told from the answer by it.
          onPlayed: (samples, sampleRate, startMs, level) =>
            listening.played.add(samples, sampleRate, startMs, level),
        },
  );
  const models = new ModelHost();
  let active: ListeningSession | null = null;
  /** The microphone that listens over the answer that is said: one at most, and never with `active`. */
  let monitor: Monitor | null = null;
  /** Until when the room holds a sound that the page played itself (an earcon and what is left of it): the page clock, in milliseconds. */
  let ownSoundUntil = Number.NEGATIVE_INFINITY;
  let loop: VoiceState = idleVoice();
  /** The question of a task that the capture in `route.epoch` is for: what it hears is that answer, and no request. */
  let route: AnswerRoute | null = null;
  /** The start that the machine asked for (its pre-flight, and the opening of the microphone). */
  let starting: Promise<void> = Promise.resolve();
  /** What asked for the start that is under way: the hotkey, the button, the wake word. */
  let startedBy: AssistantShowEvent['source'] = 'api';
  /** A microphone that has opened and waits for the machine to say whether its capture is still the one that asked. */
  let arrived: MicSession | null = null;
  /** The microphones that are being asked for, each for a capture: one that is not wanted any more is let go of when the loop says so. */
  const openings = new Set<{ epoch: number; abort: AbortController }>();
  /** The words of the answer that the machine is about to ask to be played: it is only ever set while that answer is being told. */
  let said: string | null = null;
  /** Ends the speech of an answer that an engine never says to have finished. */
  let speechWatch: ReturnType<typeof setTimeout> | null = null;
  /** Wakes the machine at the end of the wait for the next request, or of the conversation: a hidden window runs no frame. */
  let tickTimer: ReturnType<typeof setTimeout> | null = null;
  /** Counts what ends or replaces speech: a reply still being prepared is then not spoken. */
  let speechEpoch = 0;
  /** Counts the captures that began (a start that the machine took): see `VoiceHooks.capturesBegun`. */
  let capturesBegun = 0;
  /**
   * The reply that is being said, or is on its way to be said (its sentences are being made, the voices are listed, its Azure token is
   * fetched). `withdraw` takes it back for good, because the settings no longer let it be said (`allowed`): it is not said, by any voice,
   * and the loop goes on as when a reply is over. `end` is what a stop calls: a reply that waits for its Azure token has no voice yet that
   * would end it, one that a voice has begun is ended by that voice when it is cancelled.
   */
  let saying: { end: () => void; withdraw: () => void; allowed: () => boolean } | null = null;
  let progressOff: (() => void) | null = null;

  // What the on-device speech engine has installed (downloaded packs); kept fresh by main.
  let speechState: SpeechState | null = null;
  const speechStateReady: Promise<void> = bridge
    .invoke('speech:status')
    .then((state) => {
      speechState = state;
    })
    .catch(() => undefined);
  const offSpeechState = bridge.on('speech:state', (state) => {
    speechState = state;
  });

  const availability = (voskReady: boolean, azureReady: boolean): EngineAvailability => {
    const settings = store.getState().settings;
    const state = speechState;
    return {
      packs: state ? SPEECH_PACK_IDS.filter((id) => state.packs[id].state === 'ready') : [],
      voskReady,
      azureSpeechConfigured: azureReady,
      elevenLabsConfigured:
        Boolean(settings?.keysSaved.elevenLabsKey) && Boolean(settings?.voice.elevenLabsVoiceId),
    };
  };

  /**
   * Loads the models in the background so the first sentence does not wait for them. Recognition
   * (the big model) is only warmed when the user is about to talk; the voice when a reply may follow.
   */
  const warmUp = (options: { listening: boolean }): void => {
    const settings = store.getState().settings;
    if (!settings || !speechState) return;
    const engines = resolveEngines(settings.voice, availability(false, false));
    const stt = options.listening && engines.stt === 'whisper';
    const tts = settings.voice.ttsEnabled && engines.tts === 'natural';
    if (stt || tts) void bridge.invoke('speech:preload', { stt, tts }).catch(() => undefined);
  };
  /** One-time hint for people who upgraded from 1.0 and still use the robotic voice. */
  const showUpgradeNotice = (): void => {
    const settings = store.getState().settings;
    if (
      !settings ||
      !(settings.voice.sttEngine === 'offline' && settings.voice.ttsEngine === 'system')
    ) {
      return;
    }
    try {
      if (localStorage.getItem(UPGRADE_NOTICE_KEY)) return;
      localStorage.setItem(UPGRADE_NOTICE_KEY, '1');
    } catch {
      return;
    }
    store.getState().setNotice({
      text: 'New: a natural voice and recognition that understands Indian English and Hindi.',
      actionLabel: 'Open Voice settings',
      onAction: () => void bridge.invoke('window:openSettings', { section: 'voice' }),
    });
  };

  const offShow = bridge.on('assistant:show', (event) => {
    void speechStateReady.then(() => {
      warmUp({ listening: event.listen });
      if (!event.listen) showUpgradeNotice();
    });
  });

  /** SDK + a short-lived token; null (never throws) when Azure Speech cannot be used right now. */
  const prepareAzure = async (): Promise<{ sdk: SpeechSdk; token: SpeechTokenResult } | null> => {
    try {
      const [token, sdk] = await Promise.all([bridge.invoke('ai:speechToken'), loadSpeechSdk()]);
      return token ? { sdk, token } : null;
    } catch {
      return null;
    }
  };

  const earconsEnabled = (): boolean => store.getState().settings?.voice.earcons ?? true;

  /**
   * A sound that the page plays itself (an earcon) is not in what the player says was played, so what listens over an answer cannot
   * tell it from a voice: over a quiet answer a chime is louder than the echo of the answer, and cut it. The judge is held while the
   * sound lasts and its echo does, and a monitor that is opened within that time begins held. See `BargeMonitor.holdUntil`.
   */
  const holdBargeUntil = (untilMs: number): void => {
    ownSoundUntil = Math.max(ownSoundUntil, untilMs);
    monitor?.watcher.holdUntil(untilMs);
  };

  const playEarcon = (kind: EarconKind): void => {
    // Timers and alarms must always be audible; UI earcons follow the setting.
    if (kind !== 'chime' && !earconsEnabled()) return;
    const seconds = earcons.play(kind);
    if (Number.isFinite(seconds) && seconds > 0) {
      holdBargeUntil(performance.now() + seconds * 1000 + OWN_SOUND_TAIL_MS);
    }
  };

  /**
   * What was scheduled to be played and what the ring holds of it are forgotten, when a speech ends: one that was cut leaves what
   * was scheduled and never played, which is no sound that the microphone can hear (the natural voice tells its end at once when
   * it is cut), and one that was said to its end has no use for them any more. A ring that fails is no trouble of this: the
   * monitor gives it up when it is asked for what was played.
   */
  const forgetPlayed = (): void => {
    try {
      listening?.played.clear();
    } catch {
      // See above.
    }
  };

  /** Ends the speech of every voice, also a reply that is still being prepared. */
  const cancelSpeech = (): void => {
    speechEpoch += 1;
    if (speechWatch !== null) clearTimeout(speechWatch);
    speechWatch = null;
    const ending = saying;
    saying = null;
    speaker.cancel();
    azureSpeaker.cancel();
    naturalSpeaker.cancel();
    ending?.end();
  };

  /** Whether the user switched the microphone off (GU-01): when they did, the bar says so, and nothing is to be begun. */
  const saidMicrophoneOff = (): boolean => {
    if (store.getState().settings?.voice.microphoneAllowed !== false) return false;
    store.getState().setNotice({ text: MICROPHONE_OFF, tone: 'warning' });
    return true;
  };

  const setNoticeForMicError = (error: MicError): void => {
    store.getState().setNotice({
      text: MIC_ERROR_HELP[error.kind],
      tone: 'error',
      ...(error.kind === 'denied'
        ? {
            actionLabel: 'Open settings',
            onAction: () => void bridge.invoke('os:openMicSettings'),
          }
        : {}),
    });
  };

  /**
   * What goes on when the download that a start waited for is over: the listening that was asked for, a request or a conversation as it
   * was asked for, and for the question that the user was answering if that is still open (what is said is that answer and no request,
   * as it was before the download), and for nothing when it is gone. A stop since the download was asked for (Esc, the bar closed)
   * leaves the microphone shut.
   */
  const resumeAfterDownload = (epoch: number, { mode, question }: Restart): void => {
    if (epoch !== loop.epoch) return;
    if (question === null) void startListening('api', mode);
    else if (questionOpen(store.getState().cards, question)) {
      void startListening('api', 'one-shot', question);
    }
  };

  /** What the bar says of the download of the small offline model: the offer of it, its progress, or its failure. */
  const modelNotice = (state: VoiceModelState, restart: Restart): Notice => {
    const downloading = state.state === 'downloading';
    const percent =
      state.totalBytes > 0 ? Math.round((state.receivedBytes / state.totalBytes) * 100) : 0;
    return {
      text: downloading
        ? `Downloading the voice model... ${percent}%`
        : state.state === 'error'
          ? `The voice model download failed. ${state.message ?? ''}`.trim()
          : 'Voice recognition needs a one-time 40 MB model download. It stays on your PC.',
      tone: state.state === 'error' ? 'error' : 'info',
      ...(downloading
        ? {}
        : {
            actionLabel: state.state === 'error' ? 'Retry' : 'Download',
            onAction: () => void startModelDownload(restart),
          }),
    };
  };

  /**
   * A download that a start waited for, from the button that offered it to its end. It ends once, whether what says that it is done is
   * an event or the answer to its request (what is installed already is answered as done, and no event comes), and the capture that
   * waited goes on if it is still the one that did (`resumeAfterDownload`). A newer download takes its place: the older one is given up.
   * What it shows is its own: once another notice is on the bar (a microphone that failed, a newer offer), whatever this download does
   * later, as a stop does not end it, leaves that notice as it is.
   */
  const followDownload = async <State>(
    restart: Restart,
    download: {
      /** Tells `onState` of each state that the main process sends of this download; what it returns stops that. */
      follow: (onState: (state: State) => void) => () => void;
      /** Asks for the download; its answer is one more state of it. */
      ask: () => Promise<State>;
      done: (state: State) => boolean;
      notice: (state: State) => Notice;
    },
  ): Promise<void> => {
    progressOff?.();
    const epoch = loop.epoch;
    // The notice that the button belongs to is the first that this download writes over.
    let own = store.getState().notice;
    const put = (notice: Notice | null): void => {
      if (store.getState().notice !== own) return;
      store.getState().setNotice(notice);
      own = notice;
    };
    let over = false;
    let unfollow: () => void = () => undefined;
    const end = (): void => {
      over = true;
      unfollow();
      if (progressOff === end) progressOff = null;
    };
    const settle = (state: State): void => {
      if (over) return;
      if (!download.done(state)) {
        put(download.notice(state));
        return;
      }
      end();
      put(null);
      resumeAfterDownload(epoch, restart);
    };
    unfollow = download.follow(settle);
    progressOff = end;
    let answer: State;
    try {
      answer = await download.ask();
    } catch {
      // The user is told that the download could not be asked for: it is not followed any more, or a later state of the same channel (a
      // download that Settings began, a pack that is installed) would clear that notice, and a ready one would open the microphone for a
      // capture that the user was told had failed.
      if (!over) {
        end();
        put({ text: DOWNLOAD_FAILED, tone: 'error' });
      }
      return;
    }
    settle(answer);
  };

  /** The download of the small offline model, followed from the answer to `ask`: to the request for it, or to the request for its state. */
  const followModelDownload = (
    restart: Restart,
    ask: () => Promise<VoiceModelState>,
  ): Promise<void> =>
    followDownload<VoiceModelState>(restart, {
      follow: (onState) => bridge.on('voice:modelProgress', onState),
      ask,
      done: (state) => state.state === 'ready',
      notice: (state) => modelNotice(state, restart),
    });

  const startModelDownload = (restart: Restart): Promise<void> =>
    followModelDownload(restart, () => bridge.invoke('voice:modelEnsure'));

  const whisperPack = () =>
    whisperPackFor(store.getState().settings?.voice.whisperModel ?? 'small');

  /** What the bar says of the download of the speech pack: the offer of it, its progress, or its failure. */
  const speechNotice = (state: SpeechState | null, restart: Restart): Notice => {
    const entry = state?.packs[whisperPack()];
    const downloading = packWorking(entry);
    const percent =
      entry && entry.totalBytes > 0
        ? Math.round((entry.receivedBytes / entry.totalBytes) * 100)
        : 0;
    const failed = entry?.state === 'error';
    return {
      text: downloading
        ? `Downloading the voice recognition model... ${percent}%`
        : failed
          ? `The voice model download failed. ${entry?.message ?? ''}`.trim()
          : 'Voice recognition needs a one-time download (about 375 MB). It runs on this PC and understands Indian English and Hindi. A smaller offline model is available in Settings > Voice.',
      tone: failed ? 'error' : 'info',
      ...(downloading
        ? {}
        : {
            actionLabel: failed ? 'Retry' : 'Download',
            onAction: () => void startSpeechDownload(restart),
          }),
    };
  };

  /** The download of the speech pack, followed from the answer to `ask`: to the request for it, or to the request for the state of the packs. */
  const followSpeechDownload = (
    restart: Restart,
    ask: (pack: SpeechPackId) => Promise<SpeechState>,
  ): Promise<void> => {
    const pack = whisperPack();
    return followDownload<SpeechState>(restart, {
      follow: (onState) => bridge.on('speech:state', onState),
      ask: async () => {
        const state = await ask(pack);
        // A pack that is installed already is answered as ready and no event says so: what is known of the packs has to know it
        // before the capture goes on.
        if (state.packs[pack].state === 'ready') speechState = state;
        return state;
      },
      done: (state) => state.packs[pack].state === 'ready',
      notice: (state) => speechNotice(state, restart),
    });
  };

  const startSpeechDownload = (restart: Restart): Promise<void> =>
    followSpeechDownload(restart, (pack) => bridge.invoke('speech:ensurePack', { pack }));

  /** Nothing is heard and nothing is read: the bar is quiet again. */
  const quiet = (): void => {
    const state = store.getState();
    state.setOrb('idle');
    state.setTranscript({ partial: '', final: '' });
  };

  /** The words that are being read are not waited for any more: the request is taken back, and it is not sent. */
  const abandon = (): void => {
    const session = active;
    if (!session) return;
    session.cancelled = true;
    // The recognizer hears nothing more; the next start does not wait for the decode that goes on.
    session.recognition?.close();
    active = null;
    quiet();
  };

  /** A capture that is over and is not read: what hears it is let go of, and the bar is quiet again. */
  const drop = (session: ListeningSession): void => {
    session.recognition?.close();
    if (active === session) active = null;
    models.scheduleRelease();
    quiet();
  };

  /** Whether a command of main asked a question whose answer is welcome; false when that cannot be told. */
  const commandAwaits = async (): Promise<boolean> => {
    try {
      return (await bridge.invoke('assistant:awaitsAnswer')) === true;
    } catch {
      return false;
    }
  };

  /** What a recognizer made of the utterance of a capture that is over: that is the request, unless a stop came first. */
  const decode = async (session: ListeningSession): Promise<void> => {
    // Whisper decodes the finished recording: show the "thinking" orb while it does.
    if (session.engine === 'whisper') store.getState().setOrb('thinking');
    // Asked of main before the recognizer is (main answers this at once, so its answer is back before the words are), and waited for after, as the recognizer is told to finish at once.
    const asked = session.answers.task
      ? Promise.resolve()
      : commandAwaits().then((asks) => {
          session.answers.command = asks;
        });
    const heard = session.recognition ? await session.recognition.finish() : '';
    await asked;
    session.recognition?.close();
    // A session that was abandoned during the decode is no longer the active one: the next may be.
    if (active === session) active = null;
    models.scheduleRelease();
    if (session.cancelled) return;
    // Noise and the lines of videos are no request; the answer to a question is judged by the recognizer itself.
    const answering = (route !== null && route.epoch === session.epoch) || session.answers.command;
    const text = !answering && isJunkRequest(heard) ? '' : heard;
    if (text.trim().length > 0) store.getState().setTranscript({ partial: '', final: text });
    dispatch({ type: 'heard', epoch: session.epoch, text });
  };

  /** The microphone is let go of and the glow goes out; what was heard is then read, or dropped. */
  const closeCapture = (): void => {
    // The microphone that listens over an answer is the only one that is open then, and it has no recognizer to read.
    if (monitor !== null) {
      stopMonitor();
      return;
    }
    const session = active;
    if (!session) return;
    cancelAnimationFrame(session.frame);
    session.mic.stop();
    levelRef.current = 0;
    store.getState().setListening(false);
    void bridge.invoke('glow:set', { active: false }).catch(() => undefined);
    void bridge.invoke('voice:micActive', { active: false }).catch(() => undefined);
    playEarcon('stop');
    if (loop.turn === 'recognizing') void decode(session);
    else drop(session);
  };

  /** The request goes to the assistant; when it is answered the loop says the answer, or goes on to what comes after it. */
  const send = async (epoch: number, text: string): Promise<void> => {
    let speech: string | null = null;
    try {
      speech = (await submit(text, () => loop.epoch !== epoch)).speech;
    } catch {
      // What went wrong is shown in the bar: the request is over.
    }
    // Nothing is said of an answer with no words in it: there would be no end of it to wait for.
    const words = speech?.trim() ? speech : null;
    // The words are for the `speak` that this answer leads to, if the machine still wants them: after a stop it does not.
    said = words;
    try {
      // Whether the answer is listened over is looked at again for each answer: the switch turned on in the middle of a conversation
      // is for the next answer, and not for the next conversation. (A microphone that failed is not undone by it: see the machine.)
      if (words !== null && bargeWanted()) dispatch({ type: 'bargeAllowed', epoch });
      dispatch({ type: 'answered', epoch, spoken: words !== null, now: Date.now() });
    } finally {
      said = null;
    }
  };

  /** The words go to the question that the capture was for, and the loop is over: there is nothing to say of them. */
  const reply = async (epoch: number, text: string, to: Question): Promise<void> => {
    try {
      await answer(to.taskId, to.questionId, asAnswer(text));
    } catch {
      // What went wrong is shown in the bar: the answer is over.
    }
    // A stop, or a capture of its own, that came while the answer was on its way owns the orb now.
    if (loop.epoch === epoch) store.getState().setOrb('idle');
    dispatch({ type: 'answered', epoch, spoken: false, now: Date.now() });
  };

  /**
   * The words of a capture that was asked for as the answer to a question: a stop is sent as the request that it is, and any other words are the answer. Which they are is asked of the
   * main process. When it cannot be told (the call failed) the words are sent as a request, as every other spoken request is: a stop is never given to a task as its answer on a guess, and
   * the question stays open in its card for the answer to be given again.
   */
  const routeAnswer = async (epoch: number, text: string, to: Question): Promise<void> => {
    let stop: boolean | null;
    try {
      stop = await bridge.invoke('assistant:readsAsStop', { text });
    } catch {
      stop = null;
    }
    // A stop, or a capture of its own, that came while the words were being classified withdrew them: what was said to a capture that is over is no one's, and is neither sent nor given to the question (an old
    // answer would advance a task, and an old stop would cancel newer work).
    if (loop.epoch !== epoch) return;
    // So did the question if it closed meanwhile, which `offCards` does not see: the route was let go of when the words were handed here. A stop is not only for the question: while its task goes on, it is still sent.
    const { cards, visible } = store.getState();
    if (questionClosed(cards, visible, to) && !(stop === true && taskGoesOn(cards, to.taskId))) {
      quiet();
      dispatch({ type: 'answered', epoch, spoken: false, now: Date.now() });
      return;
    }
    if (stop === false) await reply(epoch, text, to);
    else await send(epoch, stop === true ? STOP_REQUEST : text);
  };

  /**
   * Says the words of an answer, and tells the machine when they have been said. A speech that was cut is not an answer that was
   * said: whatever cut it (a stop, a newer reply) says what happens next. An engine that never says that it is done is given up
   * after a time, so that the loop is not held for ever.
   */
  const sayAnswer = (epoch: number, text: string): void => {
    let over = false;
    const end = (cut: boolean): void => {
      if (over) return;
      over = true;
      if (speechWatch !== null) clearTimeout(speechWatch);
      speechWatch = null;
      if (!cut) dispatch({ type: 'spoken', epoch, now: Date.now() });
    };
    // A voice that gives no sound to tell a voice over it from (the Windows voice, Azure) is no voice to listen over: the machine is
    // told, and the answer is said as it always was.
    speakAloud(text, end, () => dispatch({ type: 'monitorLost', epoch }));
    if (over) return;
    speechWatch = setTimeout(
      () => {
        speechWatch = null;
        end(false);
        cancelSpeech();
      },
      SPEECH_BASE_MS + SPEECH_PER_CHAR_MS * text.length,
    );
  };

  /** What the machine answered. */
  const perform = (effect: VoiceEffect): void => {
    switch (effect.type) {
      case 'openMic':
        starting = begin(effect.epoch, startedBy);
        return;
      case 'openMonitor':
        // The answer may have been said, or the voice given up, by the time that this is performed (it is asked for together with
        // the speech, which can end at once): then there is nothing to listen over.
        if (listening !== undefined && effect.epoch === loop.epoch && loop.capture === 'opening') {
          // The switch is read again for each answer: turned off in the middle of a conversation, nothing listens over the next one.
          if (bargeWanted()) void beginMonitor(effect.epoch, listening);
          else dispatch({ type: 'monitorLost', epoch: effect.epoch });
        }
        return;
      case 'listenOnMonitor':
        void takeOverMonitor(effect.epoch);
        return;
      case 'closeMic':
        closeCapture();
        return;
      case 'releaseLateMic':
        arrived?.stop();
        arrived = null;
        return;
      case 'cancelRecognition':
        abandon();
        return;
      case 'submit': {
        // The capture that was asked for as the answer to a question is heard once: its words are that answer, whatever they say, but a
        // complete request to stop. That is no answer: it is the stop of the user, and goes where every spoken stop goes, as a request, so
        // that the stop command runs and cancels what is running. The question stays open in its card. It is sent as the request "stop" and
        // not as the words that were said: the memory takes some of them ("forget that") before the commands. Whether the words are a stop
        // is asked of the main process, which asks the commands (`assistant:readsAsStop`): a word that they read as a stop by its sound is
        // one here too, however it is spelled. A route is only ever for the capture that is current (`dispatch` drops it when the epoch
        // moves), as these words are.
        const to = route;
        if (to !== null) setRoute(null);
        if (to === null) void send(effect.epoch, effect.text);
        else void routeAnswer(effect.epoch, effect.text, to);
        return;
      }
      case 'stopSpeaking':
        cancelSpeech();
        return;
      case 'speak': {
        const words = said;
        said = null;
        sayAnswer(effect.epoch, words ?? '');
        return;
      }
      case 'notice':
        // A microphone that could not be opened is told, in words of its own, where it failed.
        if (effect.kind === 'mic-failed') return;
        quiet();
        // The wake word opened the bar and nothing was asked (a sound that was not it, or a television): the bar goes away again.
        if (effect.kind === 'nothing-heard' && startedBy === 'wake' && dismiss) {
          dismiss();
          return;
        }
        store.getState().setNotice({ text: NOTICES[effect.kind] });
        return;
    }
  };

  /** Says whom the next capture is for, and tells the bar. */
  const setRoute = (next: AnswerRoute | null): void => {
    route = next;
    const shown = store.getState().answering;
    if (
      next === null
        ? shown !== null
        : shown?.taskId !== next.taskId || shown.questionId !== next.questionId
    ) {
      store
        .getState()
        .setAnswering(next === null ? null : { taskId: next.taskId, questionId: next.questionId });
    }
  };

  const dispatch = (event: VoiceEvent): void => {
    const step = voiceStep(loop, event);
    loop = step.state;
    // A microphone that is being asked for a capture that is over (a stop, a capture of its own, the voice over an answer given up) is
    // let go of now, whatever it is waiting for, and not when it arrives.
    for (const attempt of openings) {
      if (attempt.epoch !== loop.epoch || loop.capture !== 'opening') attempt.abort.abort();
    }
    // A stop or a capture of its own moves the epoch: what was asked for with the one before is not for the next. A capture that
    // came to nothing (nobody spoke, nothing was made out of what was said, the microphone failed) ends the loop with the same
    // epoch, and is over as well: the question may be answered by voice again.
    if (route !== null && (route.epoch !== loop.epoch || loop.mode === 'idle')) setRoute(null);
    const conversing = loop.mode === 'conversation';
    if (store.getState().conversation !== conversing) store.getState().setConversation(conversing);
    for (const effect of step.effects) perform(effect);
    armTick();
  };

  /** The machine is woken when the wait for the next request or the conversation runs out while the microphone is open. */
  const armTick = (): void => {
    if (tickTimer !== null) clearTimeout(tickTimer);
    tickTimer = null;
    if (loop.capture === 'closed') return;
    const deadlines = [loop.followUpUntil, loop.endsAt].filter((at): at is number => at !== null);
    if (deadlines.length === 0) return;
    const wait = Math.max(0, Math.min(...deadlines) - Date.now());
    tickTimer = setTimeout(() => {
      tickTimer = null;
      dispatch({ type: 'tick', now: Date.now() });
    }, wait);
  };

  /** The end of what the user says (or the press that ends it): what was heard is read, and becomes the request. */
  const endCapture = (): void => {
    if (loop.capture !== 'listening') return;
    const session = active;
    if (!session) {
      // A voice cut an answer and the recognizer is still being chosen: the microphone is open and shown as open, and nothing hears
      // it yet, so there is no utterance to end. A press that ends the capture ends the whole of it, and nothing is read afterwards.
      if (monitor !== null) dispatch({ type: 'stop' });
      return;
    }
    if (loop.epoch !== session.epoch) return;
    dispatch({
      type: 'captureEnded',
      epoch: session.epoch,
      hadSpeech: session.engine !== 'whisper' || session.detector.hasSpeech,
    });
  };

  /**
   * What hears the capture of this epoch: Azure Speech when the user chose it and it can issue a token; otherwise Whisper or the
   * small offline model, whichever is installed (see resolveEngines). Null when nothing can be chosen: a stop (or a newer request)
   * came while it was asked, and what comes is dropped; or nothing is installed, or the state of the models cannot be read, which
   * the user is told and the machine is told to have failed. At every wait a stop may have moved the epoch.
   */
  const chooseEngine = async (epoch: number): Promise<Chosen | null> => {
    const wantsAzure = azureWanted(store.getState().settings);
    const prepared = wantsAzure ? await prepareAzure() : null;

    await speechStateReady;
    // A stop that came while the start waited (Esc, the bar closing, dictation taking the
    // microphone) ends it.
    if (loop.epoch !== epoch) return null;
    let status: VoiceModelState;
    try {
      status = await bridge.invoke('voice:modelStatus');
    } catch {
      // Not answered: the capture is over, and the next press makes a new one. Left alone, the machine waits for a microphone that is never
      // asked for, and takes every press for one on a capture that is under way. What comes after a stop or a newer capture is nobody's.
      if (loop.epoch !== epoch) return null;
      store.getState().setNotice({ text: STATUS_FAILED, tone: 'error' });
      dispatch({ type: 'micFailed', epoch });
      return null;
    }
    if (loop.epoch !== epoch) return null;
    // The switch of Azure Speech can be turned off while the token and the state of the models are asked for: what the settings say
    // now is what counts, and nothing that is heard goes to a service that the user has just turned off.
    const settings = store.getState().settings;
    const azure = prepared !== null && azureWanted(settings) ? prepared : null;
    const fallbackNotice =
      wantsAzure && azure === null && azureWanted(settings)
        ? 'Azure Speech is not reachable, so I used on-device recognition.'
        : null;
    const engines = settings
      ? resolveEngines(settings.voice, availability(status.state === 'ready', azure !== null))
      : null;
    const engine: ListeningSession['engine'] | null =
      engines?.stt === 'azure' && azure
        ? 'azure'
        : engines?.stt === 'whisper'
          ? 'whisper'
          : status.state === 'ready' && status.modelUrl
            ? 'offline'
            : null;

    if (engine === null) {
      // Nothing is installed yet: offer the recommended download (or the legacy small model).
      // The user may have asked for this to answer the question of a task, or for a conversation: it is what the download goes on for.
      const restart: Restart = {
        mode: loop.mode === 'conversation' ? 'conversation' : 'one-shot',
        question:
          route !== null && route.epoch === epoch
            ? { taskId: route.taskId, questionId: route.questionId }
            : null,
      };
      const offline = settings?.voice.sttEngine === 'offline';
      store
        .getState()
        .setNotice(offline ? modelNotice(status, restart) : speechNotice(speechState, restart));
      dispatch({ type: 'micFailed', epoch });
      // A download that is under way already (the user began it in Settings) is what this capture waits for: it goes on when that one is
      // over, and the bar shows its progress meanwhile. Only the state of the download is asked for: one that was cancelled meanwhile is
      // not begun again for the user.
      if (offline && status.state === 'downloading') {
        void followModelDownload(restart, () => bridge.invoke('voice:modelStatus'));
      } else if (!offline && packWorking(speechState?.packs[whisperPack()])) {
        void followSpeechDownload(restart, () => bridge.invoke('speech:status'));
      }
      return null;
    }
    if (engine === 'whisper') warmUp({ listening: true });
    return { engine, azure, status, fallbackNotice };
  };

  /**
   * Asks for the microphone of the capture of this epoch: null when that capture is over already (a stop came before it was asked for).
   * A capture that is over while the microphone is being opened gives the attempt up (see `dispatch`): what is held is let go of at
   * once, whatever is waited for in the page (the permission, its audio), and the attempt ends with an error that nobody is told of.
   */
  const openFor = async (epoch: number): Promise<MicSession | null> => {
    if (loop.epoch !== epoch || loop.capture !== 'opening') return null;
    const attempt = { epoch, abort: new AbortController() };
    openings.add(attempt);
    try {
      return await openMic(store.getState().settings?.voice.micDeviceId ?? 'default', {
        signal: attempt.abort.signal,
      });
    } finally {
      openings.delete(attempt);
    }
  };

  /**
   * The start that the machine asked for: the engine is chosen, the microphone is opened, and a listening session is made for
   * it. At every wait a stop (or a new request) may have moved the epoch: the capture is over then, and what comes is dropped.
   */
  const begin = async (epoch: number, source: AssistantShowEvent['source']): Promise<void> => {
    cancelSpeech();
    // A follow-up of a conversation whose microphone was switched off since (the permission would refuse it, and say less).
    if (saidMicrophoneOff()) {
      dispatch({ type: 'micFailed', epoch });
      return;
    }
    store.getState().setNotice(null);
    const chosen = await chooseEngine(epoch);
    if (chosen === null) return;

    let mic: MicSession | null;
    try {
      mic = await openFor(epoch);
    } catch (error) {
      if (loop.epoch !== epoch) return;
      playEarcon('error');
      setNoticeForMicError(
        error instanceof MicError ? error : new MicError('unknown', String(error)),
      );
      dispatch({ type: 'micFailed', epoch });
      return;
    }
    // Given up while the microphone was opening (a stop, a capture of its own): it was let go of at once, and nothing is turned on.
    if (mic === null) return;
    // The machine says whether this capture is still the one that asked for the microphone: if it is not (a stop came as it arrived),
    // the microphone is let go of at once and nothing is turned on.
    arrived = mic;
    dispatch({ type: 'micOpened', epoch });
    if (arrived === null) return;
    arrived = null;
    listenOn(mic, epoch, source, chosen, null);
  };

  /**
   * The microphone is open for this capture and what hears it is chosen: the listening session is made and the bar shows it.
   * `heard` is what a microphone that was open already gave before there was a recognizer to give it to (the start of a voice that
   * cut an answer): it goes to the recognizer first, and nothing tells the start by a sound, as the user is speaking already. Null
   * for a start of its own.
   */
  const listenOn = (
    mic: MicSession,
    epoch: number,
    source: AssistantShowEvent['source'],
    chosen: Chosen,
    heard: readonly Float32Array[] | null,
  ): void => {
    const { engine, azure, status, fallbackNotice } = chosen;
    // The switch of Azure Speech can be turned off while the microphone is being opened: nothing that it hears goes to the service then,
    // and the capture is over.
    if (engine === 'azure' && !azureWanted(store.getState().settings)) {
      mic.stop();
      dispatch({ type: 'stop' });
      return;
    }
    const pushToTalk = store.getState().settings?.voice.pushToTalk ?? false;
    const detector = new EndpointDetector(endpointOptionsFor(pushToTalk));
    // What a recognizer says is for the session that made it, while that session is the one that listens or decodes: after a
    // stop (which frees `active`), or once the session was sent or the next one has begun, it is nobody's and must not write
    // over what the bar shows now.
    let owner: ListeningSession | null = null;
    const speaksForTheBar = (): boolean => owner === null || active === owner;
    const handlers: RecognitionHandlers = {
      onText: (text) => {
        if (speaksForTheBar()) store.getState().setTranscript({ partial: text, final: '' });
      },
      onError: (message) => {
        if (!speaksForTheBar()) return;
        store
          .getState()
          .setNotice({ text: `Speech recognition problem: ${message}`, tone: 'error' });
      },
    };
    let recognition: Recognition;
    // What is said for the question of a task or of a command is an answer: a short one ("okay") is not taken for noise.
    const answers = { task: route !== null && route.epoch === epoch, command: false };
    try {
      if (engine === 'azure' && azure) {
        recognition = new AzureRecognitionSession(azure.sdk, azure.token, handlers);
      } else if (engine === 'whisper') {
        recognition = new WhisperRecognitionSession(
          (samples) => bridge.invoke('speech:transcribe', { samples }),
          handlers,
          () => detector.speechDurationMs / 1000,
          {
            get answering(): boolean {
              return answers.task || answers.command;
            },
          },
        );
      } else {
        recognition = new RecognitionSession(models, status.modelUrl ?? '', handlers);
      }
    } catch (error) {
      // No session will own the microphone: it must not stay open.
      mic.stop();
      dispatch({ type: 'micFailed', epoch });
      throw error;
    }
    // What the microphone gave before there was a recognizer to give it to is heard first, and by the end of the utterance as well: a
    // voice that cut an answer and stops soon after has been speaking all along, and it is what the wait for the next request and the
    // end of the utterance are about. What that finds is told by the first frame, once the microphone is the capture's.
    const replayed: EndpointEvent[] = [];
    for (const frame of heard ?? []) {
      recognition.feed(frame, mic.sampleRate);
      const event = detector.push(levelOf(frame), (frame.length / mic.sampleRate) * 1000);
      if (event !== 'none') replayed.push(event);
    }
    mic.onSamples((samples, rate) => recognition.feed(samples, rate));

    const session: ListeningSession = {
      mic,
      recognition,
      engine,
      detector,
      frame: 0,
      lastFrame: performance.now(),
      source,
      epoch,
      cancelled: false,
      answers,
    };
    active = session;
    owner = session;

    const next = store.getState();
    next.setListening(true);
    next.setOrb('listening');
    next.setTranscript({ partial: '', final: '' });
    if (fallbackNotice) next.setNotice({ text: fallbackNotice });
    if (heard === null) playEarcon('start');
    void bridge.invoke('glow:set', { active: true }).catch(() => undefined);
    void bridge.invoke('voice:micActive', { active: true }).catch(() => undefined);

    /** What the end of the utterance says: whether the capture is over. */
    const onEndpoint = (event: EndpointEvent): boolean => {
      // The wait for the next request is for the start of what the user says, not for the end of it.
      if (event === 'speech-start') dispatch({ type: 'speechStarted', epoch });
      if (event === 'speech-end' || event === 'max-duration' || event === 'no-speech') {
        endCapture();
        return true;
      }
      return false;
    };

    const tick = (now: number): void => {
      if (active !== session || loop.capture !== 'listening' || loop.epoch !== epoch) return;
      if (replayed.splice(0).some(onEndpoint)) return;
      const dtMs = Math.min(100, now - session.lastFrame);
      session.lastFrame = now;
      const rms = session.mic.readLevel();
      // Speech sits around 0.02-0.2 RMS; scale so normal speaking moves the orb well.
      levelRef.current = smoothTowards(
        levelRef.current,
        Math.min(1, rms * 6),
        dtMs / 1000,
        0.04,
        0.2,
      );
      if (onEndpoint(session.detector.push(rms, dtMs))) return;
      session.frame = requestAnimationFrame(tick);
    };
    session.frame = requestAnimationFrame(tick);
  };

  /** The microphone that listened over an answer is let go of, and the indicator goes out. */
  const stopMonitor = (): void => {
    const held = monitor;
    if (held === null) return;
    monitor = null;
    held.mic.stop();
    const state = store.getState();
    state.setListening(false);
    // The orb shows the speech while it lasts; once it is over, nothing shows it.
    if (!state.speaking) state.setOrb('idle');
    void bridge.invoke('glow:set', { active: false }).catch(() => undefined);
    void bridge.invoke('voice:micActive', { active: false }).catch(() => undefined);
  };

  /**
   * Opens the microphone that listens for a voice over the answer that is said, and shows that it is open (the glow, the indicator of
   * the bar and of the main process), with no sound, as it is not the start of anything. It is the machine's to ask for and to
   * give up: a microphone that does not open, or a judge that cannot be made, is no loss, and the answer is said as it always was.
   */
  const beginMonitor = async (
    epoch: number,
    heardBy: NonNullable<typeof listening>,
  ): Promise<void> => {
    let opened: MicSession | null;
    try {
      opened = await openFor(epoch);
    } catch {
      // Nothing was asked of the user, and nothing is told: the next capture asks for the microphone itself.
      dispatch({ type: 'micFailed', epoch });
      return;
    }
    // Given up while it was opening (the answer was stopped, or said to its end): it was let go of at once.
    if (opened === null) return;
    arrived = opened;
    dispatch({ type: 'micOpened', epoch });
    if (arrived === null) return;
    arrived = null;

    // The judge hears 16 kHz: a microphone that could not be had at that rate (the device has none) is no one to listen over an answer.
    if (opened.sampleRate !== BARGE_RATE) {
      opened.stop();
      dispatch({ type: 'monitorFailed', epoch });
      return;
    }
    const mic = switchable(opened);
    const heard: Float32Array[] = [];
    let watcher: BargeMonitor;
    try {
      watcher = new BargeMonitor({
        ...BARGE_MONITOR_DEFAULTS,
        detector: heardBy.support.createDetector(),
        ring: heardBy.played,
        now: () => performance.now(),
        onCut: (frames) => {
          heard.push(...frames);
          dispatch({ type: 'barge', epoch, now: Date.now() });
        },
        onLost: () => dispatch({ type: 'monitorFailed', epoch }),
      });
    } catch {
      // The judge cannot be made: the microphone is let go of at once and the machine is told.
      opened.stop();
      dispatch({ type: 'monitorFailed', epoch });
      return;
    }
    monitor = { mic, heard, watcher };
    // A sound of the page's own that is still in the room when the microphone opens is not a voice either.
    watcher.holdUntil(ownSoundUntil);
    mic.onSamples((samples, _rate, ageMs) => watcher.feed(samples, ageMs));
    // The bar shows a microphone that listens: with no words, and not the ones of the request that is being answered.
    store.getState().setTranscript({ partial: '', final: '' });
    store.getState().setListening(true);
    void bridge.invoke('glow:set', { active: true }).catch(() => undefined);
    void bridge.invoke('voice:micActive', { active: true }).catch(() => undefined);
  };

  /**
   * A voice cut the answer: the microphone that heard it goes on as the capture of what it says. What it heard since the voice began
   * is given to the recognizer first, and what it hears while the recognizer is chosen is kept for it.
   */
  const takeOverMonitor = async (epoch: number): Promise<void> => {
    const held = monitor;
    if (held === null) return;
    store.getState().setOrb('listening');
    held.mic.onSamples((samples) => {
      if (held.heard.length < HANDOVER_FRAMES) held.heard.push(samples.slice());
    });
    const chosen = await chooseEngine(epoch);
    // A stop came meanwhile (it let go of the microphone), or nothing can hear the voice (the machine was told, and it did).
    if (chosen === null || monitor !== held) return;
    try {
      listenOn(held.mic, epoch, startedBy, chosen, held.heard);
    } catch {
      // `listenOn` told the machine that the capture failed, which let go of the microphone.
      return;
    }
    monitor = null;
  };

  /**
   * Whether a voice over the answer that is said cuts it: the user turned it on, and the voice that is chosen is the natural one.
   * Asked before the microphone is opened for each answer, and whenever the settings change: the switch can be turned off, or
   * the voice changed, in the middle of a conversation (an open microphone is let go of at once, and the next answers are not
   * listened over). A natural voice that is not ready and is stood in for by the voice of Windows gives no sound to tell a voice
   * by: it says so when it speaks, before the microphone is asked for, and the machine gives the listening up (`monitorLost`);
   * a voice that is switched off says nothing, and the answer is over at once.
   */
  const bargeWanted = (): boolean => {
    const voice = store.getState().settings?.voice;
    return (
      listening !== undefined &&
      voice?.microphoneAllowed === true &&
      voice.bargeIn === true &&
      bargeInAvailable(voice)
    );
  };

  // Turned off, or the voice changed to one that cannot be listened over, while the microphone listens over an answer: nothing
  // that was asked for by the user stays open. The machine ignores the word when no microphone listens over an answer.
  const unwatchSettings = store.subscribe((state, before) => {
    // The reply that is being said, or is on its way to be said, is taken back when the settings no longer let it be said: read-aloud is
    // turned off, or, while the reply waits for its Azure token, Azure's is no longer the voice that may be used (another voice is chosen,
    // the switch of Azure Speech is off, or its key is gone). What the reply waits for (its sentences, the voices, the token) does not
    // bring it back, not even when the settings are as they were by then.
    if (state.settings !== before.settings && saying !== null && !saying.allowed()) {
      saying.withdraw();
    }
    // Azure Speech no longer wanted while it hears a capture, or reads the words of one: nothing more of the microphone goes to it, and
    // what it holds is given up, as in any stop. The switch of Azure Speech is also the one of Azure's voice, so it can stay on when the
    // user changes the recognition to another engine: that is no consent either.
    if (
      state.settings !== before.settings &&
      active?.engine === 'azure' &&
      !azureWanted(state.settings)
    ) {
      dispatch({ type: 'stop' });
    }
    // The microphone was switched off (Settings > Guardian): a capture of what the user says, being opened or heard, is given up, as in any stop. What listens over an
    // answer is let go of below (`bargeWanted`), and the answer goes on. A start while it is off is refused before it begins (`saidMicrophoneOff`).
    if (
      state.settings?.voice.microphoneAllowed === false &&
      loop.turn !== 'speaking' &&
      (loop.capture === 'opening' || loop.capture === 'listening')
    ) {
      dispatch({ type: 'stop' });
    }
    if (state.settings?.voice === before.settings?.voice || loop.barge === 'off') return;
    if (!bargeWanted()) dispatch({ type: 'monitorLost', epoch: loop.epoch });
  });

  /** Asks to listen: the machine says whether that is a start, and the microphone is opened if it is. */
  const startListening = async (
    source: AssistantShowEvent['source'],
    mode: 'one-shot' | 'conversation' = 'one-shot',
    answering: Question | null = null,
  ): Promise<void> => {
    // A live conversation has the microphone: a start that comes late (a download that finished, an old button) opens none.
    if (liveActive()) return;
    // Switched off in Settings > Guardian: said, and nothing is begun (what is being said goes on).
    if (saidMicrophoneOff()) return;
    startedBy = source;
    starting = Promise.resolve();
    const before = loop.epoch;
    dispatch({
      type: 'activate',
      mode,
      now: Date.now(),
      ...(mode === 'conversation' && listening !== undefined ? { barge: true } : {}),
    });
    if (loop.epoch !== before) capturesBegun += 1;
    // Only a capture that begins is for the question: a press that the loop did not take (it is busy, or a question of Guardian
    // is open) leaves what is under way as it was.
    if (answering !== null && loop.epoch !== before) setRoute({ ...answering, epoch: loop.epoch });
    await starting;
  };

  /** Whether a reply may be sent to Azure Speech to be said: Azure's is the voice that is chosen, and the switch that lets text go to it is on. */
  const azureVoiceWanted = (): boolean => {
    const settings = store.getState().settings;
    if (!settings?.ai.useAzureSpeech) return false;
    const azureReady = Boolean(settings.keysSaved.speechKey);
    return resolveEngines(settings.voice, availability(false, azureReady)).tts === 'azure';
  };

  /**
   * Says a reply with the voice of the settings. `onDone` runs when it is over: said to the end (`cut` is false), cut, or never begun
   * (the voice is off) or taken back (the settings no longer let it be said: `cut` is false then too, as no stop and no newer reply
   * says what happens next). While it is on its way, the settings are looked at again where it matters: see `saying`.
   */
  const speakAloud = (
    text: string,
    onDone: (cut: boolean) => void,
    onNoReference?: () => void,
  ): void => {
    const settings = store.getState().settings;
    const voice = settings?.voice;
    if (!voice?.ttsEnabled) {
      onDone(false);
      return;
    }
    // A reply replaces the one before it, also when that one is not playing yet.
    cancelSpeech();
    const epoch = speechEpoch;
    let withdrawn = false;
    let ended = false;
    let waitsForToken = false;
    const { setSpeaking, setOrb, pulseOrb } = store.getState();
    const callbacks = {
      onStart: () => {
        setSpeaking(true);
        setOrb('speaking');
      },
      onBoundary: () => pulseOrb(),
      onEnd: () => {
        // Once: a voice that is cut tells its end, and so does what takes the reply back.
        if (ended) return;
        ended = true;
        if (saying === reply) saying = null;
        setSpeaking(false);
        if (!store.getState().listening) setOrb('idle');
        // What was played has no use once the speech is over, whether it was said to its end or cut.
        forgetPlayed();
        // A cut (`cancelSpeech`) moves the count on before it ends the speech that is playing. A reply that was taken back is over, and not
        // cut: no stop and no newer reply says what happens next.
        onDone(epoch !== speechEpoch && !withdrawn);
      },
    };
    const reply = {
      end: () => {
        if (waitsForToken) callbacks.onEnd();
      },
      withdraw: () => {
        withdrawn = true;
        cancelSpeech();
        // A voice that was cut has told its end. One that had not begun, or had nothing to say, tells none: the loop hears it from here.
        callbacks.onEnd();
      },
      // Read-aloud is on and, while the reply waits for its Azure token, Azure's is the voice that may be used.
      allowed: () =>
        Boolean(store.getState().settings?.voice.ttsEnabled) &&
        (!waitsForToken || azureVoiceWanted()),
    };
    saying = reply;
    const speakWithSystemVoice = (): void => {
      // The voice can be turned off while the reply waits for the one that failed: it is not said, and it is over.
      if (!store.getState().settings?.voice.ttsEnabled) {
        callbacks.onEnd();
        return;
      }
      // The Windows voice gives no sound that can be told from a voice over it.
      onNoReference?.();
      void speaker.speak(text, {
        voiceUri: voice.ttsVoiceUri,
        rate: voice.ttsRate,
        ...callbacks,
      });
    };

    const azureReady = Boolean(settings?.ai.useAzureSpeech && settings.keysSaved.speechKey);
    const engines = resolveEngines(voice, availability(false, azureReady));
    if (engines.tts === 'natural' || engines.tts === 'elevenlabs') {
      // Any problem with the natural voice (model missing, engine busy) falls back to Windows, if the reply is still the one to say: a
      // stop, or a newer reply, can come between the failure and this.
      naturalSpeaker.speak(text, callbacks).catch(() => {
        if (epoch === speechEpoch) speakWithSystemVoice();
      });
      return;
    }

    if (!azureVoiceWanted()) {
      speakWithSystemVoice();
      return;
    }
    // Azure neural voice; any problem falls back to the installed Windows voice. The SDK plays it itself: nothing is known of its sound,
    // and it is never listened over (`bargeInAvailable`).
    waitsForToken = true;
    void prepareAzure().then((azure) => {
      // Stopped, replaced by a newer reply, or taken back, while the token was fetched.
      if (epoch !== speechEpoch) return;
      waitsForToken = false;
      // The settings can change while the token is fetched, and the page can be told late: they are read again right before the text
      // goes. Nothing is said when the voice was turned off, or when Azure's is no longer the voice that is chosen or its switch is off:
      // the reply is over as when it is taken back, and is not handed to another voice. The fall back below is for an Azure that does
      // not answer.
      if (!store.getState().settings?.voice.ttsEnabled || !azureVoiceWanted()) {
        callbacks.onEnd();
        return;
      }
      if (!azure) {
        speakWithSystemVoice();
        return;
      }
      try {
        azureSpeaker.speak(azure.sdk, azure.token, text, {
          voice: voice.azureVoice,
          rate: voice.ttsRate,
          ...callbacks,
        });
      } catch {
        speakWithSystemVoice();
      }
    });
  };

  // A live conversation (LV-02): its own microphone and player, and the store shows it. `listening` is not set for it: the
  // hotkey let go would end it.
  let liveGlow = false;
  const glowForLive = (active: boolean): void => {
    if (liveGlow === active) return;
    liveGlow = active;
    void bridge.invoke('glow:set', { active }).catch(() => undefined);
  };
  const live = makeLive?.({
    onState(state, host) {
      glowForLive(state === 'on');
      if (state === 'off') {
        store.getState().setLive(null);
        if (!store.getState().listening) store.getState().setOrb('idle');
        return;
      }
      store.getState().setLive({ state, host, words: '' });
      store.getState().setOrb(state === 'on' ? 'listening' : 'thinking');
    },
    onWords(words) {
      const shown = store.getState().live;
      if (shown !== null) store.getState().setLive({ ...shown, words });
    },
    onSpeaking(speaking) {
      if (store.getState().live !== null)
        store.getState().setOrb(speaking ? 'speaking' : 'listening');
    },
    onLevel(level) {
      levelRef.current = level;
    },
    onEnded(reason, error) {
      const text = liveEndedText(reason, error);
      if (text !== null) {
        store.getState().setNotice({ text, tone: reason === 'error' ? 'error' : 'info' });
      }
    },
  });
  const liveActive = (): boolean => live?.active() === true;

  /** The speaker button: a live conversation when that is switched on, else (or instead of one that cannot start) turn by turn. */
  const startConversation = async (): Promise<void> => {
    if (saidMicrophoneOff()) return;
    const voice = store.getState().settings?.voice;
    // While a question of Guardian is open, the ordinary way says to look at the screen.
    if (
      live === undefined ||
      voice?.liveConversation !== true ||
      store.getState().cards.some((card) => card.kind === 'confirm')
    ) {
      await startListening('api', 'conversation');
      return;
    }
    // A reply that is being said would go into the live microphone, and a start that waits for a download is off.
    cancelSpeech();
    dispatch({ type: 'stop' });
    store.getState().setNotice(null);
    const epoch = loop.epoch;
    const outcome = await live.start(voice.micDeviceId);
    // What took the loop on meanwhile (the hotkey, a typed request) has the floor. A bar that is gone, or a locked
    // screen, opens no microphone either: not the ordinary one in place of this one.
    if (outcome.ok || loop.epoch !== epoch) return;
    if (outcome.reason === 'stopped' || outcome.reason === 'hidden') return;
    if (outcome.reason === 'mic') {
      if (outcome.error instanceof MicError) setNoticeForMicError(outcome.error);
      else store.getState().setNotice({ text: MIC_ERROR_HELP.unknown, tone: 'error' });
      return;
    }
    if (outcome.reason === 'failed') {
      store.getState().setNotice({
        text: liveFailedText(outcome.kind),
        tone: 'error',
        actionLabel: 'Talk turn by turn',
        onAction: () => {
          store.getState().setNotice(null);
          void startListening('api', 'conversation');
        },
      });
      return;
    }
    // The start clears the notice: the reason is told after it.
    const turnByTurn = startListening('api', 'conversation');
    store.getState().setNotice({ text: liveUnavailableText(outcome.reason), tone: 'warning' });
    await turnByTurn;
  };

  const hooks: VoiceHooks = {
    speak(text) {
      // While the loop is busy with the user (a capture is open or being asked for, its words are read, its answer is given or said),
      // nothing else talks: not into the microphone, and not over, or instead of, the answer that is being said. The bar does not ask
      // for it then (its late replies are dropped, see `submit`); this holds whoever does. A live conversation's microphone is open.
      if (loop.mode !== 'idle' || liveActive()) return;
      speakAloud(text, () => undefined);
    },
    stopSpeaking() {
      cancelSpeech();
    },
    startListening(source) {
      // The wake word is heard by a live conversation as the words of the user, not as a call.
      if (liveActive()) {
        if (source === 'wake') return Promise.resolve();
        live?.stop();
      }
      return startListening(source);
    },
    stopListening(submitText) {
      // A stop ends a live conversation; the hotkey let go does not.
      if (!submitText) live?.stop();
      // The end of what the user says (the hotkey let go, the button) sends what was heard; anything else is a stop. The words
      // that are being read are not taken back by it: only a stop that takes the request back does that.
      if (submitText && loop.capture === 'listening') endCapture();
      else if (!(submitText && loop.turn === 'recognizing')) dispatch({ type: 'stop' });
    },
    clickAway() {
      live?.stop();
      dispatch({ type: 'away' });
    },
    loopEpoch: () => loop.epoch,
    capturesBegun: () => capturesBegun,
    async listenForAnswer(taskId, questionId) {
      const question = { taskId, questionId };
      // The bar shows the question that its button is on: one that is gone is nothing to answer.
      if (!questionOpen(store.getState().cards, question)) return;
      live?.stop();
      // A press while the loop listens for this very question is "that is all": what was heard is the answer.
      if (route?.taskId === taskId && route.questionId === questionId) {
        if (loop.capture === 'listening') endCapture();
        return;
      }
      // The user asks for this now, so what was under way (a request, a conversation) gives way to it.
      if (loop.mode !== 'idle') dispatch({ type: 'stop' });
      await startListening('api', 'one-shot', question);
    },
    playEarcon,
  };

  // Voice is never a way to approve anything: while a question of Guardian is open the loop ends and nothing that is heard is
  // sent, and it is the card in the bar that is the question.
  const asking = (cards: readonly { kind: string }[]): boolean =>
    cards.some((card) => card.kind === 'confirm');
  const offCards = store.subscribe((state, previous) => {
    const open = asking(state.cards);
    if (open !== asking(previous.cards)) {
      if (open) live?.stop();
      dispatch({ type: 'gate', open });
    }
    // The words that are heard for a question are not for one that is gone (answered by typing, the task ended, the bar cleared).
    if (route !== null && state.cards !== previous.cards && !questionOpen(state.cards, route)) {
      dispatch({ type: 'stop' });
    }
  });
  if (asking(store.getState().cards)) dispatch({ type: 'gate', open: true });

  return {
    hooks,
    levelRef,
    toggleListening() {
      // The microphone of a live conversation shows as one that is on, and a press on it is a stop.
      if (liveActive()) live?.stop();
      else if (loop.capture === 'listening') endCapture();
      // The microphone that listens over an answer shows as one that is on, and a press on it is a stop, as any stop is.
      else if (loop.capture === 'monitoring') dispatch({ type: 'stop' });
      else void startListening('api');
    },
    toggleConversation() {
      if (liveActive()) {
        live?.stop();
        return;
      }
      const wasConversation = loop.mode === 'conversation';
      // What the user asked for before (a request that is under way) gives way to what they ask for now.
      if (loop.mode !== 'idle') dispatch({ type: 'stop' });
      if (!wasConversation) void startConversation();
    },
    dispose() {
      unwatchSettings();
      progressOff?.();
      offSpeechState();
      offShow();
      offCards();
      live?.dispose();
      dispatch({ type: 'stop' });
      cancelSpeech();
      void naturalSpeaker.dispose();
      models.release();
      earcons.dispose();
    },
  };
}
