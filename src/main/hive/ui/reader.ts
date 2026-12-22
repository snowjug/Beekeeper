/**
 * A window, read through Windows UI Automation. A helper script does the asking (it is run by `app.ts` through the same
 * PowerShell runner as every other helper); this module names the window to be read, checks that what comes back is about
 * that window and is where that window is, cleans it and cuts it to size. Every word in the reply was chosen by an app or a
 * web page: it is data for a model, never an instruction, and a reply that does not have the shape it should is not
 * trusted at all.
 */
import { z } from 'zod';
import { failureForLog } from '@shared/failure';
import { countHidden, singleLine, stripHidden } from '@shared/guardian/text';
import type { Logger } from '@shared/logger';
import {
  INTERACTIVE_KINDS,
  kindOfControlType,
  MAX_UI_CONTROLS,
  MAX_UI_ID_CHARS,
  MAX_UI_NAME_CHARS,
  MAX_UI_TEXT_CHARS,
  MAX_UI_TEXTS,
  MAX_UI_TITLE_CHARS,
  MAX_UI_VISITS,
  namesSecret,
  UI_STATES,
  type UiControl,
  type UiRect,
  type UiState,
  type UiText,
  type UiWindow,
} from '@shared/hive/ui';
import { scanForInjection, taints } from '../../guardian/untrusted';

export type UiReadFailure =
  'unavailable' | 'timeout' | 'nothing' | 'stopped' | 'failed' | 'changed';

const WORDS: Readonly<Record<UiReadFailure, string>> = {
  unavailable: 'Reading what is in a window is not available on this PC.',
  timeout: 'Reading the window took too long.',
  nothing: 'That window is gone, so there is nothing to read.',
  stopped: 'Reading the window was stopped.',
  failed: 'The window could not be read.',
  changed: 'The window changed while it was read, so what was read is not used.',
};

export class UiReadError extends Error {
  constructor(readonly code: UiReadFailure) {
    super(WORDS[code]);
    this.name = 'UiReadError';
  }
}

/** The window that is to be read, as the window probe told it. */
export interface ReadTarget {
  /** The handle of the window, as text. */
  id: string;
  /** The process that the window belongs to. */
  pid: number;
  /** Where the probe saw the window, in the pixels of the screen. */
  bounds: UiRect;
}

/** What the helper is asked to keep to. */
export interface UiReadArgs {
  WindowHandle: number;
  ProcessId: number;
  MaxControls: number;
  MaxTexts: number;
  MaxTextChars: number;
  MaxVisits: number;
}

export interface WindowReaderDeps {
  /**
   * Runs the helper and resolves with what it reported. A failure may carry a `code`: "unsupported" (not Windows),
   * "timeout" or "not-found" (the window is gone). The signal ends the helper.
   */
  run: (args: UiReadArgs, signal: AbortSignal) => Promise<unknown>;
  logger: Logger;
  /**
   * Passwords and card numbers as they are hidden from what tasks read (GU-07), applied to a text before it is cut to what is kept of it, so that no half of one is left at the cut. Default:
   * as it is.
   */
  hide?: (text: string) => string;
}

export interface WindowReader {
  /** The window that was named. Throws a `UiReadError`. */
  read: (target: ReadTarget, signal: AbortSignal) => Promise<UiWindow>;
}

const LIMITS = {
  MaxControls: MAX_UI_CONTROLS,
  MaxTexts: MAX_UI_TEXTS,
  // More than is kept: the helper cuts too, and what is hidden has to be found before any cut (c-cor 203347 F1).
  MaxTextChars: MAX_UI_TEXT_CHARS * 2,
  MaxVisits: MAX_UI_VISITS,
} as const;

