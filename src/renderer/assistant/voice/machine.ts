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
 *
 * Talking over an answer (`barge`) is only for a conversation that was begun for it, and the microphone that listens for it
 * (`monitoring`) is open only while the answer is said. At most one answer is cut for each arm: after a cut the machine
 * listens for what the user says, and arms again only when something was said (a cut that was no voice ends the conversation
 * as a wait that nobody answers does).
 */

export type VoiceMode = 'idle' | 'one-shot' | 'conversation';
export type CaptureState = 'closed' | 'opening' | 'listening' | 'monitoring';
/**
 * Whether a voice over the answer cuts it: not asked for (or the switch and the voice did not allow it at the last answer, which is
 * looked at again at the next one), asked for (for the next answer), used (for this answer), or given up for the whole conversation
 * (the microphone for it could not be had, or could not be judged).
 */
export type BargeState = 'off' | 'armed' | 'cut' | 'failed';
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
  readonly barge: BargeState;
  /** In a conversation: when the wait for the next request ends if nobody has started to speak. Null while somebody speaks. */
  readonly followUpUntil: number | null;
  /** In a conversation: when it ends, whatever is going on. Set once, when it starts, and never moved. */
  readonly endsAt: number | null;
}

export type VoiceEvent =
  /**
   * The user asks to talk (the hotkey, the button, the wake word): one request, or a conversation. `barge` says that a voice
   * over the answer cuts it (only a conversation, and only when the runner can tell what is played).
   */
  | { type: 'activate'; mode: 'one-shot' | 'conversation'; now: number; barge?: boolean }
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
  /** A voice was heard over the answer that is said: the answer is cut, and what the voice says is the next request. */
  | { type: 'barge'; epoch: number; now: number }
  /** What is said can no longer be told apart from a voice over it (the voice changed to one that gives no reference, or the switch was turned off). */
  | { type: 'monitorLost'; epoch: number }
  /**
   * Listening over the answer that comes is allowed (the switch is on and the voice is one that gives what it plays): a conversation
   * that was not listening over it for want of that is armed again, which the runner asks at each answer. One whose microphone
   * failed is not: that stays off for the conversation.
   */
  | { type: 'bargeAllowed'; epoch: number }
  /** The microphone that listens over an answer could not be had, or could not be judged: no answer of this conversation is listened over. */
  | { type: 'monitorFailed'; epoch: number }
  /** Any stop: Esc, "stop", the toggle, the bar hidden by the hotkey, the end of the session, a revoked permission. */
  | { type: 'stop' }
  /**
   * The bar was hidden by a click away, which is no stop: what listens is let go of and a conversation ends, as in a stop, but the
   * answer to a request by voice that was already sent goes on, and is said when it comes. Only a stop, or a request of its own,
   * takes it back.
   */
  | { type: 'away' }
  | { type: 'tick'; now: number };

export type VoiceNotice = 'mic-failed' | 'nothing-heard' | 'look-at-screen' | 'conversation-ended';

export type VoiceEffect =
  | { type: 'openMic'; epoch: number }
  /** The microphone is asked for to listen over the answer that is said, with no recognizer: it hears for a voice and no more. */
  | { type: 'openMonitor'; epoch: number }
  /** The microphone that listened over the answer goes on as the capture of the next request (the same one: nothing is lost). */
  | { type: 'listenOnMonitor'; epoch: number }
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
    barge: 'off',
    followUpUntil: null,
    endsAt: null,
  };
}

