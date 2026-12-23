import { create } from 'zustand';
import type { Card, HistoryEntry } from '@shared/cards';
import type { PaletteItem } from '@shared/hive/tools/palette';
import type { FocusView } from '@shared/hive/tools/focus/ipc';
import { isTaskFinished, taskCardOf, type TaskView } from '@shared/hive/task';
import type { AssistantShowEvent } from '@shared/ipc/types';
import type { SettingsViewFor } from '@shared/settingsViews';
import type { OrbState } from '@renderer/components/orbMath';

/** The settings as far as the main process gives them to the bar. */
export type AssistantSettings = SettingsViewFor<'assistant'>;

export type AssistantView = 'home' | 'history';

/** Which of the ways that a request was said the list of the saved requests shows (ME-09). */
export type HistoryFilter = 'all' | 'tasks' | HistoryEntry['source'];

export interface TranscriptState {
  /** Words still being recognised (live, replaced on every partial result). */
  partial: string;
  /** Locked-in text of the last finished utterance. */
  final: string;
}

export interface Notice {
  text: string;
  tone?: 'info' | 'warning' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

/** A live conversation (LV-02): the microphone streams to `host` while its answers play. */
export interface LiveView {
  state: 'connecting' | 'on';
  host: string | null;
  /** The words of the model's last answer. Data: shown as text. */
  words: string;
}

/** The rows of the palette (TO-01) for `text`, and the one that the keys picked. */
export interface PaletteView {
  /** The words that the rows are for: they are run only while these are what is in the field. */
  text: string;
  items: PaletteItem[];
  pick: string | null;
}

export interface AssistantState {
  /** Drives the enter/exit animation of the bar. */
  visible: boolean;
  view: AssistantView;
  orb: OrbState;
  input: string;
  /** What the palette lists under the field for the words that were typed, while it is on. */
  palette: PaletteView | null;
  listening: boolean;
  speaking: boolean;
  /** The voice loop is a conversation: it listens again after every answer until it is ended. The voice system keeps this in step with it. */
  conversation: boolean;
  /** A live conversation is being connected or is on (the voice system keeps this). `listening` is not used for it. */
  live: LiveView | null;
  /** The voice loop listens for the answer to this question of a task (the next words are that answer, and no request). */
  answering: { taskId: string; questionId: number } | null;
  pending: boolean;
  pinned: boolean;
  transcript: TranscriptState;
  cards: Card[];
  /** The whole list of the saved requests (the history keeps 200), newest first: the conversations are made of all of it, and the search and the filter only choose what is shown. */
  history: HistoryEntry[];
  historyQuery: string;
  historyFilter: HistoryFilter;
  /** What was told of the last delete, until the search or the filter changes: it is read out with the count of what is shown. */
  historySaid: string | null;
  settings: AssistantSettings | null;
  theme: 'light' | 'dark';
  /** A private session is on: what you ask is not saved. Lives in the main process; this mirrors it. */
  privateSession: boolean;
  /** Where focus mode stands (TO-16): when it ends, and what it does of the windows. Lives in the main process; this mirrors it, for the chip. */
  focus: FocusView;
  /** Notice shown under the cards (mic problems, model download hints). */
  notice: Notice | null;
  /** Grows each time that learning or the suggestions are switched off, a private session begins or the main process withdraws the offer: a card of what was noticed (ME-14) that was asked for before is void. */
  suggestionVoids: number;
  /** Increments on every TTS word boundary; the orb pulses on change. */
  pulse: number;
  /** Increments whenever the bar is shown; used to refocus the input. */
  showCount: number;
  /** Increments when something that held the focus goes away: the input takes it, unless something else did. */
  focusLost: number;
  lastShow: AssistantShowEvent | null;
}

export interface AssistantActions {
  setVisible: (visible: boolean) => void;
  setView: (view: AssistantView) => void;
  setOrb: (orb: OrbState) => void;
  setInput: (input: string) => void;
  setPalette: (palette: PaletteView | null) => void;
  setListening: (listening: boolean) => void;
  setSpeaking: (speaking: boolean) => void;
  setConversation: (conversation: boolean) => void;
  setLive: (live: LiveView | null) => void;
  setAnswering: (answering: AssistantState['answering']) => void;
  setPending: (pending: boolean) => void;
  setPinned: (pinned: boolean) => void;
  setTranscript: (transcript: Partial<TranscriptState>) => void;
  setSettings: (settings: AssistantSettings) => void;
  setTheme: (theme: 'light' | 'dark') => void;
  setPrivateSession: (on: boolean) => void;
  /** The main process withdrew what was offered (ME-14). */
  withdrawSuggestion: () => void;
  setFocus: (focus: FocusView) => void;
  setNotice: (notice: Notice | null) => void;
  addCards: (cards: Card[]) => void;
  replaceCard: (match: (card: Card) => boolean, replacement: Card | null) => void;
  /** The newest view of a task goes into its card; a task that runs and has no card yet gets one. */
  upsertTask: (task: TaskView) => void;
  appendAnswer: (cardId: string, delta: string) => void;
  /** Which model is answering (it changes when another takes over), and why it changed. */
  noteAnswerSource: (cardId: string, source: { model?: string; notice?: string }) => void;
  finishAnswer: (cardId: string, error?: string) => void;
  clearCards: () => void;
  removeCard: (cardId: string) => void;
  setHistory: (entries: HistoryEntry[]) => void;
  setHistoryQuery: (query: string) => void;
  setHistoryFilter: (filter: HistoryFilter) => void;
  /** The list as it is after a delete, and what was told of it, in one change, so that what is read out is not first the count and then the words. */
  setHistoryDeleted: (entries: HistoryEntry[], said: string | null) => void;
  /** What was told of a delete, when the list that it was told with is not the one that is drawn. */
  setHistorySaid: (said: string | null) => void;
  pulseOrb: () => void;
  noteShown: (event: AssistantShowEvent) => void;
  restoreFocus: () => void;
  reset: () => void;
}

/**
 * The rows of the palette that are on the screen, or null: while the palette is on, the bar is on its home, and it neither listens nor works. What a key or a click runs is only
 * ever one of these.
 */
export function shownPalette(state: AssistantState): PaletteView | null {
  const { palette, input, settings, listening, live, pending, view } = state;
  const away =
    settings?.tools.palette !== true ||
    listening ||
    live !== null ||
    pending ||
    view !== 'home' ||
    input === '';
  return away || palette === null || palette.items.length === 0 ? null : palette;
}

const MAX_CARDS = 12;

const suggests = (settings: AssistantSettings | null): boolean =>
  settings?.memory.learn === true && settings.memory.suggestions === true;

/** What the cap must not push out: a task that goes on, and a question that still waits for the user's answer. */
function mustStay(card: Card): boolean {
  return card.kind === 'confirm' || (card.kind === 'task' && !isTaskFinished(card.task.state));
}

/**
 * Keeps the newest cards up to the cap, and the cards that must stay besides, in their order: a long task must not
 * push out its own card (with Pause, Cancel and its question), nor a permission that nobody has answered yet.
 */
function capped(cards: Card[]): Card[] {
  let leaving = cards.length - MAX_CARDS;
  if (leaving <= 0) return cards;
  // The oldest of the others go first.
  return cards.filter((card) => {
    if (leaving > 0 && !mustStay(card)) {
      leaving -= 1;
      return false;
    }
    return true;
  });
}

const initial: AssistantState = {
  visible: false,
  view: 'home',
  orb: 'idle',
  input: '',
  palette: null,
  listening: false,
  speaking: false,
  conversation: false,
  live: null,
  answering: null,
  pending: false,
  pinned: false,
  transcript: { partial: '', final: '' },
  cards: [],
  history: [],
  historyQuery: '',
  historyFilter: 'all',
  historySaid: null,
  settings: null,
  theme: 'dark',
  privateSession: false,
  focus: { active: false },
  notice: null,
  suggestionVoids: 0,
  pulse: 0,
  showCount: 0,
  focusLost: 0,
  lastShow: null,
};

export const useAssistantStore = create<AssistantState & AssistantActions>()((set) => ({
  ...initial,
  setVisible: (visible) => set({ visible }),
  setView: (view) => set({ view }),
  setOrb: (orb) => set({ orb }),
  setInput: (input) => set({ input }),
  setPalette: (palette) => set({ palette }),
  setListening: (listening) => set({ listening }),
  setSpeaking: (speaking) => set({ speaking }),
  setConversation: (conversation) => set({ conversation }),
  setLive: (live) => set({ live }),
  setAnswering: (answering) => set({ answering }),
  setPending: (pending) => set({ pending }),
  setPinned: (pinned) => set({ pinned }),
  setTranscript: (transcript) =>
    set((state) => ({ transcript: { ...state.transcript, ...transcript } })),
  setSettings: (settings) =>
    // Counted as each event arrives: an effect of a component would not see an off and on that are drawn together.
    set((state) => ({
      settings,
      suggestionVoids:
        state.suggestionVoids + (suggests(state.settings) && !suggests(settings) ? 1 : 0),
    })),
  setTheme: (theme) => set({ theme }),
  setPrivateSession: (privateSession) =>
    set((state) => ({
      privateSession,
      suggestionVoids: state.suggestionVoids + (privateSession && !state.privateSession ? 1 : 0),
    })),
  withdrawSuggestion: () => set((state) => ({ suggestionVoids: state.suggestionVoids + 1 })),
  setFocus: (focus) => set({ focus }),
  setNotice: (notice) => set({ notice }),
  addCards: (cards) =>
    set((state) => {
      // The events of a task can arrive before the answer to the request that started it: the card it made
      // is newer than the one in that answer.
      const known = new Set(
        state.cards.flatMap((card) => (card.kind === 'task' ? [card.task.id] : [])),
      );
      const fresh = cards.filter((card) => card.kind !== 'task' || !known.has(card.task.id));
      return { cards: capped([...state.cards, ...fresh]), view: 'home' };
    }),
  replaceCard: (match, replacement) =>
    set((state) => {
      // The events of a task can arrive before the answer that puts its card in the place of the question that started it.
      const shown =
        replacement?.kind === 'task' &&
        state.cards.some((card) => card.kind === 'task' && card.task.id === replacement.task.id);
      return {
        cards:
          replacement && !shown
            ? state.cards.map((card) => (match(card) ? replacement : card))
            : state.cards.filter((card) => !match(card)),
      };
    }),
  upsertTask: (task) =>
    set((state) => {
      const has = state.cards.some((card) => card.kind === 'task' && card.task.id === task.id);
      if (has) {
        return {
          cards: state.cards.map((card) =>
            card.kind === 'task' && card.task.id === task.id ? { ...card, task } : card,
          ),
        };
      }
      // An ended task nobody was watching has nothing left to show here.
      if (isTaskFinished(task.state)) return {};
      return { cards: capped([...state.cards, taskCardOf(task)]), view: 'home' };
    }),
  appendAnswer: (cardId, delta) =>
    set((state) => ({
      cards: state.cards.map((card) =>
        card.id === cardId && card.kind === 'answer'
          ? { ...card, markdown: card.markdown + delta }
          : card,
      ),
    })),
  finishAnswer: (cardId, error) =>
    set((state) => ({
      cards: state.cards.map((card) =>
        card.id === cardId && card.kind === 'answer'
          ? { ...card, streaming: false, ...(error ? { error } : {}) }
          : card,
      ),
    })),
  noteAnswerSource: (cardId, source) =>
    set((state) => ({
      cards: state.cards.map((card) =>
        card.id === cardId && card.kind === 'answer'
          ? {
              ...card,
              ...(source.model ? { model: source.model } : {}),
              ...(source.notice ? { notice: source.notice } : {}),
            }
          : card,
      ),
    })),
  clearCards: () => set({ cards: [] }),
  removeCard: (cardId) =>
    set((state) => ({ cards: state.cards.filter((card) => card.id !== cardId) })),
  setHistory: (history) => set({ history }),
  setHistoryQuery: (historyQuery) => set({ historyQuery, historySaid: null }),
  setHistoryFilter: (historyFilter) => set({ historyFilter, historySaid: null }),
  setHistoryDeleted: (history, historySaid) => set({ history, historySaid }),
  setHistorySaid: (historySaid) => set({ historySaid }),
  pulseOrb: () => set((state) => ({ pulse: state.pulse + 1 })),
  noteShown: (event) =>
    set((state) => ({ showCount: state.showCount + 1, lastShow: event, visible: true })),
  restoreFocus: () => set((state) => ({ focusLost: state.focusLost + 1 })),
  reset: () =>
    set((state) => ({
      ...initial,
      settings: state.settings,
      theme: state.theme,
      privateSession: state.privateSession,
      // A card that was asked for before a switch-off stays void, also across a new showing of the bar.
      suggestionVoids: state.suggestionVoids,
      // Where focus mode stands is main's to say, and a new showing of the bar does not end it.
      focus: state.focus,
      // Whether a conversation is on is the voice loop's to say, and a new showing of the bar does not end it.
      conversation: state.conversation,
      live: state.live,
      showCount: state.showCount,
      focusLost: state.focusLost,
    })),
}));

/** Plain text of a card for the "copy that" fallback and accessibility announcements. */
export function describeCard(card: Card): string {
  if (card.copyText) return card.copyText;
  switch (card.kind) {
    case 'text':
      return card.markdown;
    case 'answer':
      return card.markdown;
    case 'status':
      return card.detail ? `${card.title}. ${card.detail}` : card.title;
    case 'task':
      // While the task goes on, the bar announces the newest thing the Queen said; at the end, the answer.
      return card.task.answer ?? card.task.said?.at(-1) ?? card.task.instruction;
    default:
      return card.kind;
  }
}