const MAX_APP_CHARS = 260;
/** The end of a text that the helper cut that may be half a value: longer than the longest card number or account number as it is written. */
const CUT_END_CHARS = 100;
const MAX_KIND_CHARS = 30;
/** The kinds of control whose words are read, and that are told from one that holds a secret (as the helper tells them). */
const WORD_KINDS: readonly string[] = ['edit box', 'document'];
/** What the helper keeps of a name (`$maxNameChars` of ui-tree.ps1): what is more of one is never seen. */
const MAX_NAME_KEPT = 300;
/** No screen is bigger than this: a control of another size is not a control that can be pointed at. */
const MAX_EXTENT_PX = 20_000;
/**
 * Controls whose middles are this close in height are on one row of the window. The rows are bands of this height counted from
 * the top of the window, and not from the top of the screen: a window that is dragged takes its controls with it, and where the
 * bands would lie on the screen is no matter to which of them a control is in.
 */
const ROW_PX = 12;
/** A reply with more entries than this is not from the helper that was asked for far fewer. */
const MAX_ENTRIES = 5000;
/**
 * How far the window that UI Automation reports may be from the one that the probe saw: the frame that is drawn and the
 * rectangle of the window differ by the borders that are not seen (about 8 pixels). A window that was read in other pixels
 * (scaled by Windows because the helper was not made aware of the scaling) is off by a fifth or more, and is not used.
 */
const PLACE_SLACK_PX = 24;
const PLACE_SLACK_FRACTION = 0.03;
/**
 * A handle, as the window probe writes it: whole and not zero, with no more digits than fit in a safe integer. It may be
 * negative: a window handle is 32 bits wide, and the 64-bit number that Windows hands over for one that has its high bit set
 * is its sign-extended value.
 */
const HANDLE = /^-?[1-9][0-9]{0,14}$/;
const ID = /^[0-9.-]*$/;

const number = z.number().finite();
const place = { x: number, y: number, width: number, height: number };
/** What a process is numbered by: UI Automation says it as a 32-bit number, and no process has the number zero. */
const pid = z.number().int().min(1).max(2_147_483_647);
/**
 * The processes, other than the window's, that a node belongs to or lies under (its own, and those of the nodes above it): one
 * for each level of a tree that is gone down at the most, with room to spare.
 */
const owners = z.array(pid).max(16).optional();

const ReplySchema = z.object({
  window: z.object({
    handle: z.string(),
    pid: z.number().int(),
    title: z.string(),
    /** The title once the reading was over: a window that was another by then was not read as one. Null: it could not be read. */
    titleEnd: z.string().nullable().optional(),
    app: z.string().nullable().optional(),
    ...place,
  }),
  controls: z
    .array(
      z.object({
        id: z.string().default(''),
        name: z.string().default(''),
        kind: z.string(),
        ...place,
        enabled: z.boolean().default(true),
        focused: z.boolean().default(false),
        state: z.string().default(''),
        /** The helper could not read the state of the control: that is not a state that is none. */
        stateUnread: z.boolean().default(false),
        /** The helper cut the name to what it keeps: what is left of it is no name to tell a control by. */
        nameCut: z.boolean().default(false),
        pids: owners,
      }),
    )
    .max(MAX_ENTRIES),
  texts: z
    .array(
      z.object({
        control: z.string().default(''),
        /**
         * Everything that names the box (what it is called, its id, its help text, its label), as the helper read it when it
         * judged whether the box holds a secret: the helper is not the only one to judge, so that a mistake of one of the two
         * does not hand a secret to a model.
         */
        named: z.array(z.string()).max(8).default([]),
        text: z.string(),
        ...place,
        pids: owners,
      }),
    )
    .max(MAX_ENTRIES)
    .default([]),
  truncated: z.boolean().default(false),
  /** A step of the walk failed: controls may be missing anywhere, and not only at the end of the list. */
  failed: z.boolean().default(false),
  /** Something under a box that holds a secret, or that could not be told from one, was left out on purpose. */
  withheld: z.boolean().default(false),
  textCut: z.boolean().default(false),
  unreadable: z.boolean().default(false),
});

type Reply = z.infer<typeof ReplySchema>;

