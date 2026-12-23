import type { AnswerCard, Card, CommandResult, ConversationTurn, TaskCard } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { ACTION_CATALOG } from '@shared/guardian/actions';
import { inSeveralSteps } from '@shared/hive/intent';
import { CONTEXT_KEEP_MS } from '@shared/hive/extras/context';
import { isTaskStatusActive, taskCardOf, type TaskView } from '@shared/hive/task';
import type { StreamEvent, SubmitResult } from '@shared/ipc/types';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import { KEPT_FROM_MODELS } from '../ai/prompt';
import { heardFallback, runIntent, webSearchFallback, type CommandEngine } from '../commands';
import { HOW_TO, splitStep, statusCard } from '../commands/apps-web/cards';
import { endsWhatIsGoingOn, localizeResult, normalizeUtterance } from '../commands/hindi';
import { answerToRungAlarm } from '../commands/productivity/alarm';
import {
  asksAboutContent,
  asksThisPc,
  handsOnWhatIsFound,
  keepsSaid,
  keepsWords,
  looksThroughMine,
  maskQuotes,
  requestLines,
} from '../commands/lib/thisPc';
import { normalizeInput, readExactly } from '../commands/text';
import { FOLLOW_UP_WINDOW_MS } from '../commands/productivity/shared';
import { hasDevanagari } from '../commands/hindi/script';
import type { CommandServices, CommandSettings, ParsedIntent, RunContext } from '../commands/types';
import { StopError, type CancelCount, type StopResult, type StopSource } from '../guardian/stop';
import { incompleteStopNotice } from '../guardian/stopReport';
import { kindOfCommand } from '../hive/tools/effects';
import type { StartResult } from '../hive/queen/manager';
import type { MemoryAnswer } from '../memory/assistant';
import { parseMemoryRequest, type MemoryRequest } from '../memory/grammar';
import { watchReadOnly } from './readOnlyServices';
import { TaskRows, type TaskEnd, type TaskRow } from './taskHistory';

/** Streams an AI answer into an AnswerCard (implemented by the Azure OpenAI service). */
export interface AnswerStreamer {
  /** True when Azure OpenAI is configured with an endpoint, deployment and key. */
  isConfigured: () => boolean;
  /** Model / deployment name shown on the card. */
  modelName: () => string;
  stream: (
    request: { cardId: string; prompt: string; turns: readonly ConversationTurn[] },
    signal: AbortSignal,
    emit: (event: StreamEvent) => void,
  ) => Promise<void>;
}

/** The Queen, as the assistant sees her: she takes a request that asks for something to be done. */
export interface QueenPort {
  /** She is switched on, a model can plan, and the words ask for something to be done. */
  takes: (text: string) => boolean;
  /**
   * She is switched on, a model can plan, and a family of tools says that this request, which a command is sure of, is for it all the same (which program uses the memory: the command
   * knows the figure of the whole PC). Without it a command that is sure of a request keeps it, as it always did.
   */
  claims?: (text: string, commandId: string) => boolean;
  /** Starts the task, or says why not (one at a time). */
  start: (text: string) => StartResult;
  /**
   * A task runs, is paused, or waits for the user (an answer, an approval, the end of a takeover). While one is, a request to stop that
   * the memory could also take ("forget that") is the stop. Without it nothing is known of tasks, and the memory is asked first as before.
   */
  active?: () => boolean;
}

/**
 * The memory, as the assistant sees it: what is said to it is answered by it, or it says that the words are not its to answer (a "forget that"
 * when nothing of the memory was shown is what the user says to dismiss the bar), and they go on to the commands as they did.
 */
export interface MemoryPort {
  /**
   * `signal` is the request's own, which the emergency stop aborts (`cancelMemory`): a change of the memory that is waiting for its turn when it is
   * aborted is not made. `onTurn` is called when the turn of a change has come and nothing stood in its way: from then the change is made whole (a
   * file is never left half written), and a stop can no longer prevent it.
   */
  answer: (
    request: MemoryRequest,
    at: Date,
    signal?: AbortSignal,
    onTurn?: () => void,
  ) => Promise<MemoryAnswer | null>;
}

export interface AssistantServiceDeps {
  engine: CommandEngine;
  /** Late-bound: the UI bridge needs this service (cancel streams), so it is created afterwards. */
  getServices: () => CommandServices;
  getSettings: () => Settings;
  logger: Logger;
  streamer: AnswerStreamer | null;
  /** The planner of tasks. A request no command matches goes to her when she takes it. */
  queen?: QueenPort | null;
  /**
   * Whether something besides a task of the Queen is under way that a stop would end and that must not be left to the memory: a question
   * that waits for a click, a restart that counts down, an action that runs (the confirmations of the application), the window of a workflow, or a change that is being put back. While there is, a
   * request that is no more than a stop is the stop, as it is while a task is under way. Not given: nothing is known of them.
   */
  stoppable?: () => boolean;
  /**
   * The memory. What is said to it ("remember that ...", "forget that", "what do you remember") is answered by it before anything else: the
   * words that are to be remembered, or forgotten, are written in no history, no turn, no log, and go to no command, no task, no model and
   * no search of the web.
   */
  memory?: MemoryPort | null;
  emitStream: (event: StreamEvent) => void;
  /** The turns of the conversation changed: whoever keeps them for after a restart is told (LV-14). */
  conversationChanged?: () => void;
  /** The saved requests were changed by the service itself (a task that a request started is over): the bar, which may show them, is told. */
  historyChanged?: () => void;
  /** A private session is on: nothing that is asked is saved. Default: never. */
  isPrivate?: () => boolean;
  /**
   * Where something is told that the bar can no longer show: what a stop could not undo (a picture that is still on the
   * disk), when the request that was stopped has closed the bar, and what a stop could not end (`tellOfIncompleteStop`). Default: nowhere.
   */
  notify?: (notice: { title: string; body: string }) => void;
  /** A phrase that the user gave to a workflow (LE-06): what was said or typed is one, and what came of it, or null. It is asked only for words that no command matches. */
  workflowPhrase?: (said: string) => CommandResult | null;
  /** Whether the request that is made is the first since the wake word opened the bar: asked once for each request. Default: never. */
  takeWake?: () => boolean;
  now?: () => Date;
  newId: () => string;
}

/** A question whether the words of a request may be a task. */
interface TaskOffer {
  /** The row of the request once it is saved to the history: the task is written beside it, and deleting it takes the question back. */
  row?: TaskRow;
  /** No yes starts it any more. */
  withdrawn: boolean;
}

