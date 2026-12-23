import type { Bridge } from '@shared/ipc/bridge';
import type {
  Appearance,
  AssistantShowEvent,
  CardUpdateEvent,
  StreamEvent,
  SubmitResult,
  TimerFiredEvent,
} from '@shared/ipc/types';
import type {
  AnswerCard,
  Card,
  CardAction,
  ConfirmCard,
  HistoryEntry,
  StatusCard,
  TimerCard,
} from '@shared/cards';
import type { SuggestionAnswer } from '@shared/hive/extras/suggest';
import { SUGGESTION_WORDS } from '@shared/hive/extras/suggestWords';
import { isTaskFinished, taskCardOf, type TaskControl, type TaskView } from '@shared/hive/task';
import type { SuggestionOffer } from '@shared/ipc/areas/suggestions.contract';
import type { WorkflowSaveTaskAnswer } from '@shared/hive/workflowPage';
import type {
  PaletteItem,
  PaletteOpenResult,
  PaletteSettingsPage,
} from '@shared/hive/tools/palette';
import { spokenAnswer } from '@shared/speech/text';
import { showToast } from '@renderer/components/Toast';
import { createLookKeeper, lookOf } from '@renderer/lib/appearance';
import { friendlyError } from '@renderer/settings/lib/errors';
import { CLEARED_WORDS, deletedWords } from './history/words';
import { PaletteDriver } from './palette/driver';
import { describeCard, useAssistantStore, type HistoryFilter } from './store';

/** The history keeps this many requests, and the page asks for all of them. */
const HISTORY_SHOWN = 200;

/** Why the main process could not keep an answer to the card of the suggestions (the others only say that the offer or the switch had gone). */
const NOT_SAVED: ReadonlySet<string> = new Set([
  'write-failed',
  'locked',
  'damaged',
  'unavailable',
]);

export type EarconKind = 'start' | 'stop' | 'error' | 'chime';

/** Voice side of the assistant (microphone, speech recognition, TTS, earcons). */
export interface VoiceHooks {
  speak(text: string): void;
  stopSpeaking(): void;
  startListening(source: AssistantShowEvent['source']): Promise<void>;
  /** `submit` sends the recognised text as a command, otherwise it is discarded. */
  stopListening(submit: boolean): void;
  /**
   * The bar was hidden by a click away, which is no stop: what listens is let go of and a conversation ends, as in a stop, but the
   * answer to a request by voice that was already sent is still said when it comes, until a stop, or a request of its own, takes it back.
   */
  clickAway(): void;
  /**
   * What moves the voice loop (a stop, a capture that begins) moves this number. The bar notes it once a stop of the main process has
   * been put into the loop: a reply that comes late can tell by it that no capture has begun since, whether or not its microphone has
   * opened.
   */
  loopEpoch(): number;
  /**
   * How many captures of the microphone have begun (a press, the hotkey, the wake word, the button of a question: whatever the loop took
   * as the start of a capture): it only grows. A reply that comes late can tell by it that the user has begun to talk since its
   * request was sent. `loopEpoch` cannot say that: it moves for a stop as well, and a click away is one.
   */
  capturesBegun(): number;
  /**
   * Listens once for the answer to the question of a task: the words that are heard are that answer, and no request. Whatever
   * the loop was doing (a request, a conversation) is ended first, and a press while it listens for that same question ends
   * the capture. The loop gives the words up if the question is no longer open.
   */
  listenForAnswer(taskId: string, questionId: number): Promise<void>;
  playEarcon(kind: EarconKind): void;
}

/** What a request by voice is answered with, once its answer is whole: the words that the voice loop says, or none. */
export interface VoiceReply {
  speech: string | null;
}

const NO_REPLY: VoiceReply = { speech: null };

/** What the bar says when a file that the palette listed was not opened. */
const NOT_OPENED: Readonly<Record<Extract<PaletteOpenResult, { ok: false }>['why'], string>> = {
  off: 'Looking for files is off. Turn it on in Settings > Tools.',
  denied: 'Settings > Guardian does not let Beekeeper use your files.',
  'read-only': 'Read-only mode is on, so nothing was opened.',
  gone: 'That list is out of date. Type the name again.',
  failed: 'It could not be opened.',
};

/** The answer of a model that is still being made, in the cards of an answer to a request. */
function streamingAnswer(cards: readonly Card[]): AnswerCard | null {
  const found = cards.find((card): card is AnswerCard => card.kind === 'answer' && card.streaming);
  return found ?? null;
}

/** What two events of one answer say together: the words one after the other, the later model and notice, and an end if either was one. */
function joined(before: StreamEvent, next: StreamEvent): StreamEvent {
  const delta = `${before.delta ?? ''}${next.delta ?? ''}`;
  const model = next.model ?? before.model;
  const notice = next.notice ?? before.notice;
  const error = next.error ?? before.error;
  return {
    cardId: next.cardId,
    ...(delta === '' ? {} : { delta }),
    ...(model ? { model } : {}),
    ...(notice ? { notice } : {}),
    ...(before.done || next.done ? { done: true } : {}),
    ...(error ? { error } : {}),
  };
}

/**
 * A request by voice in a conversation that waits for the answer `cardId` of a model to be whole. `timer` gives the wait up when nothing
 * comes; `begun` says that words of the answer have come, which changes how long it is waited for: see `giveUpLater`.
 */
interface Waiter {
  cardId: string;
  resolve: (whole: boolean) => void;
  timer: number;
  begun: boolean;
}

/** How many answers of a model are kept that came before their cards did: the newest ones. */
const EARLY_ANSWERS = 8;
/** How long a conversation waits for the next word of an answer that has begun: a stream that is lost would hold it for ever. */
export const ANSWER_IDLE_MS = 60_000;
/**
 * The longest that a provider on this PC is given to answer a request (`LOCAL_HEADER_TIMEOUT_MS` in src/main/ai/openaiWire.ts): its
 * model is loaded from disk on the first question, which can take a minute on a slow PC.
 */
const LOCAL_PROVIDER_ANSWER_MS = 120_000;
/**
 * The silence that a provider is allowed after its headers, before the first piece of its answer (`DEFAULT_IDLE_TIMEOUT_MS` in the same
 * file): the headers come first and the timer of the silence begins after them, so the two add up and nothing is seen of the headers here.
 */