function rectOf(where: UiRect): UiRect {
  return {
    x: Math.round(where.x),
    y: Math.round(where.y),
    width: Math.round(where.width),
    height: Math.round(where.height),
  };
}

const usable = (rect: UiRect): boolean =>
  rect.width > 0 &&
  rect.height > 0 &&
  rect.width <= MAX_EXTENT_PX &&
  rect.height <= MAX_EXTENT_PX &&
  Math.abs(rect.x) <= MAX_EXTENT_PX * 5 &&
  Math.abs(rect.y) <= MAX_EXTENT_PX * 5;

/**
 * How far a place may go past another and still lie inside it. The helper rounds the left edge and the width of a place each by
 * itself, so a child that fills its parent can come out up to two pixels past an edge of the parent by the rounding alone.
 */
const INSIDE_SLACK_PX = 2;

/** Whether a place lies wholly inside another, the borders included, and the rounding of the edges allowed for (the same place is inside). */
const within = (inner: UiRect, outer: UiRect): boolean =>
  inner.x >= outer.x - INSIDE_SLACK_PX &&
  inner.y >= outer.y - INSIDE_SLACK_PX &&
  inner.x + inner.width <= outer.x + outer.width + INSIDE_SLACK_PX &&
  inner.y + inner.height <= outer.y + outer.height + INSIDE_SLACK_PX;

/** What a control is, in plain words, as it is told. */
const kindOf = (entry: { kind: string }): string =>
  singleLine(kindOfControlType(entry.kind), MAX_KIND_CHARS) || 'control';

/**
 * Where the boxes lie that this reader judges to hold a secret, by the names that the helper gave of them, once more and by its own
 * words, and whether there is any. The helper does not walk under a box that it judges to hold a secret. When its judgment and this
 * one differ (its list lags behind, or its matching goes wrong), it walked on under the box, and what it found there (the controls,
 * the words) came with the reply and cannot be told from what is not under it but by where it lies: what is inside such a place is
 * left out as the box is. A box whose place cannot be told is one of them all the same, though nothing can be left out by it.
 */
function secretPlaces(reply: Reply): { places: UiRect[]; found: boolean } {
  const places: UiRect[] = [];
  let found = false;
  for (const entry of reply.controls) {
    if (!WORD_KINDS.includes(kindOf(entry)) || !namesSecret(entry.name)) continue;
    found = true;
    const where = rectOf(entry);
    if (usable(where)) places.push(where);
  }
  for (const entry of reply.texts) {
    if (![entry.control, ...entry.named].some(namesSecret)) continue;
    found = true;
    const where = rectOf(entry);
    if (usable(where)) places.push(where);
  }
  return { places, found };
}

/** Whether the window that was read is where the probe saw it, give or take the borders that are not drawn. */
function samePlace(read: UiRect, probed: UiRect): boolean {
  if (read.width <= 0 || read.height <= 0) return false;
  const slack = Math.max(
    PLACE_SLACK_PX,
    Math.round(Math.max(probed.width, probed.height) * PLACE_SLACK_FRACTION),
  );
  return (
    Math.abs(read.x - probed.x) <= slack &&
    Math.abs(read.y - probed.y) <= slack &&
    Math.abs(read.x + read.width - (probed.x + probed.width)) <= slack &&
    Math.abs(read.y + read.height - (probed.y + probed.height)) <= slack
  );
}

/** The row of the window that a control is on, counted from the top of the window (`top`, in the pixels of the screen). */
const rowOf = (control: UiControl, top: number): number =>
  Math.floor((control.rect.y - top + control.rect.height / 2) / ROW_PX);

function cut(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length > max ? characters.slice(0, max).join('') : text;
}

/**
 * What a text was before its invisible characters were taken out, or before something in it was hidden, collected for the check that looks for an instruction in it (characters that cannot
 * be seen are where an instruction is hidden). A good deal more of it is kept than is shown, so that what was hidden between the characters that are shown is in it.
 */
