/**
 * What a task has typed on the screen, followed as the text of the field it is typing into. A secret cannot be typed
 * in one go (the tools refuse text that looks like one), so it may be typed in pieces: the start now and the end later,
 * the end first and the start put in front of it by moving the cursor, the middle in last, or with something between
 * the pieces that is deleted afterwards. What matters is what the field holds, so the text is followed with its cursor
 * through every step that can be followed (typing, Left, Right, Ctrl+Home, Ctrl+End, Backspace, Delete) and each step is
 * checked against the field it would make, never against the piece alone. Home and End go to the start and the end of
 * the line that is shown, which in a box that wraps is not a line of the text: they lose the cursor, as the arrows up
 * and down do.
 *
 * A click, or a key that changes the field or the cursor in a way that cannot be followed (Enter, Tab, Up, Control and
 * Alt chords, a selection), loses the cursor: the next piece may then go anywhere in what was typed, so it is tried at
 * every place, and also with whatever separates the pieces left out. Nothing is refused for being lost: only a piece
 * that would make a secret is. Where what the field holds can no longer be told from what is followed (a selection
 * typed over or taken away, a word deleted, a paste), no piece is proved harmless by it, and every typing and deletion
 * after that is one that a person is asked about.
 *
 * Pure: a step is `check`ed, which changes nothing, and `apply`ed only when it is about to be done, so that a step
 * that is declined, denied or never done leaves no trace.
 */
import { asRead } from '@shared/guardian/text';
import { redactString } from '@shared/redact';

/** What one step does to the field. */
export type FieldEdit =
  | { kind: 'type'; text: string }
  | { kind: 'move'; to: 'left' | 'right' | 'home' | 'end' | 'top' | 'bottom' }
  | { kind: 'erase'; direction: 'back' | 'forward' }
  /**
   * Something that may change what is in the field, or where the cursor is, in a way that cannot be followed. It may
   * make a selection ('make': Shift and the arrows, a drag, a double click) or leave one as it is ('keep': a chord that
   * does not touch the text), and any other collapses one. It may take away what is selected, or text that cannot be told
   * (`deletes`: 'selection' only takes something away when there is a selection), or put in text that is not told (a
   * paste).
   */
  | {
      kind: 'lost';
      selection?: 'make' | 'keep';
      deletes?: 'selection' | 'unknown';
      inserts?: 'unknown';
    };

/** Why a step is not allowed: it would make something that looks like a secret, or there is more text than is followed. */
export type FieldProblem = 'secret' | 'too-much';

/** The most that is typed in a task: all of it is followed, so that no part of a secret is ever forgotten. */
export const MAX_FIELD_CHARS = 3000;
/** How far from a piece the text around it is looked at: the most that a secret has to be made of, either side. */
const AROUND = 120;
/** How many units of text a character that is not plain may be, when it is deleted. */
const MAX_CHARACTER_UNITS = 8;

/** A character of the keyboard: one unit of text, and one step of the cursor in every text box. */
const PLAIN = /^[\x20-\x7e]$/;
const LETTER = /^[a-z]$/;
const DIGIT = /^[0-9]$/;

const looksSecret = (text: string): boolean => redactString(text) !== text;

/** Text without what could stand between the pieces of a secret and be deleted: spaces, dots, every sign but - _ = :. */
const squash = (text: string): string => text.replace(/[^A-Za-z0-9_=:-]/g, '');

/** Whether `piece` put into `text` at any place, with the text around it, looks like a secret. */
function anywhereSecret(text: string, piece: string): boolean {
  if (piece === '') return false;
  for (let at = 0; at <= text.length; at += 1) {
    const around = text.slice(Math.max(0, at - AROUND), at) + piece + text.slice(at, at + AROUND);
    if (looksSecret(around)) return true;
  }
  return false;
}

/**
 * Whether the deletion of one character of `text`, whichever it is, makes it look like a secret: what keeps a key from
 * being one may be a single character (a colon between its parts, a letter in front of it). A character that is not
 * plain may be more than one unit, so each of the ways it could go is tried.
 */
function anyDeletionSecret(text: string): boolean {
  for (let at = 0; at < text.length; at += 1) {
    const units = PLAIN.test(text.charAt(at)) ? 1 : MAX_CHARACTER_UNITS;
    for (let removed = 1; removed <= units; removed += 1) {
      const around =
        text.slice(Math.max(0, at - AROUND), at) + text.slice(at + removed, at + removed + AROUND);
      if (looksSecret(around) || looksSecret(squash(around))) return true;
    }
  }
  return false;
}

