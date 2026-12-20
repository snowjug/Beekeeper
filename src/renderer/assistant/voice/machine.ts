/**
 * What the voice loop of the assistant is doing, as a machine that has no clock, no microphone and no speaker of its own.
 * The runner (system.ts) owns those: it tells the machine what happened (`VoiceEvent`) and does what the machine answers
 * (`VoiceEffect`). Three things are kept apart, because they end at different moments: the mode (one request by voice, or
 * a conversation that the user switched on), the capture (the microphone: closed, being opened, open) and the turn (the
 * request that is under way: its words being read, its answer, its speech).
 *
 * Every asynchronous thing that the runner starts carries the `epoch` that it was started in, and the epoch moves on every
 * stop and at every new capture. What comes back with an older epoch (a microphone that opened late, a transcript, an
 * answer, the end of a speech) changes nothing, and a microphone that opened late is released unread: a stop always wins
 * over what was under way, and a capture can never be taken for the one before it.
 *
 * Voice is never a way to approve anything: while a question of Guardian is open (`gate`), the loop ends and nothing that
 * is heard is submitted.
 */

export type VoiceMode = 'idle' | 'one-shot' | 'conversation';
export type CaptureState = 'closed' | 'opening' | 'listening';
export type TurnState = 'none' | 'recognizing' | 'answering' | 'speaking';

export interface VoiceConfig {
  /** How long the microphone waits for the next request after an answer, in a conversation (milliseconds). */
  followUpMs: number;
  /** How long a conversation lasts at most, whatever is said or done in it (milliseconds). */
  conversationMs: number;
}

export const DEFAULT_VOICE_CONFIG: VoiceConfig = { followUpMs: 8_000, conversationMs: 10 * 60_000 };

export interface VoiceState {
  /** Moves on every stop and at every new capture: what was started before it is stale. */
  readonly epoch: number;
  readonly mode: VoiceMode;
  readonly capture: CaptureState;
  readonly turn: TurnState;
  /** A question of Guardian is open: voice starts nothing and submits nothing. */
  readonly gated: boolean;
  /** In a conversation: when the wait for the next request ends if nobody has started to speak. Null while somebody speaks. */
  readonly followUpUntil: number | null;
  /** In a conversation: when it ends, whatever is going on. Set once, when it starts, and never moved. */
  readonly endsAt: number | null;
}

export type VoiceEvent =
  /** The user asks to talk (the hotkey, the button, the wake word): one request, or a conversation. */
  | { type: 'activate'; mode: 'one-shot' | 'conversation'; now: number }
  | { type: 'micOpened'; epoch: number }
  | { type: 'micFailed'; epoch: number }
  /** The user began to speak. */
  | { type: 'speechStarted'; epoch: number }
  /** The capture is over: the end of the speech, a press to finish, or the end of the wait with nothing said. */
  | { type: 'captureEnded'; epoch: number; hadSpeech: boolean }
  /** The recognizer has the whole utterance: its text, which may be empty. */
  | { type: 'heard'; epoch: number; text: string }
  /** The request was answered: `spoken` says that there is speech to play. */
  | { type: 'answered'; epoch: number; spoken: boolean; now: number }
  /** The speech was played to its end. */
  | { type: 'spoken'; epoch: number; now: number }
  /** A question of Guardian was opened or answered. */
  | { type: 'gate'; open: boolean }
  /** Any stop: Esc, "stop", the toggle, the bar hidden, the end of the session, a revoked permission. */
  | { type: 'stop' }
  | { type: 'tick'; now: number };

export type VoiceNotice = 'mic-failed' | 'nothing-heard' | 'look-at-screen' | 'conversation-ended';