const RAW_ROOM = 4;
const MAX_CONCEALED_CHARS = 60_000;

class Concealed {
  /** What gives orders, kept first and whatever the room is taken by the rest: one of them is enough to taint. */
  private readonly flagged: string[] = [];
  private readonly lines: string[] = [];
  private size = 0;

  note(said: string, shown: number): void {
    if (countHidden(said) === 0) return;
    const raw = cut(said.trim(), shown * RAW_ROOM);
    if (countHidden(raw) === 0 || this.size + raw.length >= MAX_CONCEALED_CHARS) return;
    this.add(raw);
  }

  /** A text that is told with something hidden in it, as it was: hiding it must not keep it from the check (c-sec 203810 F1). */
  keep(said: string, shown: number): void {
    // All of it is looked at before anything is cut: hiding a long value brings what stands after it into view (c-adv 224609 F1).
    const whole = said.trim();
    if (taints(scanForInjection(whole))) {
      this.flagged.push(whole);
      return;
    }
    const raw = cut(whole, shown * RAW_ROOM);
    if (this.size + raw.length < MAX_CONCEALED_CHARS) this.add(raw);
  }

  private add(raw: string): void {
    this.lines.push(raw);
    this.size += raw.length + 1;
  }

  text(): string {
    return [...this.flagged, ...this.lines].join('\n');
  }
}

/** What is told of a text, with what is hidden from tasks hidden: where that changes it, the text as it was is kept for the check. */
type Told = (raw: string, shown: number) => string;

/** One line of text from outside, with nothing hidden in it, cut to a length. */
function oneLine(said: string, max: number, hidden: Concealed): string {
  hidden.note(said, max);
  return singleLine(said, max);
}

/** The same line, cut at nothing: what is shown of a text is cut short, and two texts that differ past the cut are two texts. */
const wholeLine = (said: string): string => singleLine(said, Number.POSITIVE_INFINITY);

function stateOf(said: string): UiState {
  return (UI_STATES as readonly string[]).includes(said) ? (said as UiState) : '';
}

/** The processes, other than the window's, that a node of the reply belongs to or lies under, once each; none when there are none. */
function foreignPids(said: readonly number[] | undefined, own: number): { pids?: number[] } {
  const others = Array.from(new Set(said ?? [])).filter((one) => one !== own);
  return others.length === 0 ? {} : { pids: others };
}

function controlsOf(
  reply: Reply,
  hidden: Concealed,
  places: readonly UiRect[],
  told: Told,
): { controls: UiControl[]; truncated: boolean } {
  const controls: UiControl[] = [];
  for (const entry of reply.controls) {
    const rect = rectOf(entry);
    if (!usable(rect)) continue;
    const kind = kindOf(entry);
    // The helper gives no name and no id for a box that holds a secret (some providers put what is typed in the name). A box that
    // it gave a name that says so all the same (its list of words lags behind, or its matching went wrong) is given none here
    // either, as it is judged once more by the very words that the reader holds: only what is generic of it is told.
    if (WORD_KINDS.includes(kind) && namesSecret(entry.name)) {
      if (INTERACTIVE_KINDS.includes(kind)) {
        controls.push({
          id: '',
          name: '',
          kind,
          rect,
          enabled: entry.enabled,
          focused: entry.focused,
          state: '',
          ...foreignPids(entry.pids, reply.window.pid),
        });
      }
      continue;
    }
    // What lies inside such a box is left out too: the helper walked on under it.
    if (places.some((place) => within(rect, place))) continue;
    const said = told(entry.name, MAX_UI_NAME_CHARS);
    const name = oneLine(said, MAX_UI_NAME_CHARS, hidden);
    // What is shown of a name is cut short; the whole of it (as far as the helper kept it) is what two controls are told apart by.
    const whole = singleLine(said, MAX_NAME_KEPT);
    // A button without a name is still a button; a pane or a picture without one says nothing.
    if (name === '' && !INTERACTIVE_KINDS.includes(kind)) continue;
    const state = stateOf(entry.state);
    controls.push({
      id: entry.id.length <= MAX_UI_ID_CHARS && ID.test(entry.id) ? entry.id : '',
      name,
      kind,
      rect,
      enabled: entry.enabled,
      focused: entry.focused,
      state,
      // A state that the helper could not read, or that is not one that is known, is not the state of a control that has none.
      ...(entry.stateUnread || (entry.state !== '' && state === '') ? { stateUnread: true } : {}),
      ...(whole === name ? {} : { fullName: whole }),
      // Two names that are told alike once something in them is hidden are still two (c-cor 203347 F3).
      ...(said === entry.name ? {} : { identity: singleLine(entry.name, MAX_NAME_KEPT) }),
      ...(entry.nameCut ? { nameCut: true } : {}),
      ...foreignPids(entry.pids, reply.window.pid),
    });
  }
  const top = rectOf(reply.window).y;
  controls.sort((a, b) => rowOf(a, top) - rowOf(b, top) || a.rect.x - b.rect.x);
  const truncated = reply.truncated || controls.length > MAX_UI_CONTROLS;
  return { controls: controls.slice(0, MAX_UI_CONTROLS), truncated };
}

