import type { MutableRefObject } from 'react';
import type { Card } from '@shared/cards';
import { MAX_ANSWER_CHARS } from '@shared/hive/task';
import type { Bridge } from '@shared/ipc/bridge';
import type {
  AssistantShowEvent,
  SpeechState,
  SpeechTokenResult,
  VoiceModelState,
} from '@shared/ipc/types';
import { SPEECH_PACK_IDS, whisperPackFor } from '@shared/speech/packs';
import { resolveEngines, type EngineAvailability } from '@shared/voiceEngines';
import {
  EndpointDetector,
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
import { useAssistantStore } from '../store';
import {
  AzureRecognitionSession,
  AzureSpeaker,
  loadSpeechSdk,
  type Recognition,
  type SpeechSdk,
} from './azure';
import { Earcons } from './earcons';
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

export interface VoiceSystemDeps {
  bridge: Bridge<'assistant'>;
  /**
   * Sends a request, and answers with the words to say once its answer is whole (see `VoiceReply`). `superseded` says that the
   * loop has gone on since (a new request, a stop): the answer then acts on nothing.
   */
  submit: (text: string, superseded: () => boolean) => Promise<VoiceReply>;
  /** Gives the words that the user said to the question of a task, and says whether the task took them. */
  answer: (taskId: string, questionId: number, text: string) => Promise<boolean>;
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

/** What the user said, as much of it as an answer may hold (the main process refuses more). */
function asAnswer(text: string): string {
  return text.slice(0, MAX_ANSWER_CHARS).trimEnd();
}

const PTT_SILENCE_MS = 2600;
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
}

/** What the user is told when the machine ends a request. The microphone that could not be opened is told where it failed. */
const NOTICES: Record<Exclude<VoiceNotice, 'mic-failed'>, string> = {
  'nothing-heard': "I didn't hear anything. Try again, or type your request.",
  'look-at-screen': 'Please look at the screen.',
  'conversation-ended': 'The conversation is over.',
};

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
export function createVoiceSystem({ bridge, submit, answer }: VoiceSystemDeps): VoiceSystem {
  const store = useAssistantStore;
  const levelRef: MutableRefObject<number> = { current: 0 };
  const earcons = new Earcons();
  const speaker = new Speaker();
  const azureSpeaker = new AzureSpeaker();
  const naturalSpeaker = new NaturalSpeaker(bridge);
  const models = new ModelHost();
  let active: ListeningSession | null = null;
  let loop: VoiceState = idleVoice();
  /** The question of a task that the capture in `route.epoch` is for: what it hears is that answer, and no request. */
  let route: AnswerRoute | null = null;
  /** The start that the machine asked for (its pre-flight, and the opening of the microphone). */
  let starting: Promise<void> = Promise.resolve();
  /** What asked for the start that is under way: the hotkey, the button, the wake word. */
  let startedBy: AssistantShowEvent['source'] = 'api';
  /** A microphone that has opened and waits for the machine to say whether its capture is still the one that asked. */
  let arrived: MicSession | null = null;
  /** The words of the answer that the machine is about to ask to be played: it is only ever set while that answer is being told. */
  let said: string | null = null;
  /** Ends the speech of an answer that an engine never says to have finished. */
  let speechWatch: ReturnType<typeof setTimeout> | null = null;
  /** Wakes the machine at the end of the wait for the next request, or of the conversation: a hidden window runs no frame. */
  let tickTimer: ReturnType<typeof setTimeout> | null = null;
  /** Counts what ends or replaces speech: a reply still being prepared is then not spoken. */
  let speechEpoch = 0;
  /** The end callback of a reply that waits for its Azure token: a stop calls it. */
  let pendingSpeechEnd: (() => void) | null = null;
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

  const playEarcon = (kind: EarconKind): void => {
    // Timers and alarms must always be audible; UI earcons follow the setting.
    if (kind === 'chime' || earconsEnabled()) earcons.play(kind);
  };

  /** Ends the speech of every voice, also a reply that is still being prepared. */
  const cancelSpeech = (): void => {
    speechEpoch += 1;
    if (speechWatch !== null) clearTimeout(speechWatch);
    speechWatch = null;
    const waiting = pendingSpeechEnd;
    pendingSpeechEnd = null;
    speaker.cancel();
    azureSpeaker.cancel();
    naturalSpeaker.cancel();
    waiting?.();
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
   * What goes on when the download that a start waited for is over: the listening that was asked for, for the question that the user
   * was answering if that is still open (what is said is that answer and no request, as it was before the download), and for
   * nothing when it is gone. A stop since the download was asked for (Esc, the bar closed) leaves the microphone shut.
   */
  const resumeAfterDownload = (epoch: number, question: Question | null): void => {
    if (epoch !== loop.epoch) return;
    if (question === null) void startListening('api');
    else if (questionOpen(store.getState().cards, question)) {
      void startListening('api', 'one-shot', question);
    }
  };

  const showDownloadNotice = (state: VoiceModelState, question: Question | null = null): void => {
    const downloading = state.state === 'downloading';
    const percent =
      state.totalBytes > 0 ? Math.round((state.receivedBytes / state.totalBytes) * 100) : 0;
    store.getState().setNotice({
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
            onAction: () => void startModelDownload(question),
          }),
    });
  };

  const startModelDownload = async (question: Question | null): Promise<void> => {
    progressOff?.();
    const epoch = loop.epoch;
    progressOff = bridge.on('voice:modelProgress', (state) => {
      showDownloadNotice(state, question);
      if (state.state === 'ready') {
        progressOff?.();
        progressOff = null;
        store.getState().setNotice(null);
        resumeAfterDownload(epoch, question);
      }
    });
    const state = await bridge.invoke('voice:modelEnsure');
    showDownloadNotice(state, question);
  };

  const whisperPack = () =>
    whisperPackFor(store.getState().settings?.voice.whisperModel ?? 'small');

  const showSpeechDownloadNotice = (
    state: SpeechState | null,
    question: Question | null = null,
  ): void => {
    const entry = state?.packs[whisperPack()];
    const downloading = entry?.state === 'downloading' || entry?.state === 'verifying';
    const percent =
      entry && entry.totalBytes > 0
        ? Math.round((entry.receivedBytes / entry.totalBytes) * 100)
        : 0;
    const failed = entry?.state === 'error';
    store.getState().setNotice({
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
            onAction: () => void startSpeechDownload(question),
          }),
    });
  };

  const startSpeechDownload = async (question: Question | null): Promise<void> => {
    progressOff?.();
    const pack = whisperPack();
    const epoch = loop.epoch;
    progressOff = bridge.on('speech:state', (state) => {
      showSpeechDownloadNotice(state, question);
      if (state.packs[pack].state === 'ready') {
        progressOff?.();
        progressOff = null;
        store.getState().setNotice(null);
        resumeAfterDownload(epoch, question);
      }
    });
    try {
      showSpeechDownloadNotice(await bridge.invoke('speech:ensurePack', { pack }), question);
    } catch {
      store.getState().setNotice({
        text: 'The voice model could not be downloaded right now. Try again from Settings > Voice.',
        tone: 'error',
      });
    }
  };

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

  /** What a recognizer made of the utterance of a capture that is over: that is the request, unless a stop came first. */
  const decode = async (session: ListeningSession): Promise<void> => {
    // Whisper decodes the finished recording: show the "thinking" orb while it does.
    if (session.engine === 'whisper') store.getState().setOrb('thinking');
    const text = session.recognition ? await session.recognition.finish() : '';
    session.recognition?.close();
    // A session that was abandoned during the decode is no longer the active one: the next may be.
    if (active === session) active = null;
    models.scheduleRelease();
    if (session.cancelled) return;
    if (text.trim().length > 0) store.getState().setTranscript({ partial: '', final: text });
    dispatch({ type: 'heard', epoch: session.epoch, text });
  };

  /** The microphone is let go of and the glow goes out; what was heard is then read, or dropped. */
  const closeCapture = (): void => {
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
    speakAloud(text, end);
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
        // The capture that was asked for as the answer to a question is heard once: its words are that answer, whatever they say.
        // A route is only ever for the capture that is current (`dispatch` drops it when the epoch moves), as these words are.
        const to = route;
        if (to === null) void send(effect.epoch, effect.text);
        else {
          setRoute(null);
          void reply(effect.epoch, effect.text, to);
        }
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
    const session = active;
    if (!session || loop.capture !== 'listening' || loop.epoch !== session.epoch) return;
    dispatch({
      type: 'captureEnded',
      epoch: session.epoch,
      hadSpeech: session.engine !== 'whisper' || session.detector.hasSpeech,
    });
  };

  /**
   * The start that the machine asked for: the engine is chosen, the microphone is opened, and a listening session is made for
   * it. At every wait a stop (or a new request) may have moved the epoch: the capture is over then, and what comes is dropped.
   */
  const begin = async (epoch: number, source: AssistantShowEvent['source']): Promise<void> => {
    const state = store.getState();
    cancelSpeech();
    state.setNotice(null);

    // Azure Speech when the user chose it and it can issue a token; otherwise Whisper or the
    // small offline model, whichever is installed (see resolveEngines).
    const settings = store.getState().settings;
    const wantsAzure = settings?.voice.sttEngine === 'azure' && settings.ai.useAzureSpeech;
    const azure = wantsAzure ? await prepareAzure() : null;
    let fallbackNotice: string | null = null;
    if (wantsAzure && !azure) {
      fallbackNotice = 'Azure Speech is not reachable, so I used on-device recognition.';
    }

    await speechStateReady;
    // A stop that came while the start waited (Esc, the bar closing, dictation taking the
    // microphone) ends it.
    if (loop.epoch !== epoch) return;
    const status = await bridge.invoke('voice:modelStatus');
    if (loop.epoch !== epoch) return;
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
      // The user may have asked for this to answer the question of a task: it is the question that the download goes on for.
      const question =
        route !== null && route.epoch === epoch
          ? { taskId: route.taskId, questionId: route.questionId }
          : null;
      if (settings?.voice.sttEngine === 'offline') showDownloadNotice(status, question);
      else showSpeechDownloadNotice(speechState, question);
      dispatch({ type: 'micFailed', epoch });
      return;
    }
    if (engine === 'whisper') warmUp({ listening: true });

    let mic: MicSession;
    try {
      mic = await openMic(store.getState().settings?.voice.micDeviceId ?? 'default');
    } catch (error) {
      if (loop.epoch !== epoch) return;
      playEarcon('error');
      setNoticeForMicError(
        error instanceof MicError ? error : new MicError('unknown', String(error)),
      );
      dispatch({ type: 'micFailed', epoch });
      return;
    }
    // Stopped while the microphone was opening: the machine says that it is late, it is let go of at once and nothing is
    // turned on.
    arrived = mic;
    dispatch({ type: 'micOpened', epoch });
    if (arrived === null) return;
    arrived = null;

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
    try {
      if (engine === 'azure' && azure) {
        recognition = new AzureRecognitionSession(azure.sdk, azure.token, handlers);
      } else if (engine === 'whisper') {
        recognition = new WhisperRecognitionSession(
          (samples) => bridge.invoke('speech:transcribe', { samples }),
          handlers,
          () => detector.speechDurationMs / 1000,
          // What is said for the question of a task is an answer: a short one ("okay") is not taken for noise.
          { answering: route !== null && route.epoch === epoch },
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
    };
    active = session;
    owner = session;

    const next = store.getState();
    next.setListening(true);
    next.setOrb('listening');
    next.setTranscript({ partial: '', final: '' });
    if (fallbackNotice) next.setNotice({ text: fallbackNotice });
    playEarcon('start');
    void bridge.invoke('glow:set', { active: true }).catch(() => undefined);
    void bridge.invoke('voice:micActive', { active: true }).catch(() => undefined);

    const tick = (now: number): void => {
      if (active !== session || loop.capture !== 'listening' || loop.epoch !== epoch) return;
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
      const event = session.detector.push(rms, dtMs);
      // The wait for the next request is for the start of what the user says, not for the end of it.
      if (event === 'speech-start') dispatch({ type: 'speechStarted', epoch });
      if (event === 'speech-end' || event === 'max-duration' || event === 'no-speech') {
        endCapture();
        return;
      }
      session.frame = requestAnimationFrame(tick);
    };
    session.frame = requestAnimationFrame(tick);
  };

  /** Asks to listen: the machine says whether that is a start, and the microphone is opened if it is. */
  const startListening = async (
    source: AssistantShowEvent['source'],
    mode: 'one-shot' | 'conversation' = 'one-shot',
    answering: Question | null = null,
  ): Promise<void> => {
    startedBy = source;
    starting = Promise.resolve();
    const before = loop.epoch;
    dispatch({ type: 'activate', mode, now: Date.now() });
    // Only a capture that begins is for the question: a press that the loop did not take (it is busy, or a question of Guardian
    // is open) leaves what is under way as it was.
    if (answering !== null && loop.epoch !== before) setRoute({ ...answering, epoch: loop.epoch });
    await starting;
  };

  /** Says a reply with the voice of the settings. `onDone` runs when it is over: said to the end (`cut` is false), cut, or never begun. */
  const speakAloud = (text: string, onDone: (cut: boolean) => void): void => {
    const settings = store.getState().settings;
    const voice = settings?.voice;
    if (!voice?.ttsEnabled) {
      onDone(false);
      return;
    }
    // A reply replaces the one before it, also when that one is not playing yet.
    cancelSpeech();
    const epoch = speechEpoch;
    const { setSpeaking, setOrb, pulseOrb } = store.getState();
    const callbacks = {
      onStart: () => {
        setSpeaking(true);
        setOrb('speaking');
      },
      onBoundary: () => pulseOrb(),
      onEnd: () => {
        setSpeaking(false);
        if (!store.getState().listening) setOrb('idle');
        // A cut (`cancelSpeech`) moves the count on before it ends the speech that is playing.
        onDone(epoch !== speechEpoch);
      },
    };
    const speakWithSystemVoice = (): void => {
      void speaker.speak(text, {
        voiceUri: voice.ttsVoiceUri,
        rate: voice.ttsRate,
        ...callbacks,
      });
    };

    const azureReady = Boolean(settings?.ai.useAzureSpeech && settings.keysSaved.speechKey);
    const engines = resolveEngines(voice, availability(false, azureReady));
    if (engines.tts === 'natural' || engines.tts === 'elevenlabs') {
      // Any problem with the natural voice (model missing, engine busy) falls back to Windows.
      naturalSpeaker.speak(text, callbacks).catch(speakWithSystemVoice);
      return;
    }

    if (engines.tts !== 'azure' || !settings?.ai.useAzureSpeech) {
      speakWithSystemVoice();
      return;
    }
    // Azure neural voice; any problem falls back to the installed Windows voice.
    pendingSpeechEnd = callbacks.onEnd;
    void prepareAzure().then((azure) => {
      // Stopped, or replaced by a newer reply, while the token was fetched.
      if (epoch !== speechEpoch) return;
      pendingSpeechEnd = null;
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

  const hooks: VoiceHooks = {
    speak(text) {
      speakAloud(text, () => undefined);
    },
    stopSpeaking() {
      cancelSpeech();
    },
    startListening: (source) => startListening(source),
    stopListening(submitText) {
      // The end of what the user says (the hotkey let go, the button) sends what was heard; anything else is a stop. The words
      // that are being read are not taken back by it: only a stop that takes the request back does that.
      if (submitText && loop.capture === 'listening') endCapture();
      else if (!(submitText && loop.turn === 'recognizing')) dispatch({ type: 'stop' });
    },
    async listenForAnswer(taskId, questionId) {
      const question = { taskId, questionId };
      // The bar shows the question that its button is on: one that is gone is nothing to answer.
      if (!questionOpen(store.getState().cards, question)) return;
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
    if (open !== asking(previous.cards)) dispatch({ type: 'gate', open });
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
      if (loop.capture === 'listening') endCapture();
      else void startListening('api');
    },
    toggleConversation() {
      const wasConversation = loop.mode === 'conversation';
      // What the user asked for before (a request that is under way) gives way to what they ask for now.
      if (loop.mode !== 'idle') dispatch({ type: 'stop' });
      if (!wasConversation) void startListening('api', 'conversation');
    },
    dispose() {
      progressOff?.();
      offSpeechState();
      offShow();
      offCards();
      dispatch({ type: 'stop' });
      cancelSpeech();
      void naturalSpeaker.dispose();
      models.release();
      earcons.dispose();
    },
  };
}
