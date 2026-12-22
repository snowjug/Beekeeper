/**
 * What the tools that read a window say to a model, and what they work out from two reads of it: how a control is named,
 * what is listed of a window (and how much of it), which controls a few words are about, what changed between two
 * reads and where a mark goes. All of it is plain functions of the data that the reader made.
 *
 * Every name and every title in a window was chosen by the app, or by the web page that it shows: it goes to the model
 * in quotes, as JSON, on a line of its own, so that it can neither end its line nor pass for another one.
 */
import { asRead, asShown, singleLine } from '@shared/guardian/text';
import type { Point } from '@shared/hive/drive';
import {
  MAX_UI_NAME_CHARS,
  MAX_UI_TITLE_CHARS,
  type UiControl,
  type UiRect,
  type UiText,
  type UiWindow,
} from '@shared/hive/ui';

/** The most characters that a read lists its controls in, and the most that it gives of the words in the window. */
export const LIST_BUDGET = 5000;
export const TEXT_BUDGET = 5000;
/** The most controls that a search by name lists. */
export const MAX_FOUND = 40;
/** How many controls are listed as a sample when a search by name finds none. */
const SAMPLE = 15;
/** The most lines that a change is told in. */
const MAX_CHANGE_LINES = 8;
/** A control that is not further than this from where it was, in pixels, has not moved: nothing is still to the pixel. */
const MOVED_PIXELS = 8;
/** The mark goes this far beyond the control on every side, so that it does not cover it. */
const PADDING_PIXELS = 3;
/** How much of a control has to be on the picture for a mark to be put on it. */
const VISIBLE_SHARE = 0.5;
const MAX_KIND_CHARS = 40;
const MAX_APP_CHARS = 60;
const MAX_FIND_SHOWN = 80;

const quote = (text: string, max = MAX_UI_NAME_CHARS): string =>
  JSON.stringify(singleLine(text, max));

/** What a person reads of a control in a line: what kind it is and what it is called. */
export function labelOf(control: Pick<UiControl, 'kind' | 'name'>): string {
  const kind = singleLine(control.kind, MAX_KIND_CHARS);
  return control.name === '' ? `${kind} (no name)` : `${kind} ${quote(control.name)}`;
}

const appOf = (window: Pick<UiWindow, 'app'>): string =>
  window.app === null || window.app === '' ? '' : ` (${singleLine(window.app, MAX_APP_CHARS)})`;

/** What a window is called, as it is told: a long title has what is hidden from tasks hidden in it. */
const titleOf = (window: Pick<UiWindow, 'title' | 'shownTitle'>): string =>
  window.shownTitle ?? window.title;

const nameOfWords = (control: string): string =>
  control === '' ? 'an unnamed control' : quote(control);

// ---------------------------------------------------------------------------------------------------------------------
// The name of a control
// ---------------------------------------------------------------------------------------------------------------------

/** "r3.12": the 12th control of the 3rd read of a window. The number of a read counts up; it never comes back. */
export function controlRef(read: number, index: number): string {
  return `r${read}.${index}`;
}

const REF = /^r([1-9]\d{0,3})\.([1-9]\d{0,3})$/;