export type VoiceEffect =
  | { type: 'openMic'; epoch: number }
  /** What is open is closed, and what is being asked for is given up as soon as it arrives. */
  | { type: 'closeMic' }
  /** The microphone that came with the event is for a capture that is over: it is stopped, unread. */
  | { type: 'releaseLateMic' }
  /** The words that are being read are not waited for any more: the recognizer is given up at once, and what it says later is lost. */
  | { type: 'cancelRecognition' }
  | { type: 'submit'; epoch: number; text: string }
  /** The answer is played now, and not before: an answer that comes after a stop is never played. */
  | { type: 'speak'; epoch: number }
  | { type: 'stopSpeaking' }
  | { type: 'notice'; kind: VoiceNotice };

export interface VoiceStep {
  state: VoiceState;
  effects: VoiceEffect[];
}

export function idleVoice(): VoiceState {
  return {
    epoch: 0,
    mode: 'idle',
    capture: 'closed',
    turn: 'none',
    gated: false,
    followUpUntil: null,
    endsAt: null,
  };
}

/** What the microphone indicator shows: on from the moment that the microphone is asked for to the moment it is closed. */
export function indicatorOf(state: VoiceState): 'off' | 'opening' | 'listening' {
  return state.capture === 'closed' ? 'off' : state.capture;
}

const unchanged = (state: VoiceState): VoiceStep => ({ state, effects: [] });

/** Nothing is going on, and the next request is for the user to start. */
function ended(state: VoiceState, effects: VoiceEffect[]): VoiceStep {
  return {
    state: {
      ...state,
      mode: 'idle',
      capture: 'closed',
      turn: 'none',
      followUpUntil: null,
      endsAt: null,
    },
    effects,
  };
}

/** What is under way is cancelled: the epoch moves, so that nothing that was started lands, and what is open is closed. */
function stopped(state: VoiceState, extra: VoiceEffect[] = []): VoiceStep {
  const effects: VoiceEffect[] = [];
  if (state.capture !== 'closed') effects.push({ type: 'closeMic' });
  if (state.turn === 'recognizing') effects.push({ type: 'cancelRecognition' });
  if (state.turn === 'speaking') effects.push({ type: 'stopSpeaking' });
  effects.push(...extra);
  return {
    state: { ...ended(state, []).state, epoch: state.epoch + 1 },
    effects,
  };
}

/** The microphone is asked for, in a capture of its own. */
function opening(state: VoiceState, fields: Partial<VoiceState>): VoiceStep {
  const epoch = state.epoch + 1;
  return {
    state: { ...state, ...fields, epoch, capture: 'opening', turn: 'none' },
    effects: [{ type: 'openMic', epoch }],
  };
}

/** The answer has been given and its speech is over: a conversation listens for the next request, anything else is done. */
function drained(state: VoiceState, now: number, config: VoiceConfig): VoiceStep {
  if (state.mode !== 'conversation') return ended(state, []);
  if (state.endsAt === null || now >= state.endsAt) {
    return ended(state, [{ type: 'notice', kind: 'conversation-ended' }]);
  }
  return opening(state, { followUpUntil: Math.min(now + config.followUpMs, state.endsAt) });
}