function textsOf(
  reply: Reply,
  hidden: Concealed,
  places: readonly UiRect[],
  told: Told,
): { texts: UiText[]; cut: boolean } {
  const texts: UiText[] = [];
  let left = reply.textCut;
  for (const entry of reply.texts) {
    // The helper does not read a box that holds a secret. If one of its boxes is named like such a box all the same (a word
    // of the name was hidden from it, or its matching went wrong), its words are not passed on: every name that the helper
    // looked at is read as a person reads it.
    if ([entry.control, ...entry.named].some(namesSecret)) {
      left = true;
      continue;
    }
    // The words of a box that lies inside one that holds a secret are left out too: the helper walked on under it.
    if (places.some((place) => within(rectOf(entry), place))) {
      left = true;
      continue;
    }
    const said = told(entry.text, MAX_UI_TEXT_CHARS);
    const read = stripHidden(said).trim();
    // What the helper cut may end in half a value, which is taken for none: where hiding made the words short enough for that end to be shown, it is left off (counted as `cut` counts).
    const room =
      entry.text.length < LIMITS.MaxTextChars - 1
        ? MAX_UI_TEXT_CHARS
        : Math.max(0, Math.min(MAX_UI_TEXT_CHARS, Array.from(read).length - CUT_END_CHARS));
    const text = cut(read, room);
    if (text === '') continue;
    // Where the box is tells whether another window lies over it: words of a box that is nowhere that can be told are not kept.
    const where = rectOf(entry);
    if (!usable(where)) {
      left = true;
      continue;
    }
    if (texts.length === MAX_UI_TEXTS) {
      left = true;
      break;
    }
    if (Array.from(said).length > MAX_UI_TEXT_CHARS) left = true;
    hidden.note(entry.text, MAX_UI_TEXT_CHARS);
    texts.push({
      control: oneLine(told(entry.control, MAX_UI_NAME_CHARS), MAX_UI_NAME_CHARS, hidden),
      text,
      ...(said === entry.text ? {} : { identity: stripHidden(entry.text).trim() }),
      rect: where,
      ...foreignPids(entry.pids, reply.window.pid),
    });
  }
  return { texts, cut: left };
}

function failureOf(error: unknown): UiReadFailure {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'unsupported':
      return 'unavailable';
    case 'timeout':
      return 'timeout';
    case 'not-found':
      return 'nothing';
    default:
      return 'failed';
  }
}