export function parseRef(text: string): { read: number; index: number } | null {
  const match = REF.exec(text);
  return match === null ? null : { read: Number(match[1]), index: Number(match[2]) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Looking for a control by what it is called
// ---------------------------------------------------------------------------------------------------------------------

export interface Found {
  control: UiControl;
  /** Its place in the read, counted from 1: what its name ("r3.12") ends with. */
  index: number;
}

/** Text as it is compared: what a reader sees of it, in lower case, with the spaces made one. */
const plain = (text: string): string => asRead(text).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The controls that every one of the words is in the name or the kind of: the one called exactly so first, then those
 * whose name begins with it, then the rest, each group in the order of the window. A control is looked for by the whole of
 * its name, as far as the helper kept it, and not by what is shown of it: a name that is shown cut short may hold the words that
 * are looked for past the cut (the name of a file at the end of a long label). Only what is shown of a name is ever told.
 */
function rank(controls: readonly UiControl[], find: string): Found[] {
  const wanted = plain(find);
  if (wanted === '') return [];
  const words = wanted.split(' ');
  const scored: Array<Found & { score: number }> = [];
  controls.forEach((control, at) => {
    const name = plain(control.fullName ?? control.name);
    const both = `${name} ${plain(control.kind)}`.trim();
    if (!words.every((word) => both.includes(word))) return;
    const score =
      name === wanted || both === wanted
        ? 0
        : name.startsWith(wanted) || both.startsWith(wanted)
          ? 1
          : 2;
    scored.push({ control, index: at + 1, score });
  });
  scored.sort((left, right) => left.score - right.score || left.index - right.index);
  return scored.map(({ control, index }) => ({ control, index }));
}

export function matchControls(controls: readonly UiControl[], find: string): Found[] {
  return rank(controls, find).slice(0, MAX_FOUND);
}

/**
 * Where a control that was read earlier is in a later read of the window: the control that the program still gives the
 * same id, or else the only control of that kind with that name. Never by where it was: windows move, and another
 * control may be there now. A name alone finds a control again only when it was the only one so called in the read that it
 * was in (`original`, which is the control alone when it is not given): with a twin, the one that is left may be the twin. And
 * only when both reads gave every control of the window (`whole`, which they did when it is not given): what a read that was
 * left short does not give may hold another control that is called the same, in the read that it was in or in the one that it is
 * looked for in. An id is of one control only, and finds it whatever was left out.
 */
export function relocate(
  old: UiControl,
  controls: readonly UiControl[],
  original: readonly UiControl[] = [old],
  whole: { original: boolean; current: boolean } = { original: true, current: true },
): UiControl | null {
  if (old.id !== '') {
    const same = controls.filter((control) => control.id === old.id);
    const only = same.length === 1 ? same[0] : undefined;
    // The program may give the id of a control to another thing (a button that says Save, and then Send): it is the same
    // control only if it is called what it was called.
    if (only !== undefined && only.kind === old.kind && sameName(only, old)) {
      return only;
    }
  }
  if (!whole.original || !whole.current) return null;
  if (old.name === '' || hasTwin(old, original)) return null;
  const alike = controls.filter((control) => control.kind === old.kind && sameName(control, old));
  return alike.length === 1 ? (alike[0] ?? null) : null;
}

/** Whether a read gave every control of its window: no limit was reached, and no step of it failed. */
export const wholeRead = (read: Pick<UiWindow, 'truncated' | 'failed'>): boolean =>
  !read.truncated && !read.failed;

/** Whether another control of a read is of the kind and the name that this one is: a name does not tell the two apart. */
export function hasTwin(control: UiControl, read: readonly UiControl[]): boolean {
  return read.filter((other) => other.kind === control.kind && sameName(other, control)).length > 1;
}

/** What a control is compared by: the whole of its name, as far as it was kept, also where something in it is hidden from what is told. */
const comparedName = (control: UiControl): string =>
  plain(control.identity ?? control.fullName ?? control.name);

/**
 * Whether two controls are called the same: by the whole of the name, as far as it was kept (what is shown of a long name is
 * cut short, and two names that differ past the end of it are two names), and never by a name that the helper cut short
 * (what is left of it cannot tell controls apart).
 */
function sameName(left: UiControl, right: UiControl): boolean {
  if (left.nameCut === true || right.nameCut === true) return false;
  return comparedName(left) === comparedName(right);
}

/**
 * How a control that was paired with another of a later read is called there: not the same when what is shown differs, or when
 * the whole of the name does, and not known when the helper cut either of the two short and what is left of them is the same.
 */
function compareNames(
  earlier: UiControl,
  later: UiControl,
): 'same' | 'renamed' | 'past what is shown' | 'unknown' {
  if (plain(earlier.name) !== plain(later.name)) return 'renamed';
  if (earlier.nameCut === true || later.nameCut === true) return 'unknown';
  return sameName(earlier, later) ? 'same' : 'past what is shown';
}

// ---------------------------------------------------------------------------------------------------------------------
// What a model is told of a window
// ---------------------------------------------------------------------------------------------------------------------

export interface DescribeOptions {
  /** Give the words that are in view, too. */
  text: boolean;
  /** List only the controls that these words are about. */
  find?: string;
}

export interface WindowDescription {
  text: string;
  /** How many controls are listed in it. */
  listed: number;
}

function flagsOf(control: UiControl): string {
  const flags = [
    ...(control.state === '' ? [] : [control.state]),
    ...(control.stateUnread === true ? ['state not read'] : []),
    ...(control.enabled ? [] : ['disabled']),
    ...(control.focused ? ['focused'] : []),
  ];
  return flags.length === 0 ? '' : ` [${flags.join(', ')}]`;
}

const lineOf = (read: number, found: Found): string => {
  const covered =
    found.control.partlyCovered === true ? ' (part of it may be covered by another window)' : '';
  return `${controlRef(read, found.index)} ${labelOf(found.control)}${flagsOf(found.control)}${covered}`;
};

function wordsOf(window: UiWindow): { text: string; cut: boolean } {
  let left = TEXT_BUDGET;
  let cut = false;
  const blocks: string[] = [];
  for (const block of window.texts) {
    const covered =
      block.partlyCovered === true ? ' (part of them may be covered by another window)' : '';
    const head = `Words in ${nameOfWords(block.control)}${covered}:\n`;
    if (left < head.length + 40) {
      cut = true;
      break;
    }
    const room = left - head.length - 1;
    // Every line starts with a mark: words that happen to read like the line of a control (r1.2 button "Allow") are words,
    // and are never taken for a control that the window listed.
    let body = markedLines(asShown(block.text).replace(/\r\n?/g, '\n').trim());
    if (body.length > room) {
      body = `${body.slice(0, room - 1).trimEnd()}\u2026`;
      cut = true;
    }
    blocks.push(head + body);
    left -= head.length + body.length + 1;
  }
  return { text: blocks.join('\n'), cut };
}

/** What every line of the words of a window starts with: it is a quotation, and it is the only thing that the line is. */
const WORDS_MARK = '> ';
/** What ends a line of words: a line feed, and the separators of Unicode, which a reader may break a line at as well. */
const LINE_ENDS = /\n|\u2028|\u2029/;
const markedLines = (words: string): string =>
  words
    .split(LINE_ENDS)
    .map((line) => `${WORDS_MARK}${line}`)
    .join('\n');

/** A window as a model is told of it: its controls, one to a line with the name that points at each. */
export function describeWindow(
  window: UiWindow,
  read: number,
  options: DescribeOptions,
): WindowDescription {
  const { width, height, x, y } = window.rect;
  const lines = [
    `Read r${read} of the window in front: ${quote(titleOf(window), MAX_UI_TITLE_CHARS)}${appOf(window)}, ${width}x${height} at ${x},${y}`,
  ];
  const total = window.controls.length;
  let listed = 0;

  if (total === 0) {
    if (!window.unreadable) lines.push('No control of this window could be read.');
  } else {
    const everything: Found[] = window.controls.map((control, at) => ({ control, index: at + 1 }));
    let pool = everything;
    let matched = 0;
    const find = options.find;
    if (find !== undefined && plain(find) !== '') {
      const matches = rank(window.controls, find);
      matched = matches.length;
      if (matched === 0) {
        lines.push('No control is called like that. Some of the controls of this window:');
        pool = everything.slice(0, SAMPLE);
      } else {
        pool = matches.slice(0, MAX_FOUND);
        lines.push(`${matched} of ${total} controls match ${quote(find, MAX_FIND_SHOWN)}:`);
      }
    }
    let used = 0;
    for (const found of pool) {
      const line = lineOf(read, found);
      if (used + line.length + 1 > LIST_BUDGET) break;
      lines.push(line);
      used += line.length + 1;
      listed += 1;
    }
    const more = (matched > 0 ? matched : total) - listed;
    if (more > 0) {
      lines.push(
        `${more} more ${more === 1 ? 'control is' : 'controls are'} not listed. ` +
          (matched > 0
            ? 'Use more words in find to narrow it down.'
            : 'Call read_window again with find: "part of a name" to list the controls that match.'),
      );
    }
  }

  if (options.text) {
    const words = wordsOf(window);
    lines.push(words.text === '' ? 'No words are in view in this window.' : words.text);
    if (words.cut) lines.push('Some of the words were left off to keep this short.');
    if (window.textCut) lines.push('Some words in the window were not read.');
    if (window.textCovered === true) {
      lines.push(
        'Another window lies over this one, and the words that are under it were left out.',
      );
    }
  } else if (window.texts.length > 0) {
    lines.push('The window has words in view too: call read_window with text: true to read them.');
  }
  if (window.truncated)
    lines.push(
      'More controls were in the window than were read: those near the end of it are missing.',
    );
  if (window.controlsCovered === true) {
    lines.push(
      'Another window lies over this one, and the controls that are under it were left out, so controls may be missing anywhere in this list: a control that is not listed may still be there.',
    );
  }
  if (window.othersLeftOut === true) {
    lines.push(
      window.failed
        ? 'Part of this window belongs to another program that is not looked at, or that could not be told, and was left out, so controls may be missing anywhere in this list: a control that is not listed may still be there. Use look_at_screen to check what matters.'
        : 'Part of this window belongs to another program that is not looked at, or that could not be told, and was left out.',
    );
  }
  if (window.withheld === true) {
    lines.push(
      'Part of the window was left out because it may hold a secret (a password box, a box that is called like one, or one that could not be told from one): nothing that is in it was read, and controls may be missing anywhere in this list.',
    );
  } else if (window.failed && window.controlsCovered !== true && window.othersLeftOut !== true) {
    lines.push(
      'A step of reading the window failed, so controls may be missing anywhere in this list: a control that is not listed may still be there. Use look_at_screen to check what matters.',
    );
  }
  if (window.unreadable) {
    lines.push(
      'Windows did not let Beekeeper read what is in this window (a program that runs with more rights does not, ' +
        'and neither does one that draws its own controls). Use look_at_screen to see it instead.',
    );
  }
  return { text: lines.join('\n'), listed };
}

// ---------------------------------------------------------------------------------------------------------------------
// What changed between two reads of a window
// ---------------------------------------------------------------------------------------------------------------------

export interface Changes {
  /** What a person would call a change: another window, a title, a control that came, went or switched, words. */
  strong: string[];
  /** What may be nothing: a window that moved, controls that were scrolled. Only worth a mention when nothing else is. */
  weak: string[];
  /**
   * What the strong changes are, in full and as one text: two pairs of reads that differ in the same way have the same
   * one, and it is empty when nothing differs. The lines are for a person and say less (they do not give the words that
   * changed, and they stop after a few): they cannot tell whether a change is the same one that was seen before.
   */
  fingerprint: string;
}

const signature = (control: UiControl): string =>
  `${control.state}|${control.enabled ? '' : 'disabled'}`;

/** Words as they are compared: what a reader sees of them, with the spaces made one. */
const readable = (text: string): string => asRead(text).replace(/\s+/g, ' ').trim();

const sameWords = (left: string, right: string): boolean =>
  left.replace(/\s+/g, ' ').trim() === right.replace(/\s+/g, ' ').trim();

type Pair = readonly [before: number, after: number];

/** A place in a window, in the pixels of the window: where it is in the window, which is no matter to where the window is on the screen. */
const inside = (rect: UiRect, frame: UiRect): UiRect => ({
  x: rect.x - frame.x,
  y: rect.y - frame.y,
  width: rect.width,
  height: rect.height,
});

/** How far apart two places are: how far apart their sides are, added up. */
const gap = (earlier: UiRect, later: UiRect): number =>
  Math.abs(earlier.x - later.x) +
  Math.abs(earlier.y - later.y) +
  Math.abs(earlier.width - later.width) +
  Math.abs(earlier.height - later.height);

const moved = (earlier: UiRect, later: UiRect): boolean =>
  Math.abs(earlier.x - later.x) > MOVED_PIXELS ||
  Math.abs(earlier.y - later.y) > MOVED_PIXELS ||
  Math.abs(earlier.width - later.width) > MOVED_PIXELS ||
  Math.abs(earlier.height - later.height) > MOVED_PIXELS;

const sameSize = (left: UiRect, right: UiRect): boolean =>
  Math.abs(left.width - right.width) <= MOVED_PIXELS &&
  Math.abs(left.height - right.height) <= MOVED_PIXELS;

/**
 * Pairs what two reads of a window hold of one sort when nothing else tells them apart: the pairs that are the least apart first,
 * and the one that comes first in its read where two are as far apart. `apart` says how far apart two are, or null when they may
 * not be paired. What is left is given in the order that it comes in. The order in which a program lists what it holds is never
 * what pairs two things: it changes when what is shown does not.
 */
function pairNear(
  earlier: readonly number[],
  later: readonly number[],
  apart: (was: number, now: number) => number | null,
): { pairs: Pair[]; earlierLeft: number[]; laterLeft: number[] } {
  const options: Array<{ was: number; now: number; far: number }> = [];
  for (const was of earlier) {
    for (const now of later) {
      const far = apart(was, now);
      if (far !== null) options.push({ was, now, far });
    }
  }
  options.sort((a, b) => a.far - b.far || a.was - b.was || a.now - b.now);
  const pairs: Pair[] = [];
  const pairedWas = new Set<number>();
  const pairedNow = new Set<number>();
  for (const { was, now } of options) {
    if (pairedWas.has(was) || pairedNow.has(now)) continue;
    pairs.push([was, now]);
    pairedWas.add(was);
    pairedNow.add(now);
  }
  return {
    pairs,
    earlierLeft: earlier.filter((was) => !pairedWas.has(was)),
    laterLeft: later.filter((now) => !pairedNow.has(now)),
  };
}

/**
 * Pairs what two reads of a window hold of one sort when two or more of them slid together: `slide` says how far a thing of the
 * earlier read would have to slide to be one of the later read (null when the two are not the same thing), and the things that
 * slid by the same distance, to what is no movement, are as they were: a window that was scrolled, or laid out again a row lower,
 * is no change of what it holds. Pairing by how near two lie would pair each with another one that lies where it lay (`pairNear`
 * has no other way to tell), and each pair would be a change. Things that went their different ways (two that changed places) are
 * no slide, and one that went alone is not paired here. What is left is given in the order that it comes in.
 */
function pairSlid(
  earlier: readonly number[],
  later: readonly number[],
  slide: (was: number, now: number) => { across: number; down: number } | null,
): { pairs: Pair[]; earlierLeft: number[]; laterLeft: number[] } {
  const pairs: Pair[] = [];
  let earlierLeft = [...earlier];
  let laterLeft = [...later];
  for (;;) {
    let best: { pairs: Pair[]; earlierLeft: number[]; laterLeft: number[] } | null = null;
    let bestSlide = Number.POSITIVE_INFINITY;
    for (const was of earlierLeft) {
      for (const now of laterLeft) {
        const reference = slide(was, now);
        if (reference === null) continue;
        const together = pairNear(earlierLeft, laterLeft, (other, then) => {
          const sliding = slide(other, then);
          if (sliding === null) return null;
          const across = Math.abs(sliding.across - reference.across);
          const down = Math.abs(sliding.down - reference.down);
          return across <= MOVED_PIXELS && down <= MOVED_PIXELS ? across + down : null;
        });
        const far = Math.abs(reference.across) + Math.abs(reference.down);
        if (
          together.pairs.length >= 2 &&
          (best === null ||
            together.pairs.length > best.pairs.length ||
            (together.pairs.length === best.pairs.length && far < bestSlide))
        ) {
          best = together;
          bestSlide = far;
        }
      }
    }
    if (best === null) break;
    pairs.push(...best.pairs);
    earlierLeft = best.earlierLeft;
    laterLeft = best.laterLeft;
  }
  return { pairs, earlierLeft, laterLeft };
}

/**
 * Whether a group of controls that are called the same and have no id looks scrolled: more of the controls lie at the place of
 * another one, all as far from it as each other, than lie at their own place, each in the state that it was in. What lies where
 * another lay is then no more than a control that came to the place of another, and of the two ways to explain the two reads the
 * one that needs no control to have changed is the one that holds.
 */
function scrolled(
  wasAll: readonly number[],
  nowAll: readonly number[],
  before: readonly UiControl[],
  after: readonly UiControl[],
  frames: { before: UiRect; after: UiRect },
): boolean {
  const stayed = new Set<number>();
  const shifts = new Map<string, Set<number>>();
  for (const was of wasAll) {
    for (const now of nowAll) {
      const earlier = before[was] as UiControl;
      const later = after[now] as UiControl;
      if (signature(earlier) !== signature(later) || !sameSize(earlier.rect, later.rect)) continue;
      const from = inside(earlier.rect, frames.before);
      const to = inside(later.rect, frames.after);
      const across = to.x - from.x;
      const down = to.y - from.y;
      if (Math.abs(across) <= MOVED_PIXELS && Math.abs(down) <= MOVED_PIXELS) {
        stayed.add(was);
        continue;
      }
      const key = `${String(Math.round(across / MOVED_PIXELS))},${String(Math.round(down / MOVED_PIXELS))}`;
      shifts.set(key, (shifts.get(key) ?? new Set<number>()).add(was));
    }
  }
  const most = Math.max(0, ...[...shifts.values()].map((explained) => explained.size));
  return most >= 2 && most > stayed.size;
}

/**
 * Which control of the later read is the one of the earlier read, by its id when it has one, else by what it is called, and, of
 * those that are called the same, by where they lie (the ones that lie where they lay first, as long as every state was read, the
 * list was not scrolled and no control was put into it or taken out of it), then by what they are (the ones that are just as they
 * were), then by how near they lie.
 */
function pairUp(
  before: readonly UiControl[],
  after: readonly UiControl[],
  frames: { before: UiRect; after: UiRect },
): { pairs: Pair[]; gone: number[]; added: number[]; undecided: Set<number> } {
  const pairs: Pair[] = [];
  const takenBefore = new Set<number>();
  const takenAfter = new Set<number>();

  const byId = (controls: readonly UiControl[]): Map<string, number[]> => {
    const ids = new Map<string, number[]>();
    controls.forEach((control, at) => {
      if (control.id !== '') ids.set(control.id, [...(ids.get(control.id) ?? []), at]);
    });
    return ids;
  };
  const idsBefore = byId(before);
  const idsAfter = byId(after);
  for (const [id, wasAt] of idsBefore) {
    const nowAt = idsAfter.get(id);
    const was = wasAt[0];
    const now = nowAt?.[0];
    if (wasAt.length !== 1 || nowAt?.length !== 1 || was === undefined || now === undefined)
      continue;
    if (before[was]?.kind !== after[now]?.kind) continue;
    pairs.push([was, now]);
    takenBefore.add(was);
    takenAfter.add(now);
  }

  // By the whole of the name, as far as it was kept: what is shown of a long name is cut short, and two names that differ past the
  // end of it are two names. A name that the helper cut short is a key of its own: it is the same as another of its kind only
  // up to where it was cut, which is not told apart from a name that is whole.
  const keyOf = (control: UiControl): string =>
    `${control.kind}\u0000${control.nameCut === true ? 'cut' : 'whole'}\u0000${comparedName(control)}`;
  const groupsBefore = new Map<string, number[]>();
  const groupsAfter = new Map<string, number[]>();
  before.forEach((control, at) => {
    if (!takenBefore.has(at))
      groupsBefore.set(keyOf(control), [...(groupsBefore.get(keyOf(control)) ?? []), at]);
  });
  after.forEach((control, at) => {
    if (!takenAfter.has(at))
      groupsAfter.set(keyOf(control), [...(groupsAfter.get(keyOf(control)) ?? []), at]);
  });
  const gone: number[] = [];
  const added: number[] = [];
  /** The controls of the earlier read that are paired with one of a group whose states cannot be compared (see below). */
  const undecided = new Set<number>();
  /** How far apart two controls lie, each in the pixels of its own window. */
  const apart = (was: number, now: number): number =>
    gap(
      inside((before[was] as UiControl).rect, frames.before),
      inside((after[now] as UiControl).rect, frames.after),
    );
  for (const [key, wasAll] of groupsBefore) {
    const nowAll = groupsAfter.get(key) ?? [];
    // Controls that are called the same, and have no id to tell them by, are told apart by what they are as they were read. One
    // of them whose state could not be read is none of the others whose state was read, and no other of them that could not be
    // read either (which of them is which is not known): the group is told apart by whether its controls are enabled alone, and
    // no state of it is compared, or two that could not be read would be taken for each other and the two that were read left to
    // be taken for one control that changed.
    const unread = [...wasAll.map((at) => before[at]), ...nowAll.map((at) => after[at])].some(
      (control) => control?.stateUnread === true,
    );
    const alike = unread
      ? (control: UiControl): string => (control.enabled ? '' : 'disabled')
      : signature;
    // Controls that lie where they lay, and are the only ones there, are the same control, whatever they say of themselves now:
    // two that are called the same and have no id have nothing in common but the place, and a switch that was turned the other
    // way in its place is a change, and not a control that moved, however a state of another that is like it would pair them.
    // Not when a state of the group could not be read (which control is which is not known then), not when the list was
    // scrolled (the controls that are in the state that they were in are then the ones that moved, each as far as the others),
    // and not when a control was put into the list or taken out of it (the ones that follow it move by as much as the controls
    // are apart, and each of them lies where another lay).
    let stationary: ReturnType<typeof pairNear> = {
      pairs: [],
      earlierLeft: wasAll,
      laterLeft: nowAll,
    };
    if (
      !unread &&
      wasAll.length === nowAll.length &&
      !scrolled(wasAll, nowAll, before, after, frames)
    ) {
      const stayed = (was: number, now: number): boolean =>
        !moved(
          inside((before[was] as UiControl).rect, frames.before),
          inside((after[now] as UiControl).rect, frames.after),
        );
      const lyingWhereWas = new Map<number, number>();
      const lyingWhereNow = new Map<number, number>();
      for (const was of wasAll) {
        for (const now of nowAll) {
          if (!stayed(was, now)) continue;
          lyingWhereWas.set(was, (lyingWhereWas.get(was) ?? 0) + 1);
          lyingWhereNow.set(now, (lyingWhereNow.get(now) ?? 0) + 1);
        }
      }
      stationary = pairNear(wasAll, nowAll, (was, now) =>
        stayed(was, now) && lyingWhereWas.get(was) === 1 && lyingWhereNow.get(now) === 1
          ? apart(was, now)
          : null,
      );
    }
    // Controls that are just as they were cancel each other, so that the ones that differ are paired with each other. Those that
    // lie nearest to each other are paired first: a program lists controls that are called the same in another order without
    // any of them having moved, and where they come in the list says nothing of which is which.
    const cancelled = pairNear(stationary.earlierLeft, stationary.laterLeft, (was, now) =>
      alike(after[now] as UiControl) === alike(before[was] as UiControl) ? apart(was, now) : null,
    );
    const remaining = pairNear(cancelled.earlierLeft, cancelled.laterLeft, apart);
    for (const [was, now] of [...stationary.pairs, ...cancelled.pairs, ...remaining.pairs]) {
      pairs.push([was, now]);
      if (unread) undecided.add(was);
    }
    gone.push(...remaining.earlierLeft);
    groupsAfter.set(key, remaining.laterLeft);
  }
  for (const rest of groupsAfter.values()) added.push(...rest);
  gone.sort((a, b) => a - b);
  added.sort((a, b) => a - b);
  return { pairs, gone, added, undecided };
}

/** What the words of a box are compared by: as they were read, also where something in them is hidden from what is told. */
const comparedWords = (block: UiText): string => asRead(block.identity ?? block.text);

/**
 * Which block of words of the later read is the one of the earlier read, for blocks of one control name. A program lists boxes that
 * are called the same (or not at all) in any order, so nothing is paired by where it comes in the list: the blocks that are as
 * they were (the same words, in the same place of the window) cancel each other, so do blocks that slid together (the same words,
 * all by the same distance: a window that was scrolled), and the blocks that are left are paired by where they lie. A block that
 * has no partner is gone, or is new.
 */
function pairWords(
  earlier: readonly UiText[],
  later: readonly UiText[],
  frames: { before: UiRect; after: UiRect },
): { pairs: Pair[]; gone: number[]; added: number[] } {
  const place = (was: number, now: number): [UiRect, UiRect] => [
    inside((earlier[was] as UiText).rect, frames.before),
    inside((later[now] as UiText).rect, frames.after),
  ];
  const apart = (was: number, now: number): number => gap(...place(was, now));
  const asWas = (was: number, now: number): boolean =>
    sameWords(comparedWords(earlier[was] as UiText), comparedWords(later[now] as UiText)) &&
    !moved(...place(was, now));
  const unchanged = pairNear([...earlier.keys()], [...later.keys()], (was, now) =>
    asWas(was, now) ? apart(was, now) : null,
  );
  // Blocks that slid by one distance, with their words, are as they were as well (the window was scrolled): the pairing by
  // where they lie that follows would pair each with the one that lies where it lay.
  const slid = pairSlid(unchanged.earlierLeft, unchanged.laterLeft, (was, now) => {
    if (!sameWords(comparedWords(earlier[was] as UiText), comparedWords(later[now] as UiText))) {
      return null;
    }
    const [from, to] = place(was, now);
    return { across: to.x - from.x, down: to.y - from.y };
  });
  const rest = pairNear(slid.earlierLeft, slid.laterLeft, apart);
  return {
    pairs: [...unchanged.pairs, ...slid.pairs, ...rest.pairs].sort((a, b) => a[0] - b[0]),
    gone: rest.earlierLeft,
    // In the order that they lie in the window, which is the same whatever order they were listed in.
    added: [...rest.laterLeft].sort(
      (a, b) =>
        (later[a] as UiText).rect.y - (later[b] as UiText).rect.y ||
        (later[a] as UiText).rect.x - (later[b] as UiText).rect.x ||
        a - b,
    ),
  };
}

/** A block of words as it is told: where it lies in the window and what it says. */
interface Told {
  place: UiRect;
  words: string;
}

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * The order that blocks of words are told in: from the top of the window and from its left, the larger first where two begin at
 * one place, and then by what they say. A program lists its boxes in any order, and the same change is told in the same words, and by
 * the same fingerprint, whatever order that is: a wait takes two reads to show one change when their fingerprints are the same.
 */
const inWindowOrder = (left: Told, right: Told): number =>
  left.place.y - right.place.y ||
  left.place.x - right.place.x ||
  right.place.width - left.place.width ||
  right.place.height - left.place.height ||
  compareText(left.words, right.words);

/** What a window that was read twice is told to have, when one of the two reads did not give the whole window. */
export const NOT_WHOLE =
  'Not every control of the window was read, so controls that came or went cannot be told.';

/** The same, for the words of the window: a block of words that is in one read and not in the other may be what was not read. */
export const NOT_WHOLE_WORDS =
  'Not all of the words of the window were read, so words that came or went cannot be told.';

/** What is said when two controls are called the same only up to where the helper cut their names short: what was cut tells nothing. */
export const NAMES_TOO_LONG =
  'The names of some controls were too long to be read whole, so a control that was replaced by another that begins the same cannot be told.';

/** What is said when the state of a control could not be read in one of two reads: what it was, or what it is, is not known. */
export const STATES_UNKNOWN =
  'The state of some controls could not be read, so a control that was switched, selected or opened or closed cannot be told.';

/**
 * What is different in a window that was read twice. A control is told by what it is called, never by an id alone. A
 * window that could not be read says nothing (it has no controls to compare), and one that was read in part does not say
 * that a control that is not in the later read is gone, or that one that is only in it is new: it may be the part that was
 * not read (a limit was reached, or a step failed). The same holds for the words: a block of them that is only in one of
 * the reads is told as gone or new only when neither read left words out or was cut or failed. Controls and blocks of words
 * that are called the same (or not at all) are paired by what they are and where they lie, never by where they come in the
 * list: a program lists them in another order without any of them having changed. For the same reason what is told of the words
 * is told in an order that is not the program's (by the names of the controls, and then by where the blocks lie), so that the
 * fingerprint of a change is the same whatever order the boxes are listed in.
 */
export function changesBetween(before: UiWindow, after: UiWindow): Changes {
  if (before.handle !== after.handle || before.pid !== after.pid) {
    const line = `Another window is in front now: ${quote(titleOf(after), MAX_UI_TITLE_CHARS)}${appOf(after)}.`;
    return {
      strong: [line],
      weak: [],
      fingerprint: `${line}\n${after.handle}\n${after.pid}`,
    };
  }
  if (before.unreadable || after.unreadable) return { strong: [], weak: [], fingerprint: '' };
  const whole = !before.truncated && !after.truncated && !before.failed && !after.failed;
  // Words that are in one read and not in the other are told only when both reads gave the words that there were: a block that
  // is missing may be what was not read (the text read was cut, or the control that holds it was not reached).
  const wordsKnown = whole && !before.textCut && !after.textCut;
  let wordsUnknown = false;
  let namesUnknown = false;
  let statesUnknown = false;
  const strong: string[] = [];
  const weak: string[] = [];
  /** What the lines leave out and a change is told by: the words that the words of a control changed to. */
  const details: string[] = [];
  // What a window is called is compared whole, as it was read: what is shown of a long title is cut, and two titles that differ only
  // past the end of what is shown are two (the whole is kept beside what is shown, and is never shown).
  const wholeTitle = (window: UiWindow): string =>
    singleLine(window.fullTitle ?? window.title, Number.POSITIVE_INFINITY);
  if (!sameWords(wholeTitle(before), wholeTitle(after))) {
    const asShown = (window: UiWindow): string => singleLine(titleOf(window), MAX_UI_TITLE_CHARS);
    strong.push(
      sameWords(asShown(before), asShown(after))
        ? 'The title changed: it differs past the end of what is shown of it.'
        : `The title changed to ${quote(titleOf(after), MAX_UI_TITLE_CHARS)}.`,
    );
    // What it changed to is told by the whole of it, which the line does not say: two changes that read alike are told apart by it.
    if (after.fullTitle !== undefined) details.push(`The title\n${wholeTitle(after)}`);
  }

  const frameBefore = before.rect;
  const frameAfter = after.rect;
  const { pairs, gone, added, undecided } = pairUp(before.controls, after.controls, {
    before: frameBefore,
    after: frameAfter,
  });
  pairs.sort((left, right) => left[0] - right[0]);
  const partner = new Map<number, number>(pairs);
  let movedCount = 0;
  for (const [was, now] of pairs) {
    const earlier = before.controls[was] as UiControl;
    const later = after.controls[now] as UiControl;
    const named = compareNames(earlier, later);
    if (named === 'renamed') {
      strong.push(
        `${labelOf(earlier)} is called ${later.name === '' ? '(no name)' : quote(later.name)} now.`,
      );
    } else if (named === 'past what is shown') {
      const where =
        earlier.identity === undefined && later.identity === undefined
          ? 'past the end of what is shown'
          : 'in what is hidden from you';
      strong.push(`${labelOf(earlier)} is called something else now: its name differs ${where}.`);
    } else if (named === 'unknown') {
      namesUnknown = true;
    }
    if (earlier.stateUnread === true || later.stateUnread === true || undecided.has(was)) {
      // A state that could not be read is no state that is none: what the control was, or is, is not known, and that is not told
      // as a change (a check box that was on is not "not on any more" because its state could not be asked for). The same for a
      // control that is called like another and was paired with one of them by where it comes, when a state in the group could not
      // be read: which of them is which is not known.
      statesUnknown = true;
    } else if (earlier.state !== later.state) {
      strong.push(
        later.state === ''
          ? `${labelOf(later)} is not ${earlier.state} any more.`
          : `${labelOf(later)} is now ${later.state}.`,
      );
    }
    if (earlier.enabled !== later.enabled) {
      strong.push(`${labelOf(later)} is ${later.enabled ? 'enabled' : 'disabled'} now.`);
    }
    if (moved(inside(earlier.rect, frameBefore), inside(later.rect, frameAfter))) movedCount += 1;
  }

  const wasFocused = before.controls.findIndex((control) => control.focused);
  const isFocused = after.controls.findIndex((control) => control.focused);
  // Where the focus is told of only what was read: a control that is not in a read that was cut short may be the one that
  // had it (or has it).
  if (isFocused >= 0) {
    if ((wasFocused < 0 && whole) || (wasFocused >= 0 && partner.get(wasFocused) !== isFocused)) {
      strong.push(`The focus moved to ${labelOf(after.controls[isFocused] as UiControl)}.`);
    }
  } else if (wasFocused >= 0 && (whole || partner.has(wasFocused))) {
    strong.push(`The focus left ${labelOf(before.controls[wasFocused] as UiControl)}.`);
  }

  const names = [
    ...new Set([
      ...before.texts.map((one) => one.control),
      ...after.texts.map((one) => one.control),
    ]),
  ].sort(compareText);
  for (const name of names) {
    const was = before.texts.filter((one) => one.control === name);
    const now = after.texts.filter((one) => one.control === name);
    const blocks = pairWords(was, now, { before: frameBefore, after: frameAfter });
    const edited: Told[] = [];
    for (const [at, next] of blocks.pairs) {
      const earlier = was[at] as UiText;
      const later = now[next] as UiText;
      if (!sameWords(comparedWords(earlier), comparedWords(later))) {
        edited.push({ place: inside(earlier.rect, frameBefore), words: readable(later.text) });
      }
    }
    for (const { words } of edited.sort(inWindowOrder)) {
      strong.push(`The words in ${nameOfWords(name)} changed.`);
      details.push(`${name}\n${words}`);
    }
    for (let lost = 0; lost < blocks.gone.length; lost += 1) {
      if (wordsKnown) strong.push(`The words in ${nameOfWords(name)} are gone.`);
      else wordsUnknown = true;
    }
    const came = blocks.added.map((at): Told => {
      const block = now[at] as UiText;
      return { place: inside(block.rect, frameAfter), words: readable(block.text) };
    });
    for (const { words } of came.sort(inWindowOrder)) {
      if (wordsKnown) {
        strong.push(`There are words in ${nameOfWords(name)} now.`);
        details.push(`${name}\n${words}`);
      } else {
        wordsUnknown = true;
      }
    }
  }
  if (wordsUnknown) weak.push(NOT_WHOLE_WORDS);
  if (namesUnknown) weak.push(NAMES_TOO_LONG);
  if (statesUnknown) weak.push(STATES_UNKNOWN);

  if (whole) {
    for (const at of gone) strong.push(`Gone: ${labelOf(before.controls[at] as UiControl)}.`);
    for (const at of added) strong.push(`New: ${labelOf(after.controls[at] as UiControl)}.`);
  } else if (gone.length + added.length > 0) {
    weak.push(NOT_WHOLE);
  }

  if (!sameSize(frameBefore, frameAfter)) {
    weak.push('The window was resized.');
  } else if (moved(frameBefore, frameAfter)) {
    weak.push('The window was moved.');
  }
  if (movedCount > 0) {
    weak.push(
      `${movedCount} ${movedCount === 1 ? 'control' : 'controls'} moved: the window was scrolled or changed shape.`,
    );
  }
  return { strong: capLines(strong), weak, fingerprint: [...strong, ...details].join('\n') };
}

function capLines(lines: string[]): string[] {
  if (lines.length <= MAX_CHANGE_LINES) return lines;
  const kept = lines.slice(0, MAX_CHANGE_LINES - 1);
  return [...kept, `and ${lines.length - kept.length} more changes.`];
}

// ---------------------------------------------------------------------------------------------------------------------
// Where a mark goes
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A box for a control, as the places of a picture of the screen (fractions of it). `frame` is where that picture is on the
 * screen, in pixels, and the control is in the same pixels: nothing here depends on how large the screen or its scaling
 * is. The box is a little larger than the control and cut to the picture; none is made when most of the control is
 * outside of it (it is on another monitor, or was scrolled out of view).
 */
export function boxFor(rect: UiRect, frame: UiRect): { from: Point; to: Point } | null {
  const numbers = [
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    frame.x,
    frame.y,
    frame.width,
    frame.height,
  ];
  if (!numbers.every((value) => Number.isFinite(value))) return null;
  if (frame.width < 2 || frame.height < 2 || rect.width <= 0 || rect.height <= 0) return null;
  const left = Math.max(rect.x, frame.x);
  const top = Math.max(rect.y, frame.y);
  const right = Math.min(rect.x + rect.width, frame.x + frame.width);
  const bottom = Math.min(rect.y + rect.height, frame.y + frame.height);
  if (right <= left || bottom <= top) return null;
  if (((right - left) * (bottom - top)) / (rect.width * rect.height) < VISIBLE_SHARE) return null;
  const fraction = (pixel: number, start: number, length: number): number =>
    (pixel - start) / (length - 1);
  return {
    from: {
      x: fraction(Math.max(frame.x, rect.x - PADDING_PIXELS), frame.x, frame.width),
      y: fraction(Math.max(frame.y, rect.y - PADDING_PIXELS), frame.y, frame.height),
    },
    to: {
      x: fraction(
        Math.min(frame.x + frame.width - 1, rect.x + rect.width + PADDING_PIXELS),
        frame.x,
        frame.width,
      ),
      y: fraction(
        Math.min(frame.y + frame.height - 1, rect.y + rect.height + PADDING_PIXELS),
        frame.y,
        frame.height,
      ),
    },
  };
}