const PROVIDER_FIRST_PIECE_MS = 60_000;
/**
 * How long a conversation waits for an answer to begin: what a provider is given to answer and then to send the first piece of its
 * answer, and a margin for it to reach the bar.
 */
export const ANSWER_FIRST_MS = LOCAL_PROVIDER_ANSWER_MS + PROVIDER_FIRST_PIECE_MS + 30_000;

const AUTO_CLOSE_SETTLE_MS = 250;
let cardCounter = 0;

function localId(prefix: string): string {
  cardCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${cardCounter}`;
}

export function statusCard(
  tone: StatusCard['tone'],
  icon: StatusCard['icon'],
  title: string,
  detail?: string,
): StatusCard {
  return {
    kind: 'status',
    id: localId('status'),
    createdAt: Date.now(),
    tone,
    icon,
    title,
    ...(detail ? { detail } : {}),
  };
}

/**
 * Glue between the main process (commands, timers, settings) and the assistant UI state.
 * Everything the user can do in the bar goes through this class so it can be unit tested with a
 * fake bridge and fake voice hooks.
 */
export class AssistantController {
  private autoCloseTimer: number | null = null;
  /** Puts the error orb out: one timer for the error that is shown, so that an older error cannot put out a newer one. */
  private errorTimer: number | null = null;
  private recallOffset = -1;
  private recallDraft = '';
  /** Goes up each time that the list of the saved requests is asked for or let go of, or the requests are said to have changed: a list that was asked for before that, and comes after, is of what was and is not drawn. */
  private historyAsks = 0;
  /** Goes up each time that the saved requests are said to have changed. */
  private historyChanges = 0;
  /** Goes up each time that the page of the saved requests is let go of (it is closed, or the bar is reset): what was begun for the page before is not for what comes after. */
  private historyLetGo = 0;
  /** Goes up each time that the saved requests are cleared on the page: the words of a delete that was asked before are about requests that are not there any more. */
  private historyCleared = 0;
  /** When the bar last went away: a task that ended after that is one the user has not seen. */
  private hiddenAt = Date.now();
  /** Counts the times the bar went away, for any reason: what a showing was to do when it was ready is not for a bar that left. */
  private hideEpoch = 0;
  /**
   * Counts the stops (Esc, a click on the backdrop, the hotkey, a command that closes the bar): a request that was under way
   * is not answered after one. A click away from the bar only hides it, and is not one: the answer that is on its way is still
   * spoken, as it always was.
   */
  private stopEpoch = 0;
  /** Counts the stops that the main process sent to the bar (Esc, "stop", the key that stops the speech): see `submit`. */
  private stopSignals = 0;
  /** Counts the changes of focus mode that main told: an answer to a question that was asked before one is older than it, and is not put over it. */
  private focusTold = 0;
  /** Paints the newest of the looks (the theme and the accent) that the bar is told. */
  private readonly keepLook = createLookKeeper();
  /** Where the voice loop stood once the latest of those stops had been put into it: see `endOlder`. */
  private loopAtStop = 0;
  /** How many requests wait for the main process to answer them: the words of an answer that is made can come before it. */
  private waiting = 0;
  /** What came for an answer before its card was on the bar, by the number of the card: the answer to its request brings the card. */
  private readonly early = new Map<string, StreamEvent>();
  /** The requests by voice in a conversation that wait for the answer of a model to be whole, to say it. */
  private readonly wholeWaiters = new Set<Waiter>();
  /** The answers that the user stopped with the button of their card: what was made stays on the bar, and none of it is said. */
  private readonly stoppedAnswers = new Set<string>();
  private voice: VoiceHooks;
  private readonly palette: PaletteDriver;
  /** The example that a row of the palette put in the field, and whether it was said that it runs as written. */
  private example: { text: string; told: boolean } | null = null;

  constructor(
    private readonly bridge: Bridge<'assistant'>,
    voice: VoiceHooks,
    private readonly store = useAssistantStore,
  ) {
    this.voice = voice;
    this.palette = new PaletteDriver(bridge, store);
  }

  /** Subscribes to main-process events and loads initial data. Returns the cleanup function. */
  async start(): Promise<() => void> {
    const bridge = this.bridge;
    const offs = [
      bridge.on('assistant:show', (event) => void this.onShow(event)),
      bridge.on('assistant:hide', (event) => this.onHide(event.reason)),
      bridge.on(
        'assistant:startListening',
        (event) => void this.voice.startListening(event.source),
      ),
      bridge.on('assistant:stopListening', (event) => this.voice.stopListening(event.submit)),
      // Every stop (Esc, "stop", a Stop button) says this to the bar: the voice loop ends with the speech, and a conversation
      // does not go on listening.
      bridge.on('assistant:stopSpeaking', () => {
        this.stopSignals += 1;
        this.voice.stopSpeaking();
        this.voice.stopListening(false);
        this.loopAtStop = this.voice.loopEpoch();
      }),
      bridge.on('assistant:stream', (event) => this.onStream(event)),
      bridge.on('assistant:timerFired', (event) => this.onTimerFired(event)),
      bridge.on('assistant:cardUpdate', (event) => this.onCardUpdate(event)),
      bridge.on('hive:task', (task) => this.onTask(task)),
      bridge.on('settings:changed', (settings) => this.store.getState().setSettings(settings)),
      bridge.on('guardian:state', (state) =>
        this.store.getState().setPrivateSession(state.privateSession),
      ),
      bridge.on('suggestions:withdrawn', () => this.store.getState().withdrawSuggestion()),
      bridge.on('palette:forget', () => this.palette.clear()),
      bridge.on('focus:changed', (view) => {
        this.focusTold += 1;
        this.store.getState().setFocus(view);
      }),
      bridge.on('guardian:approval', ({ card }) => this.onApproval(card)),
      bridge.on('theme:changed', (look) => this.applyLook(look)),
      bridge.on('assistant:historyChanged', () => this.onHistoryChanged()),
      bridge.on('toast:show', (toast) =>
        showToast({
          title: toast.title,
          tone: toast.tone,
          durationMs: toast.action ? 0 : 5000,
          ...(toast.message ? { message: toast.message } : {}),
          ...(toast.action
            ? {
                action: {
                  label: toast.action.label,
                  onClick: () => {
                    if (toast.action?.id === 'install-update') {
                      void this.bridge.invoke('updates:install').catch(() => undefined);
                    } else {
                      this.openSettings();
                    }
                  },
                },
              }
            : {}),
        }),
      ),
    ];

    const focusAsked = this.focusTold;
    const [settings, info, guardian, focus] = await Promise.all([
      bridge.invoke('settings:get'),
      bridge.invoke('app:info'),
      // The bar works without it: a private session just shows as off.
      bridge.invoke('guardian:status').catch(() => null),
      // And without this: the chip of focus mode is just not there.
      bridge.invoke('focus:status').catch(() => null),
    ]);
    this.store.getState().setSettings(settings);
    if (guardian !== null) this.store.getState().setPrivateSession(guardian.privateSession);
    if (focus !== null && focusAsked === this.focusTold) this.store.getState().setFocus(focus);
    this.applyLook(lookOf(info));
    // The main process counts what a stop interrupts: it is told when the bar starts speaking and when it ends.
    const offSpeaking = this.store.subscribe((state, previous) => {
      if (state.speaking === previous.speaking) return;
      void bridge
        .invoke('assistant:setSpeaking', { speaking: state.speaking })
        .catch(() => undefined);
    });
    return () => {
      for (const off of offs) off();
      offSpeaking();
      this.clearAutoClose();
      this.releaseWaiters();
      this.palette.clear();
    };
  }

  applyLook(look: Appearance): void {
    if (this.keepLook(look)) this.store.getState().setTheme(look.theme);
  }

  // ---- visibility ---------------------------------------------------------------------------

  private async onShow(event: AssistantShowEvent): Promise<void> {
    this.clearAutoClose();
    this.releaseWaiters();
    this.stoppedAnswers.clear();
    const state = this.store.getState();
    this.resetStore();
    state.noteShown(event);
    this.recallOffset = -1;
    const epoch = this.hideEpoch;
    // This showing's own: a newer showing, or the bar going away, takes the page of the saved requests from it (`resetStore`), and what it was to open is not for what shows then.
    const showing = this.historyLetGo;
    // A change of focus mode may have been told while the window was away and lost: the chip is right when the bar is shown.
    void this.refreshFocus();

    // The bar was away while a task went on: it comes back to the task, not to an empty bar.
    await this.restoreTask(epoch);
    // Hidden or closed again before it was ready (Esc, the key pressed twice, a click away), or shown again: what this showing was to do
    // is not wanted any more.
    if (epoch !== this.hideEpoch || showing !== this.historyLetGo) return;
    if (event.view === 'history') {
      await this.openHistory();
    } else if (event.view === 'notes') {
      await this.submit('show my notes', 'chip');
    } else if (event.view === 'timers') {
      await this.submit('show my timers', 'chip');
    } else if (event.view === 'gallery') {
      await this.submit('what can you do', 'chip');
    }
    if (event.listen && epoch === this.hideEpoch) await this.voice.startListening(event.source);
  }

  private onHide(reason: 'blur' | 'hotkey' | 'escape' | 'api'): void {
    this.hideEpoch += 1;
    if (reason !== 'blur') this.stopEpoch += 1;
    this.hiddenAt = Date.now();
    this.clearAutoClose();
    this.releaseWaiters();
    this.palette.clear();
    // What listens is let go of in any case. A stop ends what is under way as well; a click away does not take back the answer to a
    // request by voice that was sent already.
    if (reason === 'blur') this.voice.clickAway();
    else this.voice.stopListening(false);
    this.voice.stopSpeaking();
    this.store.getState().setVisible(false);
  }

  /** A bar that the wake word opened heard no request: it goes away again without a word, unless it holds something or the user went on to another view (History). */
  dismissUnheard(): void {
    const state = this.store.getState();
    const holds =
      state.pinned ||
      state.pending ||
      state.view !== 'home' ||
      state.input !== '' ||
      state.cards.length > 0;
    if (!holds) void this.close('auto').catch(() => undefined);
  }

  /** The renderer asks main to hide the bar (Esc, backdrop click, "close" commands). */
  async close(reason: 'escape' | 'backdrop' | 'auto' | 'command'): Promise<void> {
    this.hideEpoch += 1;
    this.stopEpoch += 1;
    this.clearAutoClose();
    this.releaseWaiters();
    this.palette.clear();
    // Main is asked first. Ending the speech here tells main that the bar stopped speaking, and the stop that Esc asks
    // for has to find the bar speaking to count it; the messages arrive in the order that they were sent.
    const closing = this.bridge.invoke('assistant:close', { reason });
    this.voice.stopSpeaking();
    this.voice.stopListening(false);
    await closing;
  }

  /** Called when the exit animation is finished so main can really hide the window. */
  async acknowledgeHidden(): Promise<void> {
    // The bar may have been shown again before a slow exit animation finished: keep it.
    if (this.store.getState().visible) return;
    this.resetStore();
    await this.bridge.invoke('assistant:hidden');
  }

  /** What the bar holds is let go of, and with it a list of the saved requests that is on its way: it comes when nobody looks, or into the next showing, and is not drawn. */
  private resetStore(): void {
    this.historyAsks += 1;
    this.historyLetGo += 1;
    this.palette.clear();
    this.example = null;
    this.store.getState().reset();
  }

  // ---- submitting ---------------------------------------------------------------------------

  async submitInput(): Promise<void> {
    await this.submit(this.store.getState().input, 'text');
  }

  // ---- the palette (TO-01) ------------------------------------------------------------------

  /** The person typed into the field, which has its new words already. */
  typed(text: string): void {
    this.example = null;
    this.palette.typed(text);
  }

  /** Up or Down in the field while the list is shown; false when the key is the field's own (to bring back an earlier request). */
  movePick(by: 1 | -1): boolean {
    return this.palette.move(by);
  }

  /** Enter in the field: runs the row that the keys picked, or sends what is in the field. */
  async enter(repeated: boolean): Promise<void> {
    const state = this.store.getState();
    // A key that is held down must not run one row, or an example, after another.
    if (repeated && state.settings?.tools.palette === true) return;
    const row = this.palette.picked();
    if (row !== null) return this.runRow(row);
    if (this.example !== null && !this.example.told && state.input === this.example.text) {
      this.example.told = true;
      state.setNotice({
        text: 'That is the example as it is written. Change it, or press Enter again to run it.',
        tone: 'info',
      });
      return;
    }
    await this.submitInput();
  }

  /** Runs a row of the palette (Enter on the picked one, or a click). */
  async runRow(item: PaletteItem): Promise<void> {
    this.palette.clear();
    this.recallOffset = -1;
    this.example = null;
    const state = this.store.getState();
    if (item.kind === 'command') {
      // The example is for the person to finish: it holds names that are only examples.
      state.setInput(item.example);
      this.example = { text: item.example, told: false };
      return;
    }
    state.setInput('');
    if (item.kind === 'settings') this.openSettings(item.page);
    else if (item.kind === 'file') await this.openFound(item.ref);
    else await this.submit(item.text, 'chip');
  }

  private async openFound(ref: string): Promise<void> {
    const result = await this.bridge.invoke('palette:open', { ref }).catch(() => null);
    if (result?.ok === true) return;
    this.store.getState().setNotice({ text: NOT_OPENED[result?.why ?? 'failed'], tone: 'warning' });
  }

  /**
   * Sends a request. A request by voice is answered with the words that the voice loop says (`VoiceReply`), once its answer is
   * whole: the loop plays them when it is its turn, and a stop before that drops them. A request from anywhere else is spoken
   * by the bar itself, and its reply has nothing in it. `superseded` says that the voice loop has gone on to something else
   * (the user asked again, or stopped): what the answer says is shown, and nothing of it acts on what is going on now. A request
   * from anywhere else has no capture that it came from, so it is out of date in the same way when a capture has begun since it
   * was sent: the user is talking, and what they say is the exchange that is answered and said. Its speech is dropped and not held
   * back, as nothing of it is wanted once that exchange is over, and its cards are on the bar.
   */
  async submit(
    text: string,
    source: 'text' | 'voice' | 'chip' | 'circle',
    superseded: () => boolean = () => false,
  ): Promise<VoiceReply> {
    const trimmed = text.trim();
    if (trimmed.length === 0) return NO_REPLY;
    // A request that is not the voice loop's own (typed, a button of a card, a suggestion, an entry of the history) ends what the
    // loop was doing: a conversation does not go on beside it, and the microphone that listens over a spoken answer is let go of
    // (an answer that is cut never says that it was said, so nothing else would end that listening).
    if (source !== 'voice') this.voice.stopListening(false);
    this.clearAutoClose();
    this.recallOffset = -1;
    const state = this.store.getState();
    state.setInput('');
    this.palette.clear();
    this.example = null;
    state.setNotice(null);
    state.setPending(true);
    state.setOrb('thinking');
    this.voice.stopSpeaking();
    const epoch = this.stopEpoch;
    const stops = this.stopSignals;
    const begun = this.voice.capturesBegun();
    const outdated =
      source === 'voice' ? superseded : () => superseded() || this.voice.capturesBegun() !== begun;
    this.waiting += 1;

    try {
      const result = await this.bridge.invoke('assistant:submit', { text: trimmed, source });
      // The bar was closed or stopped while the request was under way (Esc, a click on the backdrop, the hotkey): the answer is
      // not for this bar any more. It is not spoken, shown or acted on: the next showing starts empty, and the request is in
      // the history. (A click away only hides the bar: the answer is still spoken, and is not held back by it.)
      if (epoch !== this.stopEpoch) return NO_REPLY;
      if (outdated()) {
        // What the older request came to is on the screen, but it does not close the bar, speak, quiet the orb or wipe the words of
        // the capture that is open now.
        const older = this.store.getState();
        older.setPending(false);
        older.addCards(result.cards);
        this.replayEarly(result.cards);
        return await this.endOlder(result, stops);
      }
      const next = this.store.getState();
      next.setPending(false);
      next.setTranscript({ partial: '' });
      next.addCards(result.cards);
      this.replayEarly(result.cards);
      if (result.pin) await this.setPinned(true);
      // The pin takes a round trip to the main process, in which the bar can be closed too, and the voice loop can go on (the user
      // asks again): what is left of the request is then no more than it is for any older one.
      if (epoch !== this.stopEpoch) return NO_REPLY;
      if (outdated()) return await this.endOlder(result, stops);

      const byVoice = source === 'voice';
      const wantsSpeech = next.settings?.voice.ttsEnabled ?? true;
      // The answer of a model stays text, unless the user is in a conversation: then it is said, once it is whole.
      const making =
        byVoice && wantsSpeech && this.store.getState().conversation
          ? streamingAnswer(result.cards)
          : null;
      let reply = NO_REPLY;
      if (result.speech && wantsSpeech) {
        if (byVoice) reply = { speech: result.speech };
        else this.voice.speak(result.speech);
      } else if (making === null) {
        next.setOrb('idle');
      }
      if (result.closeNow) {
        await this.close('command');
        return NO_REPLY;
      }
      // In a conversation the next request is on its way: the bar stays.
      if (result.autoCloseMs && !result.pin && !this.store.getState().conversation) {
        this.scheduleAutoClose(result.autoCloseMs);
      }
      return making === null ? reply : await this.sayWhole(making.id, epoch, outdated);
    } catch (error) {
      if (epoch !== this.stopEpoch) return NO_REPLY;
      const failed = this.store.getState();
      failed.setPending(false);
      const card = statusCard(
        'error',
        'error',
        'Something went wrong',
        error instanceof Error ? error.message : undefined,
      );
      if (outdated()) {
        // What the older request came to is on the screen, but it does not sound, show on the orb or quiet the capture that is
        // open now, as an answer of it does not either.
        failed.addCards([card]);
        return NO_REPLY;
      }
      failed.setOrb('error');
      failed.addCards([card]);
      this.voice.playEarcon('error');
      // Only the error is put out: whatever took the orb meanwhile (a capture that began) keeps it. The timer of an error that was
      // shown before is let go of: it would put this one out at the time of the older one, and not after its own 900 ms.
      if (this.errorTimer !== null) window.clearTimeout(this.errorTimer);
      this.errorTimer = window.setTimeout(() => {
        this.errorTimer = null;
        const now = this.store.getState();
        if (now.orb === 'error') now.setOrb('idle');
      }, 900);
      return NO_REPLY;
    } finally {
      this.waiting -= 1;
      // What was kept for a card that no request brought is nobody's.
      if (this.waiting === 0) this.early.clear();
    }
  }

  /**
   * What is left to do for a request by voice that the voice loop has gone on from, once what it came to is on the screen: nothing, but
   * for a command that closes the bar when a stop of the main process came while it was under way. A spoken "stop" is that: the stop
   * that it sends to the bar ends the loop before its own answer is back, so that its answer always finds the loop gone on, and the
   * close that it asks for is all that is left of it. A capture of its own (the user asked again after the stop) is not cut by it,
   * whether its microphone has opened or not: that capture moved the voice loop after the stop, and the close is for a loop that
   * nothing has moved since.
   */
  private async endOlder(result: SubmitResult, stops: number): Promise<VoiceReply> {
    if (
      result.closeNow &&
      this.stopSignals !== stops &&
      this.voice.loopEpoch() === this.loopAtStop
    ) {
      await this.close('command');
    }
    return NO_REPLY;
  }

  /** The words of the answer of a model once it is whole, for a conversation to say: none when it failed, was only code, or was stopped. */
  private async sayWhole(
    cardId: string,
    epoch: number,
    superseded: () => boolean,
  ): Promise<VoiceReply> {
    const whole = await this.untilWhole(cardId);
    if (!whole || epoch !== this.stopEpoch || superseded()) return NO_REPLY;
    const card = this.store.getState().cards.find((candidate) => candidate.id === cardId);
    const said = card?.kind === 'answer' && !card.error && !this.stoppedAnswers.has(cardId);
    const speech = said ? spokenAnswer(card.markdown) : '';
    if (speech === '') {
      this.store.getState().setOrb('idle');
      return NO_REPLY;
    }
    return { speech };
  }

  /** Resolves with true when the answer is whole (or failed, or stopped), and with false when nobody wants it any more, or nothing came for it in a long time. */
  private untilWhole(cardId: string): Promise<boolean> {
    const card = this.store.getState().cards.find((candidate) => candidate.id === cardId);
    // It can be over already: the pin takes a round trip in which the rest of the answer comes, or the user stops it, and main does
    // not always say that it ended.
    if (card?.kind !== 'answer' || !card.streaming || this.stoppedAnswers.has(cardId)) {
      return Promise.resolve(card?.kind === 'answer');
    }
    return new Promise((resolve) => {
      // The words that came while the bar did not wait yet (the pin takes a round trip) are words of the answer: it has begun.
      const waiter: Waiter = { cardId, resolve, timer: 0, begun: card.markdown !== '' };
      this.wholeWaiters.add(waiter);
      this.giveUpLater(waiter);
    });
  }

  /**
   * The wait for an answer is given up when nothing has come for it for a long time: a stream that was lost would hold a conversation
   * for ever. Before its first words the time is the one that a provider is given to begin an answer (a model on this PC is loaded from
   * disk on the first question); after them, the time between words.
   */
  private giveUpLater(waiter: Waiter): void {
    window.clearTimeout(waiter.timer);
    waiter.timer = window.setTimeout(
      () => {
        this.wholeWaiters.delete(waiter);
        waiter.resolve(false);
      },
      waiter.begun ? ANSWER_IDLE_MS : ANSWER_FIRST_MS,
    );
  }

  /** What waits for the answer `cardId` is let go of (for any answer when none is named): `whole` says whether it is whole, or the wait is given up. */
  private releaseWaiters(cardId?: string, whole = false): void {
    for (const waiter of [...this.wholeWaiters]) {
      if (cardId !== undefined && waiter.cardId !== cardId) continue;
      window.clearTimeout(waiter.timer);
      this.wholeWaiters.delete(waiter);
      waiter.resolve(whole);
    }
  }

  /**
   * The words of an answer that is made can reach the bar before the answer to the request that made it (an answer that fails at
   * once is the likely one): they are kept, as far as a request waits for its answer, until its card is there.
   */
  private keepEarly(event: StreamEvent): void {
    if (this.waiting === 0) return;
    const before = this.early.get(event.cardId);
    if (before === undefined && this.early.size >= EARLY_ANSWERS) {
      const oldest = this.early.keys().next();
      if (!oldest.done) this.early.delete(oldest.value);
    }
    this.early.set(event.cardId, before === undefined ? event : joined(before, event));
  }

  /** What came for the answers of a reply before their cards is given to the cards, now that they are on the bar. */
  private replayEarly(cards: readonly Card[]): void {
    for (const card of cards) {
      if (card.kind !== 'answer') continue;
      const event = this.early.get(card.id);
      if (event === undefined) continue;
      this.early.delete(card.id);
      this.onStream(event);
    }
  }

  // ---- cards --------------------------------------------------------------------------------

  /** An agent needs permission: the card goes into the bar, which stays open until it is answered. */
  private onApproval(card: ConfirmCard): void {
    // Whatever was about to close the bar (a finished command) must not do it while a question is open.
    this.clearAutoClose();
    const state = this.store.getState();
    state.addCards([card]);
    state.setPinned(true);
  }

  async confirm(confirmId: string): Promise<void> {
    const matches = (card: Card): boolean => 'confirmId' in card && card.confirmId === confirmId;
    // Allowing a step of an agent is not the step being done: the card must not say "Done".
    const forAgent = this.store
      .getState()
      .cards.some(
        (card) => card.kind === 'confirm' && card.action === 'agent-action' && matches(card),
      );
    try {
      const outcome = await this.bridge.invoke('assistant:confirm', { confirmId });
      const state = this.store.getState();
      switch (outcome.status) {
        case 'countdown':
          state.replaceCard(matches, outcome.card);
          break;
        case 'executed':
          state.replaceCard(
            matches,
            // An action that says what it did (the files that were moved) is what the card becomes.
            outcome.card ??
              (forAgent
                ? statusCard('neutral', 'check', 'Allowed')
                : statusCard('success', 'check', 'Done')),
          );
          break;
        case 'failed':
          state.replaceCard(
            matches,
            statusCard('error', 'error', 'That did not work', outcome.message),
          );
          break;
        case 'stopped':
          // The stop ended it while it ran: it did not fail.
          state.replaceCard(matches, statusCard('neutral', 'stop', 'Stopped', outcome.message));
          break;
        case 'unknown':
          state.replaceCard(
            matches,
            statusCard(
              'warning',
              'info',
              'That request expired',
              forAgent ? 'Nothing was done.' : 'Ask me again if you still want it.',
            ),
          );
          break;
      }
    } catch (error) {
      this.store
        .getState()
        .replaceCard(
          matches,
          statusCard(
            'error',
            'error',
            'That did not work',
            error instanceof Error ? error.message : undefined,
          ),
        );
    }
  }

  async cancelConfirm(confirmId: string): Promise<void> {
    const matches = (card: Card): boolean => 'confirmId' in card && card.confirmId === confirmId;
    await this.bridge.invoke('assistant:cancelPending', { confirmId }).catch(() => undefined);
    this.store.getState().replaceCard(matches, statusCard('neutral', 'stop', 'Cancelled'));
  }

  async cancelTimer(card: TimerCard): Promise<void> {
    await this.bridge.invoke('assistant:cancelTimer', { id: card.timerId }).catch(() => undefined);
    this.store
      .getState()
      .replaceCard((candidate) => candidate.id === card.id, { ...card, state: 'cancelled' });
  }

  async runAction(action: CardAction): Promise<void> {
    if (action.type === 'command') {
      await this.submit(action.text, 'chip');
      return;
    }
    const ok = await this.bridge.invoke('assistant:cardAction', { action }).catch(() => false);
    if (!ok) showToast({ title: "I couldn't open that", tone: 'warning' });
  }

  async copyCard(card: Card): Promise<void> {
    await this.copyText(describeCard(card));
  }

  async copyText(text: string): Promise<void> {
    await this.bridge.invoke('app:copyText', { text });
    showToast({ title: 'Copied to clipboard', tone: 'success', durationMs: 1800 });
  }

  async openUrl(url: string): Promise<void> {
    const ok = await this.bridge.invoke('app:openExternal', { url }).catch(() => false);
    if (!ok) showToast({ title: "I couldn't open that link", tone: 'warning' });
  }

  async stopStream(cardId: string): Promise<void> {
    // The main process reports an abort as the end of the answer, which would be taken for an answer that is whole, and said: what
    // the user stopped is not, and nothing waits for an end of it (main may not report one, or not before the pin that is under way).
    this.stoppedAnswers.add(cardId);
    this.releaseWaiters(cardId, true);
    await this.bridge.invoke('assistant:stopStream', { cardId });
    this.store.getState().finishAnswer(cardId);
  }

  // ---- tasks of the Queen ---------------------------------------------------------------------

  /** Pauses, resumes or cancels the task of a card. */
  async controlTask(taskId: string, action: TaskControl): Promise<void> {
    const ok = await this.bridge
      .invoke('hive:control', { taskId, action })
      .then((ack) => ack.ok)
      .catch(() => false);
    if (!ok) showToast({ title: 'That task is not running any more', tone: 'warning' });
  }

  /**
   * Asks the main process to keep the task of a card as a workflow. Only the card is named: the main process makes the draft from what it kept of the task and asks the user in a window of Windows, and
   * the answer says whether it was kept, never what the draft holds. A request that fails is an answer that something went wrong.
   */
  async keepTask(taskId: string): Promise<WorkflowSaveTaskAnswer> {
    try {
      return await this.bridge.invoke('workflows:saveTask', { taskId });
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  }

  /** Adds to the request of a task that runs. True when the task took it. */
  async amendTask(taskId: string, text: string): Promise<boolean> {
    const ok = await this.bridge
      .invoke('hive:amend', { taskId, text })
      .then((ack) => ack.ok)
      .catch(() => false);
    if (!ok) showToast({ title: "I couldn't add that to the task", tone: 'warning' });
    return ok;
  }

  /** Answers the question of the Queen that has this number, or turns it down with null. True when the task took it. */
  async answerTask(taskId: string, questionId: number, text: string | null): Promise<boolean> {
    const ok = await this.bridge
      .invoke('hive:answer', { taskId, questionId, text })
      .then((ack) => ack.ok)
      .catch(() => false);
    if (!ok) showToast({ title: 'That question is not open any more', tone: 'warning' });
    return ok;
  }

  /** The user answers the question of a task out loud: what the voice loop hears next is that answer. */
  async answerByVoice(taskId: string, questionId: number): Promise<void> {
    await this.voice.listenForAnswer(taskId, questionId);
  }

  /** Starts or ends a private session: while it lasts, what you ask is not saved. */
  async togglePrivate(): Promise<void> {
    const on = !this.store.getState().privateSession;
    try {
      const state = await this.bridge.invoke('guardian:setPrivate', { on });
      this.store.getState().setPrivateSession(state.privateSession);
    } catch {
      showToast({ title: "I couldn't change the private session", tone: 'warning' });
    }
  }

  async setPinned(pinned: boolean): Promise<void> {
    this.store.getState().setPinned(pinned);
    await this.bridge.invoke('assistant:setPinned', { pinned });
  }

  async togglePinned(): Promise<void> {
    await this.setPinned(!this.store.getState().pinned);
  }

  openSettings(section?: PaletteSettingsPage): void {
    void this.bridge.invoke('window:openSettings', section ? { section } : {});
  }

  // ---- what Beekeeper noticed about how apps are opened (ME-14) ------------------------------

  /** Whether Beekeeper has something to point out now: the offer, or none (also when the main process cannot be asked). */
  async suggestionOffer(): Promise<SuggestionOffer | null> {
    const offer = await this.bridge.invoke('suggestions:next').catch(() => null);
    // What is not an offer (a bridge that answers nothing) is none.
    return typeof offer?.id === 'string' ? offer : null;
  }

  /** Says that the card of the offer is on the bar: true when the main process kept it, and the card may stay. */
  async suggestionShown(id: string): Promise<boolean> {
    const result = await this.bridge.invoke('suggestions:shown', { id }).catch(() => null);
    return result?.ok === true;
  }

  /**
   * What the user answered to the card. The card is gone at once. When Not now or Not again could not be kept (the disk refused, what came of it is not known, or the main process could not be asked) the user is told, since what they chose was not done
   * and the card may come back; a refusal that only says that the offer or the switch had gone is nothing to tell. Look at it opens Settings whatever came of the bookkeeping: the click is the user's own, and nothing is said of it.
   */
  async suggestionAnswer(id: string, answer: SuggestionAnswer): Promise<void> {
    const result = await this.bridge.invoke('suggestions:answer', { id, answer }).catch(() => null);
    if (answer === 'accept' || result?.ok === true) return;
    const reason = result?.ok === false ? result.reason : undefined;
    const unsaved = reason !== undefined && NOT_SAVED.has(reason);
    if (!unsaved && reason !== undefined && reason !== 'unknown-outcome') return;
    showToast({
      title: SUGGESTION_WORDS.notKept.title,
      message: unsaved ? SUGGESTION_WORDS.notKept.unsaved : SUGGESTION_WORDS.notKept.unknown,
      tone: 'warning',
      durationMs: 0,
      action: { label: SUGGESTION_WORDS.notKept.action, onClick: () => this.openSettings() },
    });
  }

  // ---- history ------------------------------------------------------------------------------

  async openHistory(): Promise<void> {
    const state = this.store.getState();
    state.setHistoryQuery('');
    state.setHistoryFilter('all');
    const letGo = this.historyLetGo;
    // The requests may change while the list is on its way (a clear in Settings): the list that comes is then dropped, and is asked for again, so that the page does not open on an empty list that is
    // empty for want of that. It is the change that is waited for, and a few times at most.
    for (
      let tries = 0, seen = -1;
      seen !== this.historyChanges && letGo === this.historyLetGo && tries < 3;
      tries += 1
    ) {
      seen = this.historyChanges;
      await this.loadHistory();
    }
    // The bar was hidden or shown again, or the page was closed, while the list was on its way: that opening is over, and what shows now is not its to put on the page.
    if (letGo !== this.historyLetGo) return;
    this.store.getState().setView('history');
  }

  /**
   * The whole list of the saved requests (the history keeps 200). The page makes the conversations of all of it, and only then searches and filters what it has made, so that a search never
   * splits a conversation; the main process is never given the words of a search (ME-03, ME-09).
   */
  async loadHistory(): Promise<void> {
    const ask = (this.historyAsks += 1);
    const list = await this.bridge.invoke('assistant:history', { limit: HISTORY_SHOWN });
    // A list that was asked for before the requests changed, or before the page let go of them, and comes after, is of what was: it is not drawn.
    if (ask !== this.historyAsks) return;
    this.store.getState().setHistory(list.entries);
  }

  setHistoryQuery(query: string): void {
    this.store.getState().setHistoryQuery(query);
  }

  setHistoryFilter(filter: HistoryFilter): void {
    this.store.getState().setHistoryFilter(filter);
  }

  /**
   * Deletes requests from the history by the names that the page drew them with (a request that came into a conversation since is not one of them), and tells what came of it in the words of the page, with the
   * count of what is shown. Says whether it was done. The list is asked for again whatever came of it, so that what is drawn is what the history holds; a delete that could not be made says why in a notice
   * (the words are the main process's: they say that nothing was deleted, or that a copy is left).
   */
  async deleteHistory(ids: readonly string[]): Promise<boolean> {
    const letGo = this.historyLetGo;
    const cleared = this.historyCleared;
    let said: string | null = null;
    try {
      const result = await this.bridge.invoke('assistant:deleteHistory', { ids: [...ids] });
      said = deletedWords(result.removed, result.saved);
    } catch (error) {
      showToast({
        title: 'Could not finish deleting',
        message: friendlyError(error, 'Beekeeper could not delete that. Try again in a moment.'),
        tone: 'warning',
      });
    }
    // The page was let go of while the delete was made (it was closed, the bar was hidden or shown again): there is no page to draw the list or the words on, and the bar holds none of the requests.
    if (letGo !== this.historyLetGo) return said !== null;
    const ask = (this.historyAsks += 1);
    let entries: HistoryEntry[] | null = null;
    try {
      entries = (await this.bridge.invoke('assistant:history', { limit: HISTORY_SHOWN })).entries;
    } catch {
      // The history could not be asked: what was deleted is not drawn again, whatever the history says of it.
    }
    if (letGo !== this.historyLetGo) return said !== null;
    // A clear that was made after this delete was asked took what it was about: what is told on the page is then the clear, and not this.
    const words = cleared === this.historyCleared ? said : this.store.getState().historySaid;
    if (ask !== this.historyAsks) {
      // The requests changed again meanwhile, and the list that that asked for is the one that is drawn: what is told of this delete is told all the same.
      this.store.getState().setHistorySaid(words);
    } else if (entries !== null) {
      this.store.getState().setHistoryDeleted(entries, words);
    } else {
      const left =
        said === null
          ? this.store.getState().history
          : this.store.getState().history.filter((entry) => !ids.includes(entry.id));
      this.store.getState().setHistoryDeleted(left, words);
    }
    return said !== null;
  }

  async clearHistory(): Promise<void> {
    const letGo = this.historyLetGo;
    try {
      await this.bridge.invoke('assistant:clearHistory');
    } catch (error) {
      showToast({
        title: 'Could not finish clearing',
        message: friendlyError(
          error,
          'Beekeeper could not clear the history. Try again in a moment.',
        ),
        tone: 'warning',
      });
      // It may have been cleared all the same (a copy of the file that could not be taken away is what the words may say): what is drawn is what the history holds, unless the page was let go of.
      if (letGo === this.historyLetGo) await this.loadHistory().catch(() => undefined);
      return;
    }
    if (letGo === this.historyLetGo) {
      this.historyCleared += 1;
      this.store.getState().setHistoryDeleted([], CLEARED_WORDS);
    }
    showToast({ title: 'History cleared', tone: 'success', durationMs: 1800 });
  }

  /** The page is closed: the requests are let go of, so that their words are not held by the bar when nobody looks at them, and a list that was asked for and has not come is not drawn when it does. */
  closeHistory(): void {
    this.historyAsks += 1;
    this.historyLetGo += 1;
    const state = this.store.getState();
    state.setView('home');
    state.setHistory([]);
  }

  /**
   * The saved requests changed (they were cleared in Settings, or deleted, while the bar is open on its History, pinned perhaps): what the bar holds of them is out of date, and what was asked for before
   * is of what was. The page that is open asks again; when it is not open, or the history cannot be asked, the bar holds nothing of them.
   */
  private onHistoryChanged(): void {
    this.historyAsks += 1;
    this.historyChanges += 1;
    const state = this.store.getState();
    if (state.view !== 'history') {
      state.setHistory([]);
      return;
    }
    void this.loadHistory().catch(() => this.store.getState().setHistory([]));
  }

  /** Up-arrow recall of earlier inputs (Down walks back to the draft). */
  async recallPrevious(): Promise<void> {
    this.palette.clear();
    this.example = null;
    const state = this.store.getState();
    if (this.recallOffset === -1) this.recallDraft = state.input;
    const text = await this.bridge.invoke('assistant:recall', { offset: this.recallOffset + 1 });
    if (text === null) return;
    this.recallOffset += 1;
    this.store.getState().setInput(text);
  }

  async recallNext(): Promise<void> {
    if (this.recallOffset < 0) return;
    this.palette.clear();
    this.example = null;
    this.recallOffset -= 1;
    if (this.recallOffset < 0) {
      this.store.getState().setInput(this.recallDraft);
      return;
    }
    const text = await this.bridge.invoke('assistant:recall', { offset: this.recallOffset });
    this.store.getState().setInput(text ?? this.recallDraft);
  }

  // ---- main-process events ------------------------------------------------------------------

  private onStream(event: StreamEvent): void {
    const state = this.store.getState();
    // The words of an answer are for the card that they were made for, on the bar that is open: what comes for a card that is not
    // there (an older bar, a request that was stopped) or after the bar went away is nobody's, and makes no sound. A card that is
    // not there yet may be on its way, in the answer to the request that made it.
    if (!state.visible) return;
    if (!state.cards.some((card) => card.kind === 'answer' && card.id === event.cardId)) {
      this.keepEarly(event);
      return;
    }
    for (const waiter of this.wholeWaiters) {
      if (waiter.cardId !== event.cardId) continue;
      // The model that was chosen, and the notice of a fallback, come before the provider has answered: only words show that the
      // answer has begun. What an end or an error does is to release the wait, below.
      if (event.delta) waiter.begun = true;
      this.giveUpLater(waiter);
    }
    if (event.model || event.notice) {
      state.noteAnswerSource(event.cardId, {
        ...(event.model ? { model: event.model } : {}),
        ...(event.notice ? { notice: event.notice } : {}),
      });
    }
    if (event.delta) state.appendAnswer(event.cardId, event.delta);
    if (event.done || event.error) {
      state.finishAnswer(event.cardId, event.error);
      if (event.error) this.voice.playEarcon('error');
      this.releaseWaiters(event.cardId, true);
    }
  }

  private onTimerFired({ timer, missed }: TimerFiredEvent): void {
    const card: TimerCard = {
      kind: 'timer',
      id: localId('timer'),
      createdAt: Date.now(),
      timerId: timer.id,
      timerType: timer.type,
      label: missed ? `${timer.label} (missed)` : timer.label,
      durationMs: timer.durationMs,
      startedAt: timer.startedAt,
      endsAt: timer.endsAt,
      state: 'done',
    };
    const state = this.store.getState();
    state.replaceCard(
      (existing) => existing.kind === 'timer' && existing.timerId === timer.id,
      null,
    );
    state.addCards([card]);
    void this.setPinned(true);
    this.voice.playEarcon('chime');
  }

  private onCardUpdate(event: CardUpdateEvent): void {
    this.store
      .getState()
      .replaceCard(
        (card) => 'confirmId' in card && card.confirmId === event.confirmId,
        event.replacement,
      );
  }

  private onTask(task: TaskView): void {
    const state = this.store.getState();
    const before = state.cards.find((card) => card.kind === 'task' && card.task.id === task.id);
    const finished = isTaskFinished(task.state);
    // A task can end with no card on the bar that is open (the answer to its request has not come yet): the user is
    // there and no notification is sent, so how it ended is shown, as it is for a bar that comes back to such a task.
    const endsInFront =
      before === undefined && finished && state.visible && this.endedAfterBarLeft(task);
    if (endsInFront) state.addCards([taskCardOf(task)]);
    else state.upsertTask(task);
    // The question of a task, or its end, is for the user: keep the bar open until they have seen it.
    if (task.question !== undefined || finished) this.clearAutoClose();
    const justEnded =
      finished && (endsInFront || (before?.kind === 'task' && !isTaskFinished(before.task.state)));
    if (justEnded) this.voice.playEarcon(task.state === 'succeeded' ? 'chime' : 'error');
  }

  /** Whether a task ended after the bar last went away: an end that the user has not seen. */
  private endedAfterBarLeft(task: TaskView): boolean {
    return task.endedAt !== undefined && task.endedAt >= this.hiddenAt;
  }

  /** Where focus mode stands, asked of main: a change may have been told while the window was away and lost. The bar goes on without it. */
  private async refreshFocus(): Promise<void> {
    const asked = this.focusTold;
    try {
      const view = await this.bridge.invoke('focus:status');
      // A change that main told while the question was on its way is newer than the answer.
      if (asked === this.focusTold) this.store.getState().setFocus(view);
    } catch {
      // The chip keeps what it showed.
    }
  }

  /** The person pressed the button of the chip: main ends focus mode (whatever the switch and read-only mode say) and tells where it stands. */
  async endFocus(): Promise<void> {
    const asked = this.focusTold;
    try {
      const view = await this.bridge.invoke('focus:end');
      if (asked === this.focusTold) this.store.getState().setFocus(view);
    } catch {
      this.store.getState().setNotice({ text: 'Could not end focus mode.', tone: 'error' });
    }
  }

  /** A task that still goes on, or that ended while the bar was away, is shown again, and keeps the bar open. */
  private async restoreTask(epoch: number): Promise<void> {
    const tasks = await this.bridge.invoke('hive:tasks').catch(() => []);
    // The bar went away while the main process was asked: this showing is over, and what it was told is no more than a view of
    // the task from before, which must not be put in front of the one that the next showing gets.
    if (epoch !== this.hideEpoch) return;
    const task = tasks[0];
    if (task === undefined) return;
    if (!isTaskFinished(task.state) || this.endedAfterBarLeft(task)) {
      this.store.getState().addCards([taskCardOf(task)]);
      // Showing the bar took the pin away: a click elsewhere would hide the controls and the question of a task
      // that goes on, and the question is not notified again.
      await this.setPinned(true).catch(() => undefined);
    }
  }

  // ---- auto close ---------------------------------------------------------------------------

  private scheduleAutoClose(delayMs: number): void {
    this.clearAutoClose();
    const attempt = (): void => {
      const state = this.store.getState();
      // Never close while the user is talking, listening or the bar is pinned, and not in the middle of a conversation.
      if (state.pinned || state.listening || state.pending || state.conversation || state.live)
        return;
      if (state.speaking || state.input.length > 0) {
        this.autoCloseTimer = window.setTimeout(attempt, AUTO_CLOSE_SETTLE_MS * 4);
        return;
      }
      void this.close('auto');
    };
    this.autoCloseTimer = window.setTimeout(attempt, delayMs);
  }

  private clearAutoClose(): void {
    if (this.autoCloseTimer !== null) {
      window.clearTimeout(this.autoCloseTimer);
      this.autoCloseTimer = null;
    }
  }
}