export function createWindowReader(deps: WindowReaderDeps): WindowReader {
  const hide = deps.hide ?? ((text: string): string => text);
  return {
    read: async (target, signal) => {
      if (!HANDLE.test(target.id) || !Number.isSafeInteger(target.pid) || target.pid <= 0) {
        throw new UiReadError('failed');
      }
      if (signal.aborted) throw new UiReadError('stopped');
      let data: unknown;
      try {
        data = await deps.run(
          { WindowHandle: Number(target.id), ProcessId: target.pid, ...LIMITS },
          signal,
        );
      } catch (error) {
        if (error instanceof UiReadError) throw error;
        deps.logger.warn('A window could not be read', failureForLog(error));
        throw new UiReadError(signal.aborted ? 'stopped' : failureOf(error));
      }
      // A stop that came while the helper ran is not answered with what it found.
      if (signal.aborted) throw new UiReadError('stopped');
      const parsed = ReplySchema.safeParse(data);
      if (!parsed.success) {
        deps.logger.warn('The helper that reads a window sent something that was not understood');
        throw new UiReadError('failed');
      }
      const { window } = parsed.data;
      if (window.handle !== target.id || window.pid !== target.pid) {
        deps.logger.warn('The helper that reads a window sent what is of another window');
        throw new UiReadError('changed');
      }
      const rect = rectOf(window);
      if (!parsed.data.unreadable && !samePlace(rect, target.bounds)) {
        deps.logger.warn('The window that was read is not where the window that was asked for is');
        throw new UiReadError('changed');
      }
      const hidden = new Concealed();
      const told: Told = (raw, shown) => {
        const said = hide(raw);
        if (said !== raw) hidden.keep(raw, shown);
        return said;
      };
      // What the rules for apps are held to: a long title is cut, and the rules take a cut title as one of which a part is not known.
      const title = oneLine(window.title, MAX_UI_TITLE_CHARS, hidden);
      // What is told of it has what is hidden from tasks hidden, before it is cut: half a number at the cut would not be seen for one.
      const shownTitle = singleLine(told(window.title, MAX_UI_TITLE_CHARS), MAX_UI_TITLE_CHARS);
      // The whole of it is kept beside what is shown when what is shown is cut: it is what two reads are told apart by (never shown).
      const fullTitle = wholeLine(window.title);
      // What was read while the window showed one thing, and ended as another, may be of both: a tab that was switched to
      // one that is never looked at in the middle of the reading is not told by the title of the start alone. A title that
      // could not be read again confirms nothing either, and is not a window that is gone.
      if (window.titleEnd === null) {
        deps.logger.warn(
          'The title of the window could not be read again when the reading was over',
        );
        throw new UiReadError('changed');
      }
      // What the window was called at the start and at the end is told apart whole, as it was read, and not as it is shown: two
      // titles that begin the same and differ past where what is shown of a title is cut are two (a tab, or a document with a long
      // name, that was switched to another in the middle of the reading).
      if (window.titleEnd !== undefined && wholeLine(window.titleEnd) !== wholeLine(window.title)) {
        deps.logger.warn('The window that was read had another title when the reading was over');
        throw new UiReadError('changed');
      }
      const secret = secretPlaces(parsed.data);
      const { controls, truncated } = controlsOf(parsed.data, hidden, secret.places, told);
      const { texts, cut: textCut } = textsOf(parsed.data, hidden, secret.places, told);
      const app = window.app == null ? '' : singleLine(window.app, MAX_APP_CHARS);
      // A box that this reader judges to hold a secret and the helper did not is something that was left out on purpose, as the
      // helper says of one that it judges: the read is not one that a wait can say that nothing changed on.
      const left = secret.found;
      return {
        handle: window.handle,
        pid: window.pid,
        title,
        ...(shownTitle === title ? {} : { shownTitle }),
        ...(fullTitle === title ? {} : { fullTitle }),
        app: app === '' ? null : app,
        rect,
        controls,
        texts,
        concealed: hidden.text(),
        truncated,
        failed: parsed.data.failed || left,
        ...(parsed.data.withheld || left ? { withheld: true as const } : {}),
        textCut,
        unreadable: parsed.data.unreadable,
      };
    },
  };
}