const MAX_TURNS = 5;
/** The most questions about a task that are kept until they are answered. */
const MAX_OFFERS = 20;
const SUMMARY_LENGTH = 120;
/** A text between double quotes, straight or curly: what a person means to be used as it is written. */
const QUOTED_TEXT = /["\u201c\u201d][^"\u201c\u201d]+["\u201c\u201d]/;
/** From this score a command matched what was said and not just something like it ("open notepad" is 0.93). */
const SURE_MATCH = 0.9;
/** The commands that only search the web, which a step said after them does not belong to. */
const SEARCHES_THE_WEB: ReadonlySet<string> = new Set(['web-search', 'youtube']);
/** A step whose object is what the search found ("email them to sam", "tell me about it"): the search and that step are then one request. "This timer" is none. */
const OF_WHAT_WAS_FOUND =
  /^[\w-]+(?:\s+(?:me|us))?(?:\s+(?:all|both|some|a\s+copy)(?:\s+of)?)?(?:\s+(?:about|to|with|on))?\s+(?:it|them|those|these|(?:that|this)(?!\s+(?:window|app|tab|pc|computer|screen|timer|alarm|reminder|note|stopwatch|volume|brightness|sound|music|song|video|track)\b)|the\s+(?:(?:first|second|third|top|best|last)\s+)?(?:results?|ones?|links?|pages?))\b/i;
/** From this score a command is meant after a search, one that asks for what it is missing ("set a timer") too; a guess at an app's name scores less. */
const MEANT_STEP = 0.7;
/** From this score an installed app is the one that was named (as the command that opens one takes it). */
const APP_MATCH = 0.75;
/** A program's name without spaces, marks and case: "Acme Tool" runs as "acmetool". */
const bare = (name: string): string => name.toLowerCase().replace(/[\s._-]+/g, '');

/** A look in the notes, which "search for … and take a note …" is taken for. */
const looksInNotes = ({ command, slots }: ParsedIntent): boolean =>
  command.id === 'notes' && (slots as { action?: unknown }).action === 'list';

/** A step that only adds something here (a note, a reminder, a timer, an alarm), and deletes, clears or stops nothing: it is done wherever it stands. */
function addsHere({ command, slots }: ParsedIntent): boolean {
  const { action } = slots as { action?: unknown };
  if (command.id === 'notes') return action === 'add';
  if (command.id === 'timer') return action === 'start';
  // The other actions of reminders and alarms say which one ("list", "cancel").
  return (command.id === 'reminder' || command.id === 'alarm') && action === undefined;
}

/** A search and the step that it goes on to; `unrun` holds the words of a step that is not done (nor searched for). */
interface Compound {
  search: ParsedIntent;
  step: ParsedIntent;
  unrun: string | null;
}

/** "close discord" after a search: a command of an app that runs or is installed is meant, though it is not one whose name the command knows. */
async function namesAnApp({ command, slots }: ParsedIntent, context: RunContext): Promise<boolean> {
  if (command.id !== 'close-app' && command.id !== 'open-app') return false;
  const { query } = slots as { query?: unknown };
  if (typeof query !== 'string') return false;
  const { system } = context.services;
  // A program that runs can be closed, listed in the Start menu or not, but only by its own name.
  if (command.id === 'close-app') {
    const running = await system.findOpenApps(query, context.signal).then(
      ({ processes }) => processes.some((one) => bare(one.name) === bare(query)),
      () => false,
    );
    if (running) return true;
  }
  const [best] = await system.findApps(query, 1).catch(() => []);
  return best !== undefined && best.score >= APP_MATCH;
}

/** What a request for a second task is answered with, said as well as shown: it says what to do about it. */
const ALREADY_WORKING = 'I am already working on a task. Say stop to end it, or wait for it.';

/**
 * Words that ask for something, as the questions and requests that follow the wake word do and the talk of a television that
 * woke Beekeeper by mistake mostly does not: they begin as a question or a request, or end with a question mark. A leading
 * "um" or "just" is no part of a question.
 */
const ASKS =
  /^\W*(?:(?:please|hey|ok|okay|so|and|well|just|um+|uh+|hmm+|er+|bee[\s-]?keepers?)\W+)*(?:what|whats|who|whos|whom|whose|how|hows|why|when|where|which|is|are|am|was|were|can|could|would|will|should|do|does|did|has|have|tell|explain|write|give|show|help|find|make|translate|summarize|summarise|suggest|list|describe|compare|define|recommend|draft|create|i wonder|i(?:'d| would)? (?:like to know|want to know|need help))\b|\?\W*$|क्या|कौन|कैसे|कब|कहाँ|कहां|क्यों|बताओ|बताइए|बता दो|\b(?:kya|kaise|kab|kahan|kyu|kyun|batao)\b/i;

/** The words as the commands may read them: as said, and as the Hindi pipeline rewrites them. */
function readings(text: string): string[] {
  const spoken = normalizeUtterance(text);
  // A request on a line of its own is read by itself too (`requestLines`).
  const said = spoken.changed ? [text, spoken.text] : [text];
  return [...said, ...requestLines(text)].map((part) => normalizeInput(part).text);
}

/** Whether the words ask for something (`ASKS`), as they were heard or as the commands read them: a leading "um" or "just" is no part of a question. */
function asksSomething(text: string): boolean {
  return ASKS.test(text) || readings(text).some((read) => ASKS.test(read));
}

/**
 * Words that look through the user's own things, and a search of this PC: the Queen is given none of them by herself, since she plans with a model that is given the words (and her tools could
 * search the web for them).
 */
function keptFromTheQueen(text: string): boolean {
  return readings(text).some((read) => asksThisPc(read) || looksThroughMine(read));
}

/** Words that ask about what is in the user's own things, rather than say what to do with them ("check my files for …", "read the plan in my documents"). */
function asksAboutTheirThings(text: string): boolean {
  return readings(text).some(asksAboutContent);
}

/**
 * Words about the user's own things that do something with what is found ("… and send it to sam"): the user is asked whether they are a task, unless they search this PC.
 */
function mayBeATask(text: string): boolean {
  const read = readings(text);
  return !read.some(asksThisPc) && read.some(handsOnWhatIsFound);
}

/** The most of a request that the question about a task shows. */
const SHOWN_WORDS = 500;

/** Text of the card the user most likely means by "copy that". An answer that has a `sensitive` card has none: what the user keeps private is not copied or said again by a word. */
export function answerTextOf(cards: readonly Card[]): string | null {
  if (cards.some((card) => card.sensitive === true)) return null;
  for (const card of cards) {
    if (card.copyText) return card.copyText;
    if ((card.kind === 'text' || card.kind === 'answer') && card.markdown.trim()) {
      return card.markdown;
    }
  }
  return null;
}

/** What a card says in its own words, for the history list. */
function wordsOfCard(card: Card): string {
  switch (card.kind) {
    case 'status':
      return card.detail ? `${card.title}. ${card.detail}` : card.title;
    case 'text':
    case 'answer':
      return card.markdown;
    case 'weather':
      return `${card.place}: ${Math.round(card.current.temp)}\u00b0, ${card.current.summary}`;
    case 'task':
      return 'Started a task';
    default:
      return card.copyText ?? card.kind;
  }
}

/** One line for the history list: what the first card says, or what it says that the history should say instead (`summary`). */
export function summarizeCards(cards: readonly Card[]): string {
  const first = cards[0];
  if (!first) return '';
  const flat = (first.summary ?? wordsOfCard(first)).replace(/\s+/g, ' ').trim();
  return flat.length > SUMMARY_LENGTH ? `${flat.slice(0, SUMMARY_LENGTH - 1)}\u2026` : flat;
}

export function toCommandSettings(settings: Settings, aiConfigured: boolean): CommandSettings {
  return {
    units: settings.general.units,
    weatherLocation: settings.general.weatherLocation,
    aiConfigured,
    ...(settings.guardian.readOnly ? { readOnly: true as const } : {}),
  };
}

/** Whose an answer is: the row of the history of the request that it answers (null when the request was not saved), and whether that row was deleted while the answer was still being written. */
interface AnswerOwner {
  row: string | null;
  withdrawn: boolean;
}

/**
 * Runs one assistant turn: parse -> command (or AI / web fallback) -> remember the turn (short
 * multi-turn context) -> history. It is pure TypeScript with injected dependencies. Hindi and
 * Hinglish are rewritten to the English command form for parsing and answered in Hindi; the turn
 * and the history keep the words as they were said.
 */
export class AssistantService {
  private turns: ConversationTurn[] = [];
  /** The last answer and whose it is: the row of the history of the request that it answers, so that a delete of the row takes the answer out whatever the turns are (they are five). */
  private last: { text: string; owner: AnswerOwner } | null = null;
  /**
   * The confirm cards of the newest request, with its run, the generation it was made in and its row: what one of them comes to, once it is agreed to, is what "copy that" means (`noteSettled`) as long as
   * no other request has begun.
   */
  private asked: {
    confirmIds: ReadonlySet<string>;
    run: AbortController;
    generation: number;
    row: string | null;
  } | null = null;
  /** The rows of the requests whose task waits for the user's yes, by the question (`offerTask`): the yes may come after other requests. */
  private readonly offers = new Map<string, TaskOffer>();
  /** The answers that are being written, by their cards: the row of the request is known only when its turn is made, after the answer has begun. */
  private readonly writing = new Map<string, AnswerOwner>();
  /** Grows each time what was said so far is forgotten: a request that began before that is not part of what follows. */
  private generation = 0;
  /** Grows each time the user turns the saving of the history on or off: a request that began before that is not saved after it, whatever the switch says when it ends (off and on again is not the same choice). */
  private historyEpoch = 0;
  /** Grows each time the keeping of the conversation is switched off (LV-14): a request that began before that is not kept after a restart, also when it is on again by the time it ends. */
  private keepEpoch = 0;
  /** Controller of the run that is being executed (a new request aborts the previous one). */
  private abort: AbortController | null = null;
  /** The run whose command has not come back yet: what a stop of the user ends. */
  private underway: AbortController | null = null;
  /** Controller of the run that owns the AI stream that is currently being written. */
  private streamAbort: AbortController | null = null;
  /** The run that owns the answer of each card whose stream has not ended: the stop button of a card ends the answer of that card. */
  private readonly streamOwners = new Map<string, AbortController>();
  private activeStreams = 0;
  /** The requests to the memory that have not been answered: what the emergency stop reaches (see `cancelMemory`), and whether the change of each has begun. */
  private readonly memoryRuns = new Set<{ controller: AbortController; committing: boolean }>();
  /** The saved requests whose task is not over yet (UX-15). */
  private readonly taskRows = new TaskRows((row, end) => this.noteTaskRow(row, end));

  constructor(private readonly deps: AssistantServiceDeps) {}

  /** Given to `queen.manager.onChange`: writes how a task that a saved request started went beside that request, once it is over. */
  readonly followTask = (view: TaskView, { isPrivate }: { isPrivate: boolean }): void => {
    this.taskRows.changed(view, isPrivate);
  };

  /**
   * The rules of saving the request are those of writing how its task goes: nothing more is written of a task that became private, and nothing after a change of the history switch, a clear or a private
   * session. The row then says nothing of the task.
   */
  private noteTaskRow(row: TaskRow, end: TaskEnd): void {
    const keep =
      !end.isPrivate &&
      row.generation === this.generation &&
      row.epoch === this.historyEpoch &&
      this.deps.getSettings().privacy.saveHistory &&
      !(this.deps.isPrivate?.() ?? false);
    if (this.deps.getServices().history.noteTask(row.id, keep ? end.outcome : null)) {
      this.deps.historyChanged?.();
    }
  }

  getLastAnswerText(): string | null {
    return this.last?.text ?? null;
  }

  /**
   * An action that was agreed to on its confirm card has run and says what it did, such as the text that a model in the cloud wrote once it was agreed to. That is what "copy that" means when the card is one of
   * the newest request: nothing is taken once another request has begun, also one that is not over yet, nor for a request that was forgotten or deleted from the history since.
   */
  noteSettled(confirmId: string, card: Card): void {
    // A task that a yes started is written beside its request, as one that starts at once is, also when other requests came between: under way first, so that the row says so while it is (and after
    // a restart before it ends), and then how it went.
    const row = this.offers.get(confirmId)?.row;
    this.offers.delete(confirmId);
    if (row !== undefined && card.kind === 'task') {
      this.noteTaskRow(row, { outcome: { state: 'running', steps: 0 }, isPrivate: false });
      this.taskRows.started(card.task.id, row);
    }
    const asked = this.asked;
    if (asked === null || !asked.confirmIds.has(confirmId)) return;
    if (this.abort !== asked.run || this.generation !== asked.generation) return;
    this.noteAnswer([card], asked.row);
  }

  private noteAnswer(cards: readonly Card[], row: string | null): void {
    const answer = answerTextOf(cards);
    if (answer) {
      this.last = { text: answer, owner: { row, withdrawn: false } };
    } else if (cards.some((card) => card.sensitive === true)) {
      // An answer that holds what the user keeps private has no text for "copy that": the one before it is not given instead.
      this.last = null;
    }
  }

  /**
   * The user turned "Save conversation history" on or off (told by whoever changes the settings, at every turn of the switch): a request that is under way is not saved to the history, whatever the switch says when it ends. The short context
   * of the conversation is not touched: what was said stays there for the follow-ups, as it does while the history is off.
   */
  historySwitched(): void {
    this.historyEpoch += 1;
  }

  /**
   * The emergency stop (Esc, a stop button, "stop", the hotkey) reaches the requests to the memory that are waiting for their turn: a change that
   * waits behind another is not made after the user stopped. One whose turn has come is finished whole, as a file is never left half written, and the stop does not
   * count it as stopped: it says that something that it reached could not be wound down (`incomplete`), as it does for a task that cannot be. A request that is made
   * after the stop is not affected by it. Says how many requests it stopped (the ones that were not stopped already), so that a stop that reached only the memory is not
   * reported as one that reached nothing, and is written in the audit log.
   */
  cancelMemory(): number | CancelCount {
    let stopped = 0;
    let begun = 0;
    for (const run of this.memoryRuns) {
      if (run.controller.signal.aborted) continue;
      // Also the one whose change has begun is told: what it was never shown is not what "that" means, though it is made whole.
      run.controller.abort();
      if (run.committing) begun += 1;
      else stopped += 1;
    }
    return begun === 0 ? stopped : { cancelled: stopped, incomplete: true };
  }

  /**
   * A stop of the bar (Esc, "stop") was made and could not wind down all of what it reached: the change of the memory that had begun is finished whole, and a task may run still. The bar
   * closes with the stop and takes with it the card that would have said so (the answer of a request that was stopped is dropped), so the user is told in a notice. The stop is not
   * touched by a notice that cannot be shown. Nothing is told for a stop that ended all of what it reached.
   */
  tellOfIncompleteStop(result: StopResult): void {
    const notice = incompleteStopNotice(result);
    if (notice === null) return;
    try {
      this.deps.notify?.(notice);
    } catch (error) {
      this.deps.logger.warn(
        'A notice of what a stop could not end could not be shown',
        failureForLog(error),
      );
    }
  }

  getTurns(): readonly ConversationTurn[] {
    this.dropStaleRestored((this.deps.now ?? (() => new Date()))().getTime());
    return this.turns;
  }

  /** Brings back the turns of the last conversation (LV-14), at the start of the program and before anything was asked. */
  restoreTurns(turns: readonly ConversationTurn[]): void {
    if (this.turns.length === 0 && this.generation === 0) this.turns = turns.slice(-MAX_TURNS);
  }

  /** The keeping of the conversation was switched off (LV-14): what was brought back goes, and nothing that is here is kept any more. */
  forgetRestored(): void {
    this.keepEpoch += 1;
    this.turns = this.turns
      .filter((turn) => turn.restored !== true)
      .map((turn) => (turn.keep === true ? { ...turn, keep: false } : turn));
  }

  /** A restored turn is used for 30 minutes after its request, and not by a clock that moved back before it. */
  private dropStaleRestored(now: number): void {
    this.turns = this.turns.filter(
      (turn) => turn.restored !== true || (now >= turn.at && now - turn.at <= CONTEXT_KEEP_MS),
    );
  }

  /**
   * Drops what was said so far: the short context that follow-ups and AI answers use, and the text of
   * the last answer. Called when a private session ends, so it cannot reach a later request.
   */
  forgetConversation(): void {
    this.generation += 1;
    this.turns = [];
    this.last = null;
    this.withdrawTaskOffers();
    this.deps.conversationChanged?.();
  }

  /**
   * No yes to a question about a task starts it any more: the conversation was forgotten, or an AI setting changed (tasks switched off, or planned by another model), also when it is switched back.
   */
  withdrawTaskOffers(): void {
    for (const offer of this.offers.values()) offer.withdrawn = true;
    this.offers.clear();
  }

  /**
   * Takes out of the memory what the user deleted from the history (ME-03): the turns of those requests, so that they are not left in the context that a follow-up and an AI answer use (the text of the
   * earlier requests is part of what a model is given), and the last answer when it is the answer of one of them (whether or not its turn is still among the five that are kept), and the
   * answer of one that is still being written, which writes no more of itself into "copy that". A turn that has no row (the history was off, or the session was private) is not touched: it is not in the
   * history, and nothing there can name it. Says how many turns it dropped.
   */
  forgetHistory(ids: Iterable<string>): number {
    const going = new Set(ids);
    for (const owner of this.writing.values()) {
      if (owner.row !== null && going.has(owner.row)) owner.withdrawn = true;
    }
    if (this.last !== null && this.last.owner.row !== null && going.has(this.last.owner.row)) {
      this.last = null;
    }
    if (this.asked !== null && this.asked.row !== null && going.has(this.asked.row)) {
      this.asked = null;
    }
    // The words of a deleted request are not sent by a yes to its question.
    for (const [confirmId, offer] of this.offers) {
      if (offer.row === undefined || !going.has(offer.row.id)) continue;
      offer.withdrawn = true;
      this.offers.delete(confirmId);
    }
    const kept = this.turns.filter(
      (turn) => turn.historyId === undefined || !going.has(turn.historyId),
    );
    const dropped = this.turns.length - kept.length;
    if (dropped > 0) {
      this.turns = kept;
      this.deps.conversationChanged?.();
    }
    return dropped;
  }

  /**
   * Aborts a streaming answer; returns how many streams were running. It never aborts the run that
   * is executing right now: "stop" / "never mind" calls this from inside its own run, and aborting
   * that run would drop its result (closing the bar).
   * With no card it is the stop of the user (Esc, "stop", the hotkey, the tray): it ends the answer that is being written now.
   * With a card it is the Stop button of that card, and it ends the answer of that card and no other: an older answer whose
   * provider has not stopped yet is still on the bar with its button, and the newer one that replaced it is not its.
   */
  cancelStreams(cardId?: string): number {
    if (cardId !== undefined) {
      const owner = this.streamOwners.get(cardId);
      if (owner === undefined) return 0;
      this.streamOwners.delete(cardId);
      owner.abort();
      if (this.streamAbort === owner) this.streamAbort = null;
      return 1;
    }
    const running = this.activeStreams;
    this.streamAbort?.abort();
    this.streamAbort = null;
    return running;
  }

  /**
   * The stop of the user ends the command that is under way, as a newer request does: what it looks at after that is
   * dropped and nothing is opened, closed or changed for it. Esc and the Stop buttons do this. "stop" does not: it is a
   * command, which runs inside its own run, and ending that would drop its answer (closing the bar). Taking over the
   * screen is about the task that works it, and the end of the program ends everything anyway. Returns how many
   * commands were ended (one at most).
   */
  cancelRun(source: StopSource): number {
    if (source !== 'esc' && source !== 'ui') return 0;
    const run = this.underway;
    if (run === null) return 0;
    this.underway = null;
    run.abort(new StopError(source));
    return 1;
  }

  /**
   * What the commands make of the words: the command for the words as the Hindi pipeline has rewritten them, and when that is no command (or the words were not changed) for the words as they
   * were said; except that words that have a text in quotes are read as they were said when the command that they come to takes quoted text letter for letter (`readsQuotedText`: the rewriting
   * drops the quotes and translates what was in them, and what a person puts in quotes, a name for files, say, is to be used as it is). Any other command that the words come to as they were said
   * gives way to the rewriting, which understands the Hindi that the rest of the words are in ("5 मिनट" is a time whether it is in quotes or not). A request is run as this, and a question about
   * what a request would be asks it (`readsAsStop`), so that the two never read the same words differently.
   */
  private matchOf(
    text: string,
    spoken: ReturnType<typeof normalizeUtterance>,
    now: Date,
    turns: readonly ConversationTurn[] = this.turns,
    heard = false,
  ): ParsedIntent | null {
    // The rewriting of Hindi drops the words that say whose a thing is: what the words as said keep to this PC, both readings keep.
    const parseContext = { now, turns, keepWords: keepsSaid(text), heard };
    const asSaid = (): ParsedIntent | null => this.deps.engine.parse(text, parseContext);
    const rewritten = (): ParsedIntent | null => this.deps.engine.parse(spoken.text, parseContext);
    if (!spoken.changed) return rewritten();
    const said = asSaid();
    // A name that the person gave (a workspace's) is not to be translated by the rewriting.
    if (said !== null && said.command.readsAsSaid?.(said.slots) === true) return said;
    if (!QUOTED_TEXT.test(text)) return rewritten() ?? said;
    return said?.command.readsQuotedText === true ? said : (rewritten() ?? said);
  }

  /**
   * Whether the commands read these words as a complete request to stop: whether `submit` would run the stop command for them, and the words end what is going on (`endsWhatIsGoingOn`: a word for
   * "off" by itself, "बंद" or "off", is the answer to a question, "on or off?", and so is a word that only stands beside a stop, "जाओ"). It is the question that the bar asks of what the user said to
   * the question of a task (a stop is the stop of the user, and is no answer), and the one that the memory is given the answer to ("forget that" is a stop while something is under way). It is asked of
   * the commands themselves, through the Hindi pipeline and the engine, and not of a list of words that the bar keeps beside them: a word that the commands read as a stop by its sound ("रूको" for
   * "रुको", "quitt" for "quit") is one for it, however it is spelled. It runs nothing and keeps nothing.
   */
  readsAsStop(text: string): boolean {
    const now = (this.deps.now ?? (() => new Date()))();
    const intent = this.matchOf(text, normalizeUtterance(text), now);
    return intent?.command.id === 'stop' && endsWhatIsGoingOn(text);
  }

  /**
   * Whether the last request's command asked something ("What should the note say?") whose answer is still welcome: what is said next is that answer, so the bar keeps words that it would take for noise.
   */
  awaitsAnswer(): boolean {
    const turn = this.turns[this.turns.length - 1];
    const now = (this.deps.now ?? (() => new Date()))().getTime();
    return typeof turn?.context?.['awaiting'] === 'string' && now - turn.at <= FOLLOW_UP_WINDOW_MS;
  }

  /**
   * Whether Beekeeper reads these words as something of its own (a command, a stop, or a request to the memory), so that they cannot be the phrase of a workflow. They are read on their own, with no conversation
   * before them (a question that waits for the text of a note would take any words). It runs nothing and keeps nothing.
   */
  readsAsRequest(text: string): boolean {
    const now = (this.deps.now ?? (() => new Date()))();
    return (
      parseMemoryRequest(text) !== null ||
      this.matchOf(text, normalizeUtterance(text), now, []) !== null
    );
  }

  /**
   * What `submit` would run for these words: the command of them and what it understood, or null when it would run none of its own (a request to the memory or to the Queen, or words
   * that no command takes). The palette asks it, so that a row does what it says. It runs nothing and keeps nothing.
   */
  routesTo(text: string): { commandId: string; slots: unknown } | null {
    if (parseMemoryRequest(text) !== null) return null;
    const now = (this.deps.now ?? (() => new Date()))();
    const intent = this.matchOf(text, normalizeUtterance(text), now);
    if (intent === null || this.isForTheQueen(intent, text)) return null;
    return { commandId: intent.command.id, slots: intent.slots };
  }

  async submit(text: string, source: 'text' | 'voice' | 'chip' | 'circle'): Promise<SubmitResult> {
    // Read for every request, so that it says nothing of a later one.
    const woken = (this.deps.takeWake?.() ?? false) && source === 'voice';
    const now = (this.deps.now ?? (() => new Date()))();
    this.dropStaleRestored(now.getTime());
    const settings = this.deps.getSettings();
    // Read-only mode is looked at when the request is made, and again at each call of the command that changes
    // something: a command can take a while, and the mode can be switched on in that time.
    const readOnly = watchReadOnly(
      this.deps.getServices(),
      () => this.deps.getSettings().guardian.readOnly,
    );
    const services = readOnly.services;

    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    // What this request is part of is decided when it is made, before anything is waited for (the memory is asked first, and may take a while): what is forgotten after that is not part of it.
    const generation = this.generation;
    const historyEpoch = this.historyEpoch;
    const keepEpoch = this.keepEpoch;
    // What is said to the memory is answered by it, before the commands, the history and the model are asked anything.
    const fromMemory = await this.answerFromMemory(text, now);
    if (fromMemory !== null) return fromMemory;
    const privateAtStart = this.deps.isPrivate?.() ?? false;
    // Latin words that were heard are not rewritten by their likeness to a Hindi word. Devanagari keeps the slack: a
    // recognizer often spells a Hindi word a letter off.
    const spoken = readExactly(source === 'voice' && !hasDevanagari(text), () =>
      normalizeUtterance(text),
    );
    const matched = this.matchOf(text, spoken, now, this.turns, source === 'voice');
    // What a command only guesses at is not its own: it gives way when the request is one for the Queen.
    let intent = matched !== null && this.isForTheQueen(matched, text) ? null : matched;
    const context: RunContext = {
      now,
      turns: this.turns,
      settings: toCommandSettings(settings, this.deps.streamer?.isConfigured() ?? false),
      services,
      logger: this.deps.logger,
      signal: controller.signal,
      newId: this.deps.newId,
    };

    let result: CommandResult;
    this.underway = controller;
    try {
      // A phrase of a workflow asks only for its window, which is what starts it. It gives way to every command (and to the memory, above), and is read from what was said or typed, never from the text of a screen.
      const asked =
        matched === null && (source === 'voice' || source === 'text')
          ? (this.deps.workflowPhrase?.(text) ?? null)
          : null;
      let two =
        asked === null
          ? this.searchAndStep(text, spoken.text, intent, context, source === 'voice')
          : null;
      // Looked up only for a step that may name an app: nothing else waits before a command runs ("stop" counts the answer it ends).
      if (
        two !== null &&
        two.unrun === null &&
        two.step.score < MEANT_STEP &&
        !(await namesAnApp(two.step, context))
      )
        two = null;
      result =
        asked ??
        (two !== null
          ? await this.searchThenStep(two, settings, context)
          : intent
            ? (this.readOnlyRefusal(intent.command.id, intent.slots, settings, context) ??
              (await runIntent(intent, context)))
            : await this.fallback(text, context, settings, generation, source === 'voice', woken));
      // The turn is the step's: it may have asked a question ("delete all notes?"), and what it did (a note) may be for this PC alone.
      if (two !== null) intent = two.step;
    } finally {
      // The command is over: a stop that comes now has nothing of it to end.
      if (this.underway === controller) this.underway = null;
    }
    // What a stop could not undo is told even though the request that was stopped says nothing else (and Esc has closed the bar).
    if (controller.signal.aborted && result.keepWhenStopped === true)
      this.tellOfWhatWasLeft(result);
    // A call that changes something was refused because the mode was switched on while the command ran. When the command
    // had changed nothing before that, nothing was changed, and what it says of it (it could not do it) is not what is
    // true: what is said is the mode. When it had changed something (a picture was saved, and its preview was refused),
    // what it says of that stands, and the mode is said besides: whatever was done is never hidden.
    if (readOnly.refused()) {
      result = readOnly.changed()
        ? { ...result, cards: [...result.cards, this.readOnlyNote(context)] }
        : this.readOnlyAnswer(context);
    }
    if (spoken.locale === 'hi') {
      result = localizeResult(result, {
        commandId: intent?.command.id ?? null,
        locale: 'hi',
        slots: intent?.slots,
        now,
      });
    }

    // A conversation that was forgotten while the command ran (a private session ended, the history was cleared) does not get this request
    // back, in its context or in the history: it was made before.
    const current = this.generation === generation;
    // Private when the request began in a private session, and also when one began while it ran.
    const isPrivate = privateAtStart || (this.deps.isPrivate?.() ?? false);
    const commandId = intent?.command.id ?? null;
    // A request that the Queen took as a task has its card: how the task goes is written beside the request once it is over (UX-15).
    const task = result.cards.find((card): card is TaskCard => card.kind === 'task')?.task;
    const saved =
      // The history counts as it was when the request began and as it is now, and as it was all the time between: one that was off when it was asked is not saved because it was switched on while it ran, one that was
      // switched off meanwhile does not get it, and neither does one for which the switch was turned off and on again (the settings are replaced, not changed, so the ones that were read first are not these).
      current &&
      historyEpoch === this.historyEpoch &&
      settings.privacy.saveHistory &&
      this.deps.getSettings().privacy.saveHistory &&
      !isPrivate
        ? services.history.add({
            at: now.getTime(),
            text,
            source: source === 'chip' ? 'text' : source,
            commandId,
            summary: summarizeCards(result.cards),
            ...(task === undefined ? {} : { task: { state: 'running' as const, steps: 0 } }),
          })
        : null;
    if (saved !== null && task !== undefined) {
      this.taskRows.started(task.id, { id: saved.id, generation, epoch: historyEpoch });
    }
    for (const card of result.cards) {
      const offer = card.kind === 'confirm' ? this.offers.get(card.confirmId) : undefined;
      if (offer !== undefined && saved !== null) {
        offer.row = { id: saved.id, generation, epoch: historyEpoch };
      }
    }
    // Kept for after a restart only when the switch was on when the request was made, is on now and was not switched off in between.
    const keep =
      saved !== null &&
      keepEpoch === this.keepEpoch &&
      settings.privacy.keepConversation &&
      this.deps.getSettings().privacy.keepConversation;
    const turn: ConversationTurn = {
      id: this.deps.newId(),
      at: now.getTime(),
      text,
      commandId,
      ...(intent ? { slots: intent.slots } : {}),
      ...(result.context ? { context: result.context } : {}),
      // So that the user who deletes the row of this request from the history takes it out of the context as well (`forgetHistory`).
      ...(saved === null ? {} : { historyId: saved.id }),
      ...(keep ? { keep: true } : {}),
    };
    // The answer that is being written belongs to this request, and so to its row.
    const row = saved === null ? null : saved.id;
    for (const card of result.cards) {
      const owner = card.kind === 'answer' ? this.writing.get(card.id) : undefined;
      if (owner !== undefined) owner.row = row;
    }
    if (current) {
      this.turns = [...this.turns, turn].slice(-MAX_TURNS);
      this.deps.conversationChanged?.();
      this.noteAnswer(result.cards, row);
      // Only the newest request: one that was replaced while it ran does not take the place of the one that was said after it.
      if (this.abort === controller) {
        const confirmIds = result.cards.flatMap((card) =>
          card.kind === 'confirm' ? [card.confirmId] : [],
        );
        this.asked = { confirmIds: new Set(confirmIds), run: controller, generation, row };
      }
    }

    return {
      turnId: turn.id,
      cards: result.cards,
      ...(result.speech ? { speech: result.speech } : {}),
      locale: spoken.locale,
      ...(result.autoCloseMs !== undefined ? { autoCloseMs: result.autoCloseMs } : {}),
      ...(result.pin ? { pin: true } : {}),
      ...(result.closeNow ? { closeNow: true } : {}),
    };
  }

  /**
   * The answer of the memory to words that are said to it, or null when they are not for it (they are no request to the memory, or it says that
   * they are not its to answer) and the request goes on. What it answers is not a turn: it is kept in no history and in no "copy that", and
   * the words are in no log, so a thing that was to be remembered, or forgotten, is on the card of the bar and in the memory, and nowhere else.
   *
   * A complete request to stop is not its to answer while something is under way that the stop would end, though its words are a request of the
   * memory as well ("forget that", when a list was shown): it would forget a memory, or ask which one, or say that read-only mode is on, and the
   * stop would never run: the task would go on, or the PC would restart when its countdown ended. The stop of the user wins over whatever else
   * the words could mean; the memory is asked again by number or by the button of its card.
   */
  private async answerFromMemory(text: string, at: Date): Promise<SubmitResult | null> {
    const memory = this.deps.memory;
    if (memory === undefined || memory === null) return null;
    if (this.readsAsStop(text) && this.somethingToStop()) return null;
    const request = parseMemoryRequest(text);
    if (request === null) return null;
    const run = { controller: new AbortController(), committing: false };
    this.memoryRuns.add(run);
    let answered: MemoryAnswer | null;
    try {
      answered = await memory.answer(request, at, run.controller.signal, () => {
        run.committing = true;
      });
    } finally {
      this.memoryRuns.delete(run);
    }
    if (answered === null) return null;
    return {
      turnId: this.deps.newId(),
      cards: answered.cards,
      speech: answered.speech,
      locale: 'en',
    };
  }

  /**
   * Whether something is under way that a stop would end and that must not be left to the memory: a task of the Queen (it runs, is paused or
   * waits for the user), a confirmation (it waits for a click, counts down or runs), an answer that a model is streaming, a command that is
   * running, or a change of the memory that is being made or waits for its turn (what is said to the memory while it is queued behind them is not
   * asked of the memory: "forget that" would be made after the change, as the deletion of the memory that was listed). What cannot be told is
   * taken as under way: a stop is never given to the memory on a guess.
   */
  private somethingToStop(): boolean {
    try {
      return (
        this.deps.queen?.active?.() === true ||
        this.deps.stoppable?.() === true ||
        this.activeStreams > 0 ||
        this.underway !== null ||
        this.memoryRuns.size > 0
      );
    } catch {
      return true;
    }
  }

  /**
   * "search for cats and close discord": the search, and the step that it goes on to, when that step is a command. Words that keep to this PC are not split, and a sentence that the Queen
   * takes is hers. A step that only adds something here (a note, a reminder) is always done. Any other step is left in the search after a how-to and only "and" ("how to set a timer and lock
   * my computer"), or when it speaks of what was found ("email them to sam"); one whose words stay on this PC is then not done, and not searched for either.
   */
  private searchAndStep(
    text: string,
    words: string,
    intent: ParsedIntent | null,
    context: RunContext,
    heard: boolean,
  ): Compound | null {
    // A search, and then a step; "search … take a note …" is read as a look in the notes too, and is such a sentence.
    if (intent !== null && !SEARCHES_THE_WEB.has(intent.command.id) && !looksInNotes(intent))
      return null;
    const split = splitStep(words);
    if (split === null || keepsSaid(text)) return null;
    const parse = (part: string) =>
      this.deps.engine.parse(part, { now: context.now, turns: context.turns, heard });
    const search = parse(split.head);
    const step = parse(split.step);
    if (search === null || !SEARCHES_THE_WEB.has(search.command.id)) return null;
    if (step === null || SEARCHES_THE_WEB.has(step.command.id)) return null;
    const refers = OF_WHAT_WAS_FOUND.test(normalizeInput(split.step).text);
    const adds = addsHere(step);
    // A quoted title ("How to Train Your Dragon") asks no how.
    const howTo = split.bare && HOW_TO.test(maskQuotes(normalizeInput(split.head).text));
    const oneRequest = !adds && (howTo || refers);
    // A timer's words stay here too: it may be given a name.
    if (oneRequest && !KEPT_FROM_MODELS.has(step.command.id) && step.command.id !== 'timer')
      return null;
    if (intent === null && (!adds || refers) && (this.deps.queen?.takes(text) ?? false))
      return null;
    return { search, step, unrun: oneRequest ? split.step : null };
  }

  private async searchThenStep(
    { search, step, unrun }: Compound,
    settings: Settings,
    context: RunContext,
  ): Promise<CommandResult> {
    const run = async (one: ParsedIntent): Promise<CommandResult> =>
      this.readOnlyRefusal(one.command.id, one.slots, settings, context) ??
      (await runIntent(one, context));
    const found = await run(search);
    if (context.signal.aborted) return found;
    if (unrun !== null) return this.onlySearched(found, unrun, context);
    const done = await run(step);
    const speech = [found.speech, done.speech].filter((part) => part !== undefined).join(' ');
    return {
      ...done,
      cards: [...found.cards, ...done.cards],
      ...(speech === '' ? {} : { speech }),
      pin: found.pin === true || done.pin === true,
      ...(found.failed === true ? { failed: true } : {}),
    };
  }

  /** The search, with a card that says the rest of the sentence was not done. */
  private onlySearched(found: CommandResult, rest: string, context: RunContext): CommandResult {
    const note = statusCard(context, {
      tone: 'warning',
      icon: 'warning',
      title: 'I only searched',
      detail: `I did not do "${rest}". Ask for it on its own.`,
    });
    return { ...found, cards: [...found.cards, note], pin: true };
  }

  /**
   * "open Notepad then Word" fits the command that opens an app, as an app with a long name, but only as a guess:
   * said in several steps, and matched at less than a sure score, it is a request for the Queen when she takes it.
   * A command that is sure of what was said (a note with a "then" in it) keeps it, unless a family of her tools says that the request is
   * for it all the same: "what is using my memory?" fits `system-info`, which knows the figure of the whole PC and not which program holds it. A family's word holds against a guess too ("run the
   * tests" fits the command that opens an app).
   * A search of this PC is never hers: a task has tools that could look for the same words on the web.
   */
  private isForTheQueen(intent: ParsedIntent, text: string): boolean {
    const { score, command, input } = intent;
    // A search of this PC is never hers, whichever command takes it (the file search can, and a family of hers claims it): her tools could look for the same words on the web.
    if (command.id === 'search-everything' || asksThisPc(input.text)) return false;
    if (keptFromTheQueen(text) && !mayBeATask(text)) return false;
    const queen = this.deps.queen;
    const claimed = queen?.claims?.(text, command.id) ?? false;
    if (score < SURE_MATCH)
      return claimed || (inSeveralSteps(text) && (queen?.takes(text) ?? false));
    return claimed;
  }

  /**
   * Read-only mode (GU-10): a command that only looks goes through, and one that changes something is refused,
   * the same way Guardian refuses the step of a task. The stop and the help always work.
   */
  private readOnlyRefusal(
    commandId: string,
    slots: unknown,
    settings: Settings,
    context: RunContext,
  ): CommandResult | null {
    if (!settings.guardian.readOnly) return null;
    const kind = kindOfCommand(commandId, slots);
    if (kind === 'none' || (kind !== null && ACTION_CATALOG[kind].risk === 'observe')) return null;
    return this.readOnlyAnswer(context);
  }

  /**
   * The first of the cards of a stopped request, which said what its stop could not undo, goes to where the bar can no
   * longer be looked at: a notice. A notice that cannot be shown does not take the answer with it.
   */
  private tellOfWhatWasLeft(result: CommandResult): void {
    const card = result.cards.find((candidate) => candidate.kind === 'status');
    if (card?.kind !== 'status') return;
    try {
      this.deps.notify?.({ title: card.title, body: card.detail ?? '' });
    } catch (error) {
      this.deps.logger.warn(
        'A notice of what a stop left behind could not be shown',
        failureForLog(error),
      );
    }
  }

  /** The mode is said besides what a command did, when it was switched on after the command had changed something. */
  private readOnlyNote(context: RunContext): Card {
    return {
      kind: 'status',
      id: this.deps.newId(),
      createdAt: context.now.getTime(),
      tone: 'warning',
      icon: 'lock',
      title: 'Read-only mode is on',
      detail:
        'It was switched on while this ran, so the rest of it was not done. You can turn read-only mode off in Settings > Guardian.',
    };
  }

  private readOnlyAnswer(context: RunContext): CommandResult {
    return {
      cards: [
        {
          kind: 'status',
          id: this.deps.newId(),
          createdAt: context.now.getTime(),
          tone: 'warning',
          icon: 'lock',
          title: 'Read-only mode is on',
          detail:
            "I can look things up, but I won't change anything on this PC. You can turn read-only mode off in Settings > Guardian.",
        },
      ],
      speech: "Read-only mode is on, so I can't do that.",
    };
  }

  /**
   * Why a task was not started, in words that are said as well as shown. While a task is under way these are the
   * assistant's own, which say what to do about it (the manager's do not say how to end it). The manager also answers
   * "busy" while Beekeeper is still starting, which is no task, so the words are only these when the status of the tasks
   * says that one has not ended. Anything else is the manager's own fixed text.
   */
  private refusalOf(
    refused: Extract<StartResult, { ok: false }>,
    services: CommandServices,
  ): string {
    const current = services.tasks.current();
    return refused.reason === 'busy' && current !== null && isTaskStatusActive(current)
      ? ALREADY_WORKING
      : refused.message;
  }

  /** The card of a task that was asked for: the task, or why it was not started. */
  private startedCard(started: StartResult, context: RunContext): Card {
    if (started.ok) return taskCardOf(started.view);
    return {
      kind: 'status',
      id: this.deps.newId(),
      createdAt: context.now.getTime(),
      tone: 'warning',
      icon: 'info',
      title: this.refusalOf(started, context.services),
    };
  }

  /**
   * Words about the user's own things are a task only once the user says so: the question says that the model that plans the task is given them, and shows them, and nothing is sent before the
   * yes. What it comes to takes the place of the question.
   */
  private offerTask(
    queen: QueenPort,
    text: string,
    context: RunContext,
    why: 'files' | 'heard' = 'files',
  ): CommandResult {
    const words = text.trim().replace(/\s+/g, ' ');
    const shown = words.length > SHOWN_WORDS ? `${words.slice(0, SHOWN_WORDS)}…` : words;
    const offer: TaskOffer = { withdrawn: false };
    let started: StartResult | undefined;
    const question = context.services.confirm.request({
      action: 'start-task',
      ...(why === 'heard'
        ? { title: 'Start a task?', detail: `“${shown}”`, confirmLabel: 'Start' }
        : {
            title: 'Start a task about your own files?',
            detail: `A task gives your words to the AI model that plans it (Settings > AI): “${shown}”. Until you say yes, they stay on this PC.`,
            confirmLabel: 'Start the task',
          }),
      danger: false,
      run: () => {
        // A late yes sends nothing once the offer was taken back (`withdrawTaskOffers`, the request deleted) or the Queen no longer takes the words.
        if (!offer.withdrawn && queen.takes(text)) started = queen.start(text);
        return Promise.resolve();
      },
      outcome: () =>
        started === undefined
          ? {
              kind: 'status',
              id: this.deps.newId(),
              createdAt: context.now.getTime(),
              tone: 'neutral',
              icon: 'info',
              title: 'No task was started',
              detail: 'Nothing was sent. Ask again if you still want it.',
            }
          : this.startedCard(started, context),
    });
    if (question.kind === 'confirm') {
      this.offers.set(question.confirmId, offer);
      // A question that is never answered is taken back once there are many.
      for (const [confirmId, oldest] of this.offers) {
        if (this.offers.size <= MAX_OFFERS) break;
        oldest.withdrawn = true;
        this.offers.delete(confirmId);
      }
    }
    return {
      cards: [question],
      speech:
        why === 'heard'
          ? 'Start a task?'
          : 'That is about your own files. Start a task for it? Please confirm on the screen.',
      pin: true,
    };
  }

  /**
   * What no command understood. `heard`: the words were spoken, and may be the words of a television or a talk that woke
   * Beekeeper: nothing is opened and no new task is begun for them without a yes.
   */
  private async fallback(
    text: string,
    context: RunContext,
    settings: Settings,
    generation: number,
    heard = false,
    woken = false,
  ): Promise<CommandResult> {
    // "stop the alarm" once it has rung: it is answered, and goes to no task, model or search.
    const rung = answerToRungAlarm(text, context);
    if (rung !== null) return rung;
    // A request to get something done that no command knows is the Queen's, when she is on.
    const queen = this.deps.queen;
    if (queen?.takes(text)) {
      const kept = keptFromTheQueen(text);
      if (!kept && !asksAboutTheirThings(text)) {
        // While a task runs she refuses a new one, and says so: that is told as it was, and nothing is offered.
        const current = context.services.tasks.current();
        const running =
          queen.active?.() === true || (current !== null && isTaskStatusActive(current));
        if (heard && !running) return this.offerTask(queen, text, context, 'heard');
        const started = queen.start(text);
        const card = this.startedCard(started, context);
        if (started.ok) return { cards: [card], speech: 'On it.', pin: true };
        // A request that is refused is said aloud as well as shown: the user may not be looking at the bar.
        return { cards: [card], speech: this.refusalOf(started, context.services) };
      }
      // What is asked about the user's things, and words that look through them and hand something on, are hers only on their yes.
      if (!kept || mayBeATask(text)) return this.offerTask(queen, text, context);
    }
    // The user's own things: no model and no browser is given the words, and the answer says so.
    const own = readings(text).find((read) => keepsWords(read));
    if (own !== undefined) return webSearchFallback(own, context);
    // A television can wake the bar: right after the wake word, words that ask nothing go to no model and are only shown, with a button to search for them where a search is let.
    if (woken && !asksSomething(text)) {
      return heardFallback(text, context, !(settings.ai.localOnly || settings.guardian.readOnly));
    }
    const streamer = this.deps.streamer;
    // Whether some model can answer (Azure switched on and set up, or a model the user added) is the
    // streamer's to say: gating on the Azure switch here would leave a model on this PC unused.
    if (streamer?.isConfigured()) {
      const cardId = this.deps.newId();
      const card: AnswerCard = {
        kind: 'answer',
        id: cardId,
        createdAt: context.now.getTime(),
        markdown: '',
        streaming: true,
        model: streamer.modelName(),
      };
      this.activeStreams += 1;
      const owner = this.abort;
      this.streamAbort = owner;
      if (owner !== null) this.streamOwners.set(cardId, owner);
      // "Copy that" copies the answer that is on the bar, which is the one that is being written: the text is kept as it comes, so that it is what is copied while the answer is still
      // being written and when it ended short (a stop, a failure), and not the answer that came before it (c-ui 092516 F1). It is the text of this request while no other has begun
      // (`abort` is the run of the newest request) and what was said is not forgotten (a private session ended, the history was cleared: the generation is the one that the request took
      // when it began, before it waited for anything), and while the row of its request is not deleted from the history (`withdrawn`).
      const answerOf: AnswerOwner = { row: null, withdrawn: false };
      this.writing.set(cardId, answerOf);
      let written = '';
      const observed = (event: StreamEvent): void => {
        if (event.delta !== undefined) {
          written += event.delta;
          if (
            !answerOf.withdrawn &&
            this.generation === generation &&
            this.abort === owner &&
            written.trim() !== ''
          ) {
            this.last = { text: written, owner: answerOf };
          }
        }
        this.deps.emitStream(event);
      };
      void streamer
        .stream({ cardId, prompt: text, turns: this.turns }, context.signal, observed)
        .catch((error: unknown) => {
          this.deps.logger.error('AI answer failed:', failureForLog(error));
          this.deps.emitStream({ cardId, error: 'The answer could not be completed.' });
        })
        .finally(() => {
          this.activeStreams = Math.max(0, this.activeStreams - 1);
          this.streamOwners.delete(cardId);
          this.writing.delete(cardId);
          if (this.streamAbort === owner) this.streamAbort = null;
        });
      return { cards: [card], pin: true };
    }
    // The words went to no model and no task, so they would open a browser tab: a change, like the search command.
    if (settings.guardian.readOnly) return this.readOnlyAnswer(context);
    // And they would carry the user's words to a search engine, which "Keep questions on this PC" promises never to do:
    // the user did not ask for a search, only for an answer, and none can be had on this PC.
    if (settings.ai.localOnly) return this.localOnlyAnswer(context);
    if (heard) return heardFallback(text, context);
    return (await this.searchOnly(text, context)) ?? webSearchFallback(text, context);
  }

  /**
   * "open google and search for cats and email them to sam", with no model and no task to take it: the search is made with its own words, and the rest is said not to be done. Null when
   * the words are no search that goes on to more.
   */
  private async searchOnly(text: string, context: RunContext): Promise<CommandResult | null> {
    const split = splitStep(text);
    if (split === null) return null;
    const search = this.deps.engine.parse(split.head, { now: context.now, turns: this.turns });
    if (search === null || !SEARCHES_THE_WEB.has(search.command.id)) return null;
    const found = await runIntent(search, context);
    return this.onlySearched(found, split.step, context);
  }

  private localOnlyAnswer(context: RunContext): CommandResult {
    return {
      cards: [
        {
          kind: 'status',
          id: this.deps.newId(),
          createdAt: context.now.getTime(),
          tone: 'warning',
          icon: 'lock',
          title: 'Keep questions on this PC is on',
          detail:
            'No model on this PC can answer that, and I will not search the web with your words. Set up a model on this PC in Settings > AI, or turn "Keep questions on this PC" off.',
        },
      ],
      speech: 'No model on this PC can answer that, so I did not search the web.',
    };
  }
}