export class TypedField {
  private text = '';
  /** Where the cursor is in the text; null when that is not known (and never is again, in this task). */
  private caret: number | null = 0;
  /** How many times the text was typed into, or deleted from, since the cursor was lost. */
  private lostEdits = 0;
  /**
   * Where, in the text, the piece begins that has been typed one step after another since the cursor was lost: those
   * steps put it in one place, wherever that is, so the whole of it is tried at every place. Null when nothing was
   * typed since, or when something has moved the cursor or deleted since the last typing.
   */
  private runStart: number | null = null;
  /**
   * Whether text may be selected in the field: something selected it, or left a selection as it was (Shift and the
   * arrows, a drag, a double click, a chord with Control), and nothing has collapsed or replaced it since. What is typed
   * then replaces all that is selected, and a deletion takes all of it away: that is not one character at the cursor,
   * and it cannot be checked against what the field would hold, so a person is asked.
   */
  private selecting = false;
  /**
   * Whether the text that is followed may no longer be the text that the field holds, in a way that cannot be told: a
   * selection was typed over or taken away, a word was deleted, something was pasted, or a character was deleted that
   * was not known (the cursor was lost, the character was not plain, the engine did not say that it was done). A key may
   * then be in the field though no piece that was typed makes one (what kept it from being one is gone, or a start of it
   * came with the clipboard), so what is followed proves no piece harmless: all typing and deletion after it asks, for the
   * rest of the task. Nothing makes the text followed again, not even what is typed.
   */
  private blind = false;

  /** Whether the step may be done; null if so. Changes nothing. */
  check(edit: FieldEdit): FieldProblem | null {
    switch (edit.kind) {
      case 'type':
        return this.checkTyping(edit.text);
      case 'erase':
        return this.checkErasing(edit.direction);
      case 'move':
      case 'lost':
        return null;
    }
  }

  /**
   * Whether the step is one whose place in the field is no longer known: typing or deleting after the cursor was lost
   * and something was typed or deleted since, so that where one went in relation to the other cannot be told; typing
   * or deleting where something may be selected, which it replaces or takes away; or taking text away that cannot be
   * told. Such a step cannot be checked against what the field really holds, so a person is asked about it. Changes
   * nothing.
   */
  untracked(edit: FieldEdit): boolean {
    if (this.blind && (edit.kind === 'type' || edit.kind === 'erase')) return true;
    if (this.text.length > 0) {
      const takesAway = edit.kind === 'lost' && edit.deletes !== undefined;
      if (this.selecting && (edit.kind === 'type' || edit.kind === 'erase' || takesAway))
        return true;
      if (edit.kind === 'lost' && edit.deletes === 'unknown') return true;
    }
    if (this.caret !== null || this.lostEdits === 0) return false;
    if (edit.kind === 'erase') return true;
    return edit.kind === 'type' && this.runStart === null;
  }

  /** The step was done: the field takes it, as far as it can be followed. */
  apply(edit: FieldEdit): void {
    switch (edit.kind) {
      case 'type':
        this.takeSelection();
        this.selecting = false;
        if (this.caret === null) {
          this.runStart ??= this.text.length;
          this.text += edit.text;
          this.lostEdits += 1;
          return;
        }
        this.text = this.text.slice(0, this.caret) + edit.text + this.text.slice(this.caret);
        this.caret += edit.text.length;
        return;
      case 'move':
        this.selecting = false;
        this.move(edit.to);
        return;
      case 'erase':
        this.takeSelection();
        this.selecting = false;
        this.erase(edit.direction);
        return;
      case 'lost':
        this.noteUnknownText(edit);
        this.moveWithoutKnowing();
        if (edit.selection === 'make') this.selecting = true;
        else if (edit.selection === undefined) this.selecting = false;
        return;
    }
  }

  /**
   * The step may or may not have been done (the engine holds it for the user, or did not say, or the call failed on the
   * way): what may be in the field is followed, the cursor is not, and what comes after cannot be told from where it goes.
   */
  applyUncertain(edit: FieldEdit): void {
    switch (edit.kind) {
      case 'type':
        this.takeSelection();
        if (this.caret !== null) this.loseCaret();
        this.text += edit.text;
        this.lostEdits += 1;
        this.runStart = null;
        return;
      case 'erase':
        this.takeSelection();
        // It may or may not have been done: the text that is followed may have one character more than the field.
        if (this.text.length > 0) this.blind = true;
        if (this.caret !== null) this.loseCaret();
        this.lostEdits += 1;
        this.runStart = null;
        return;
      case 'move':
        this.moveWithoutKnowing();
        return;
      case 'lost':
        this.noteUnknownText(edit);
        this.moveWithoutKnowing();
        // Whether a selection was made or collapsed is not known either: one that may be there stays.
        if (edit.selection === 'make') this.selecting = true;
        return;
    }
  }