/** What the microphone indicator shows: on from the moment that the microphone is asked for to the moment it is closed. */
export function indicatorOf(state: VoiceState): 'off' | 'opening' | 'listening' {
  if (state.capture === 'closed') return 'off';
  // A microphone that only listens over an answer is a microphone that is open all the same.
  return state.capture === 'monitoring' ? 'listening' : state.capture;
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
      barge: 'off',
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
  // The microphone that listened over the answer is let go of first: the next capture is a microphone of its own.
  const closing: VoiceEffect[] = state.capture === 'monitoring' ? [{ type: 'closeMic' }] : [];
  if (state.mode !== 'conversation') return ended(state, closing);
  if (state.endsAt === null || now >= state.endsAt) {
    return ended(state, [...closing, { type: 'notice', kind: 'conversation-ended' }]);
  }
  const next = opening(
    { ...state, capture: 'closed' },
    { followUpUntil: Math.min(now + config.followUpMs, state.endsAt) },
  );
  return { state: next.state, effects: [...closing, ...next.effects] };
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
        barge: event.mode === 'conversation' && event.barge === true ? 'armed' : 'off',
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
      // A microphone that was asked for while an answer is said only listens for a voice over it.
      return {
        state: { ...state, capture: state.turn === 'speaking' ? 'monitoring' : 'listening' },
        effects: [],
      };
    }
    case 'micFailed': {
      // The microphone did not open, or it opened and what hears it could not be made (a capture that cannot be set up).
      if (event.epoch !== state.epoch || state.capture === 'closed') return unchanged(state);
      // One that only listens over an answer is given up quietly: the answer is said, and the next request is listened for after it.
      // That microphone failed: no answer of this conversation is listened over, and a switch that is turned off and on does not undo it.
      if (state.turn === 'speaking') {
        return {
          state: { ...state, capture: 'closed', barge: 'failed' },
          effects: state.capture === 'monitoring' ? [{ type: 'closeMic' }] : [],
        };
      }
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
      // Only a capture that listens ends: not the microphone that listens over an answer, nor one that is asked for while an
      // answer is said (both are of a turn that speaks).
      if (event.epoch !== state.epoch || state.capture === 'closed' || state.turn === 'speaking') {
        return unchanged(state);
      }
      if (!event.hadSpeech) {
        const lapsed = state.mode === 'conversation' && state.followUpUntil !== null;
        return ended(state, [
          { type: 'closeMic' },
          { type: 'notice', kind: lapsed ? 'conversation-ended' : 'nothing-heard' },
        ]);
      }
      // The microphone is let go of, and what was said is read: the words are not a request yet.
      return {
        state: {
          ...state,
          capture: 'closed',
          turn: 'recognizing',
          followUpUntil: null,
          // Something was said after a cut: it was a voice, and the next answer may be cut as well.
          barge: state.barge === 'cut' ? 'armed' : state.barge,
        },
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
        // A conversation that is armed for it listens while the answer is said, to hear a voice over it, unless it is over already.
        if (
          state.mode === 'conversation' &&
          state.barge === 'armed' &&
          state.endsAt !== null &&
          event.now < state.endsAt
        ) {
          return {
            state: { ...state, turn: 'speaking', capture: 'opening' },
            effects: [
              { type: 'speak', epoch: state.epoch },
              { type: 'openMonitor', epoch: state.epoch },
            ],
          };
        }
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
    case 'barge': {
      // A microphone that listens over an answer is only ever open for a conversation that is armed (the walk through the machine
      // holds that), so the arm is not asked again here.
      if (
        event.epoch !== state.epoch ||
        state.capture !== 'monitoring' ||
        state.turn !== 'speaking'
      ) {
        return unchanged(state);
      }
      const epoch = state.epoch + 1;
      if (state.endsAt === null || event.now >= state.endsAt) {
        // The conversation is over already: the answer is cut, and so is the conversation.
        const over = ended(state, [
          { type: 'stopSpeaking' },
          { type: 'closeMic' },
          { type: 'notice', kind: 'conversation-ended' },
        ]);
        return { state: { ...over.state, epoch }, effects: over.effects };
      }
      return {
        state: {
          ...state,
          epoch,
          capture: 'listening',
          turn: 'none',
          barge: 'cut',
          followUpUntil: Math.min(event.now + config.followUpMs, state.endsAt),
        },
        effects: [{ type: 'stopSpeaking' }, { type: 'listenOnMonitor', epoch }],
      };
    }
    case 'monitorLost': {
      if (event.epoch !== state.epoch || state.turn !== 'speaking' || state.capture === 'closed') {
        return unchanged(state);
      }
      return {
        state: { ...state, capture: 'closed', barge: 'off' },
        effects: state.capture === 'monitoring' ? [{ type: 'closeMic' }] : [],
      };
    }
    case 'bargeAllowed': {
      // Only a conversation that is not listening over its answers for want of the switch or the voice: not one that has used its arm
      // (`cut`), is armed already, or whose microphone failed.
      if (event.epoch !== state.epoch || state.mode !== 'conversation' || state.barge !== 'off') {
        return unchanged(state);
      }
      return { state: { ...state, barge: 'armed' }, effects: [] };
    }
    case 'monitorFailed': {
      if (event.epoch !== state.epoch || state.turn !== 'speaking' || state.capture === 'closed') {
        return unchanged(state);
      }
      return {
        state: { ...state, capture: 'closed', barge: 'failed' },
        effects: state.capture === 'monitoring' ? [{ type: 'closeMic' }] : [],
      };
    }
    case 'stop':
      return stopped(state);
    case 'away': {
      // The request was sent, and its answer is on its way: it is not taken back, and the capture is closed already. What listens, a
      // conversation, and a request whose words are still being read or whose answer is being said, end as they do for a stop.
      if (state.mode === 'one-shot' && state.turn === 'answering') return unchanged(state);
      return stopped(state);
    }
    case 'tick': {
      // The microphone never stays open past the end of a conversation or the wait for the next request. An answer that is
      // being given is not cut: the conversation ends when it is over (see `drained`), and the microphone that listens over
      // it goes with the end of the conversation and no sooner.
      if (state.capture === 'closed') return unchanged(state);
      const capped = state.endsAt !== null && event.now >= state.endsAt;
      if (state.turn === 'speaking') {
        if (!capped) return unchanged(state);
        return {
          state: { ...state, capture: 'closed', barge: 'off' },
          effects: state.capture === 'monitoring' ? [{ type: 'closeMic' }] : [],
        };
      }
      const lapsed = state.followUpUntil !== null && event.now >= state.followUpUntil;
      if (!capped && !lapsed) return unchanged(state);
      return stopped(state, [{ type: 'notice', kind: 'conversation-ended' }]);
    }
  }
}