/** The step of the machine for one event. Pure: the same state and event always give the same answer. */
export function voiceStep(
  state: VoiceState,
  event: VoiceEvent,
  config: VoiceConfig = DEFAULT_VOICE_CONFIG,
): VoiceStep {
  switch (event.type) {
    case 'activate': {
      const fields: Partial<VoiceState> = {
        mode: event.mode,
        followUpUntil: null,
        endsAt: event.mode === 'conversation' ? event.now + config.conversationMs : null,
      };
      if (state.mode !== 'idle') {
        // Asked again while the answer to a request by voice is given or spoken: the user may always talk again, and that
        // is a request of its own (a capture of its own, with an epoch of its own: the first answer, whatever it says late,
        // changes nothing). Anything else that is going on is not interrupted by a second press: not what is being said,
        // not the words that are being read, and not a conversation, whose end is its own.
        const answered = state.mode === 'one-shot' && state.capture === 'closed';
        if (!answered || (state.turn !== 'answering' && state.turn !== 'speaking')) {
          return unchanged(state);
        }
        const cut: VoiceEffect[] = state.turn === 'speaking' ? [{ type: 'stopSpeaking' }] : [];
        const next = opening({ ...state, mode: 'idle', turn: 'none' }, fields);
        return { state: next.state, effects: [...cut, ...next.effects] };
      }
      if (state.gated) return { state, effects: [{ type: 'notice', kind: 'look-at-screen' }] };
      return opening(state, fields);
    }
    case 'micOpened': {
      // Late, or for a capture that is over: it is let go, and nothing is read from it.
      if (event.epoch !== state.epoch || state.capture !== 'opening') {
        return { state, effects: [{ type: 'releaseLateMic' }] };
      }
      return { state: { ...state, capture: 'listening' }, effects: [] };
    }
    case 'micFailed': {
      // The microphone did not open, or it opened and what hears it could not be made (a capture that cannot be set up).
      if (event.epoch !== state.epoch || state.capture === 'closed') return unchanged(state);
      return ended(state, [
        ...(state.capture === 'listening' ? [{ type: 'closeMic' } as const] : []),
        { type: 'notice', kind: 'mic-failed' },
      ]);
    }
    case 'speechStarted': {
      if (event.epoch !== state.epoch || state.capture !== 'listening') return unchanged(state);
      return { state: { ...state, followUpUntil: null }, effects: [] };
    }
    case 'captureEnded': {
      if (event.epoch !== state.epoch || state.capture === 'closed') return unchanged(state);
      if (!event.hadSpeech) {
        const lapsed = state.mode === 'conversation' && state.followUpUntil !== null;
        return ended(state, [
          { type: 'closeMic' },
          { type: 'notice', kind: lapsed ? 'conversation-ended' : 'nothing-heard' },
        ]);
      }
      // The microphone is let go of, and what was said is read: the words are not a request yet.
      return {
        state: { ...state, capture: 'closed', turn: 'recognizing', followUpUntil: null },
        effects: [{ type: 'closeMic' }],
      };
    }
    case 'heard': {
      if (event.epoch !== state.epoch || state.turn !== 'recognizing') return unchanged(state);
      const text = event.text.trim();
      if (text === '') return ended(state, [{ type: 'notice', kind: 'nothing-heard' }]);
      return {
        state: { ...state, turn: 'answering' },
        effects: [{ type: 'submit', epoch: state.epoch, text }],
      };
    }
    case 'answered': {
      if (event.epoch !== state.epoch || state.turn !== 'answering') return unchanged(state);
      if (event.spoken) {
        return {
          state: { ...state, turn: 'speaking' },
          effects: [{ type: 'speak', epoch: state.epoch }],
        };
      }
      return drained(state, event.now, config);
    }
    case 'spoken': {
      if (event.epoch !== state.epoch || state.turn !== 'speaking') return unchanged(state);
      return drained(state, event.now, config);
    }
    case 'gate': {
      if (event.open === state.gated) return unchanged(state);
      if (!event.open) return { state: { ...state, gated: false }, effects: [] };
      // A question of Guardian is open: what is heard or is on its way must not be able to answer it, so the loop ends.
      const waiting = stopped({ ...state, gated: true });
      if (state.mode === 'idle') return { state: waiting.state, effects: [] };
      return {
        state: waiting.state,
        effects: [...waiting.effects, { type: 'notice', kind: 'look-at-screen' }],
      };
    }
    case 'stop':
      return stopped(state);
    case 'tick': {
      // The microphone never stays open past the end of a conversation or the wait for the next request. An answer that is
      // being given is not cut: the conversation ends when it is over (see `drained`).
      if (state.capture === 'closed') return unchanged(state);
      const capped = state.endsAt !== null && event.now >= state.endsAt;
      const lapsed = state.followUpUntil !== null && event.now >= state.followUpUntil;
      if (!capped && !lapsed) return unchanged(state);
      return stopped(state, [{ type: 'notice', kind: 'conversation-ended' }]);
    }
  }
}