  /** What is typed or deleted where something may be selected takes it away, and what it was is not known. */
  private takeSelection(): void {
    if (this.selecting && this.text.length > 0) this.blind = true;
  }

  /**
   * A step that is no typing or deletion may take away text that was followed (a word, or a selection that is there), or
   * put in text that is not (a paste): either way the text that is followed is no longer the field's.
   */
  private noteUnknownText(edit: Extract<FieldEdit, { kind: 'lost' }>): void {
    const takesAway =
      this.text.length > 0 &&
      (edit.deletes === 'unknown' || (edit.deletes === 'selection' && this.selecting));
    if (takesAway || edit.inserts !== undefined) this.blind = true;
  }

  /** The cursor is not known from here on: nothing has been typed or deleted since. */
  private loseCaret(): void {
    this.caret = null;
    this.lostEdits = 0;
    this.runStart = null;
  }

  /** Something moves the cursor, or changes the text, in a way that cannot be followed. */
  private moveWithoutKnowing(): void {
    if (this.caret !== null) this.loseCaret();
    else if (this.lostEdits > 0) this.runStart = null;
  }

  private checkTyping(piece: string): FieldProblem | null {
    if (this.text.length + piece.length > MAX_FIELD_CHARS) return 'too-much';
    if (this.caret !== null) {
      const made = this.text.slice(0, this.caret) + piece + this.text.slice(this.caret);
      return looksSecret(made) || looksSecret(squash(asRead(made))) ? 'secret' : null;
    }
    // The cursor is lost: what is typed after it may be anywhere, and what stands between the pieces may be deleted.
    // The pieces that follow one another are one, and it is that whole piece that is tried at every place.
    const start = this.runStart ?? this.text.length;
    const base = asRead(this.text.slice(0, start));
    const run = asRead(this.text.slice(start) + piece);
    return anywhereSecret(base, run) || anywhereSecret(squash(base), squash(run)) ? 'secret' : null;
  }

  private checkErasing(direction: 'back' | 'forward'): FieldProblem | null {
    // The cursor is lost: the character that goes may be any of them, so each is tried.
    if (this.caret === null) return anyDeletionSecret(asRead(this.text)) ? 'secret' : null;
    const from = direction === 'back' ? this.caret - 1 : this.caret;
    if (from < 0 || from >= this.text.length) return null;
    if (PLAIN.test(this.text.charAt(from))) {
      const made = this.text.slice(0, from) + this.text.slice(from + 1);
      return looksSecret(made) || looksSecret(squash(asRead(made))) ? 'secret' : null;
    }
    // A character that is not plain may be more than one unit: any of the ways it could be deleted is tried.
    for (let units = 1; units <= MAX_CHARACTER_UNITS; units += 1) {
      const start = direction === 'back' ? Math.max(0, this.caret - units) : this.caret;
      const made = this.text.slice(0, start) + this.text.slice(start + units);
      if (looksSecret(made) || looksSecret(squash(asRead(made)))) return 'secret';
    }
    return null;
  }

  private move(to: 'left' | 'right' | 'home' | 'end' | 'top' | 'bottom'): void {
    if (this.caret === null) {
      this.moveWithoutKnowing();
      return;
    }
    // The start and the end of the whole text are the same in one line and in many.
    if (to === 'top' || to === 'bottom') {
      this.caret = to === 'top' ? 0 : this.text.length;
      return;
    }
    if (to === 'home' || to === 'end') {
      // They go to the start or the end of the line that is shown, which in a box that wraps long text is not a line of
      // the text, and in one with more than one line is not the start of the text either: where the cursor is, is not
      // known. (Ctrl+Home and Ctrl+End are the start and the end of it all, in every box.)
      this.loseCaret();
      return;
    }
    const over = to === 'left' ? this.caret - 1 : this.caret;
    if (over < 0 || over >= this.text.length) return;
    if (PLAIN.test(this.text.charAt(over))) this.caret += to === 'left' ? -1 : 1;
    else this.loseCaret();
  }

  private erase(direction: 'back' | 'forward'): void {
    if (this.caret === null) {
      // Something was deleted, and what it was cannot be told: the text keeps what it had (the character that went may be
      // the very one that kept a key from being one), so what is followed is no longer the field's, and what comes next
      // is not known to be where the last piece was.
      if (this.text.length > 0) this.blind = true;
      this.lostEdits += 1;
      this.runStart = null;
      return;
    }
    const from = direction === 'back' ? this.caret - 1 : this.caret;
    if (from < 0 || from >= this.text.length) return;
    if (!PLAIN.test(this.text.charAt(from))) {
      // It may have been more than one unit, and the text that is followed keeps all of it.
      this.blind = true;
      this.loseCaret();
      this.lostEdits = 1;
      return;
    }
    this.text = this.text.slice(0, from) + this.text.slice(from + 1);
    if (direction === 'back') this.caret -= 1;
  }
}

/** A step that moves the cursor without knowing where to: it collapses what is selected and changes no text. */
const LOST_PLAIN: FieldEdit = { kind: 'lost' };

/** A paste: it takes away what is selected and puts in what is on the clipboard, which the field cannot tell. */
export const PASTE: FieldEdit = { kind: 'lost', deletes: 'selection', inserts: 'unknown' };

/**
 * What a chord does to a field: the text it types, a move of the cursor or an erasure that can be followed, a change
 * that cannot (Enter, Tab, the arrows up and down, a selection, any chord with Control or Alt), or nothing when only
 * modifiers are held.
 */
export function editOfChord(keys: readonly string[]): FieldEdit | undefined {
  const names = new Set(keys);
  const plain = keys.find((key) => key !== 'ctrl' && key !== 'shift' && key !== 'alt');
  if (plain === undefined) return undefined;
  // Ctrl+Home and Ctrl+End go to the start and the end of the whole text: that is the same in every text box.
  if (names.has('ctrl') && !names.has('alt') && !names.has('shift')) {
    if (plain === 'home') return { kind: 'move', to: 'top' };
    if (plain === 'end') return { kind: 'move', to: 'bottom' };
  }
  if (names.has('ctrl') || names.has('alt')) {
    // Cut takes away what is selected, and a paste takes it away and puts in what is on the clipboard, which is not told. A
    // chord that deletes a word takes away text that cannot be told, a chord that moves by words only collapses a
    // selection, and Ctrl+A or one with Shift makes one. Any other leaves what is selected as it is.
    if (names.has('ctrl') && plain === 'v') return PASTE;
    if (!names.has('alt') && plain === 'x') return { kind: 'lost', deletes: 'selection' };
    if (!names.has('alt') && (plain === 'backspace' || plain === 'delete')) {
      return { kind: 'lost', deletes: 'unknown' };
    }
    if (names.has('shift') || (plain === 'a' && !names.has('alt'))) {
      return { kind: 'lost', selection: 'make' };
    }
    if (!names.has('alt') && ['left', 'right', 'up', 'down'].includes(plain)) return LOST_PLAIN;
    return { kind: 'lost', selection: 'keep' };
  }
  const shift = names.has('shift');
  if (LETTER.test(plain)) return { kind: 'type', text: shift ? plain.toUpperCase() : plain };
  // A symbol that is typed with Shift is not known, and replaces what is selected as any typing does.
  if (DIGIT.test(plain)) {
    return shift ? { kind: 'lost', deletes: 'selection' } : { kind: 'type', text: plain };
  }
  if (plain === 'space') return { kind: 'type', text: ' ' };
  if (shift) {
    // Shift+Delete is a cut, Shift+Backspace is not told, and Shift with an arrow, Home or End selects.
    if (plain === 'delete') return { kind: 'lost', deletes: 'selection' };
    if (plain === 'backspace') return { kind: 'lost', deletes: 'unknown' };
    return { kind: 'lost', selection: 'make' };
  }
  switch (plain) {
    case 'left':
    case 'right':
    case 'home':
    case 'end':
      return { kind: 'move', to: plain };
    case 'backspace':
      return { kind: 'erase', direction: 'back' };
    case 'delete':
      return { kind: 'erase', direction: 'forward' };
    case 'enter':
    case 'tab':
      // Enter makes a new line in place of what is selected, and Tab a tab, or moves to another field.
      return { kind: 'lost', deletes: 'selection' };
    case 'up':
    case 'down':
    case 'pageup':
    case 'pagedown':
      return LOST_PLAIN;
    default:
      // Escape and the function keys do not touch the text, or a selection that is there.
      return { kind: 'lost', selection: 'keep' };
  }
}
