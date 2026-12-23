/**
 * What a window shows, as Windows UI Automation tells it: its controls with their names, places and states, and the
 * text in its documents and edit boxes. Plain data, made by the main process from what a helper script reports.
 * Everything in it is text that an app or a web page chose, so it is data for a model and never an instruction.
 */
import { asMatched } from '../guardian/text';

/** The most controls of a window that are read, and the longest name of one. */
export const MAX_UI_CONTROLS = 250;
export const MAX_UI_NAME_CHARS = 120;
/** The longest id that a program gives a control. */
export const MAX_UI_ID_CHARS = 80;
/** The most blocks of text that are read from a window, and the longest block. */
export const MAX_UI_TEXTS = 3;
export const MAX_UI_TEXT_CHARS = 4000;
/** The longest title of a window. */
export const MAX_UI_TITLE_CHARS = 300;
/** The most nodes of a window's tree that are looked at while its controls are collected. */
export const MAX_UI_VISITS = 3000;

/**
 * What the name of an edit box or a document says when the box holds a secret: the words of such a box are never read, and
 * neither are its name and its id exported. The helper script holds this very list, and a test holds the two to each other. A
 * name is matched as a person reads it, with what cannot be seen taken out and look-alike forms written plainly (see
 * `namesSecret`). The words of a name of two words may be apart by any run of what is no letter and no digit (a line, a tab,
 * spaces, a dash of any of the dozens that Unicode has, a dot, an underscore, a slash, a mark: no list of those is kept, as
 * a list that lacks one lets a secret through), or not apart at all (an id is often written "apiKey" or "pincode"), and a
 * short word like "pin" is only a word if no letter comes before or after it.
 */
export const SECRET_NAME =
  /pass[^a-z0-9]*(word|code|phrase)|secret|(?<![a-z])(pin|cvv|cvc|otp)(?![a-z])|pin[^a-z0-9]*(code|number)|security[^a-z0-9]*code|card[^a-z0-9]*number|api[^a-z0-9]*key|token|recovery[^a-z0-9]*(key|code|phrase)|private[^a-z0-9]*key|seed[^a-z0-9]*(phrase|words?)|mnemonic|backup[^a-z0-9]*(code|key)|one[^a-z0-9]*time[^a-z0-9]*(code|pass)|verification[^a-z0-9]*code|auth(entication)?[^a-z0-9]*(code|key)|credential/i;

/**
 * Where the words of a name in camel case start, as patterns: after a small letter or a digit that is followed by a capital
 * ("txtPin"), and before the last capital of a run of capitals that is followed by a small letter ("PINCode"). The helper
 * script holds these very patterns, and a test holds the two to each other.
 */
export const CAMEL_BREAKS = ['([a-z0-9])([A-Z])', '([A-Z]+)([A-Z][a-z])'] as const;

/** The words of a name written in camel case, written apart: "txtPin" is "txt Pin" and "PINCode" is "PIN Code". */
function camelApart(text: string): string {
  return CAMEL_BREAKS.reduce(
    (made, source) => made.replace(new RegExp(source, 'g'), '$1 $2'),
    text,
  );
}

/**
 * Whether a name (of a box, its id, its help text or its label) says that the box holds a secret, as a person reads it: as
 * it is written, and with the words of camel case written apart (an id is rarely written with spaces). `asMatched` writes the
 * dotted capital I and the dotless i of Turkish as I and i first ("PİN" is a PIN), takes the marks off the letters ("pássword" is
 * "password") and writes a letter with a stroke as the letter ("tøken" is "token"). This is only for telling a name, and never
 * for what a box says, which stays as it is written.
 */
export function namesSecret(name: string): boolean {
  const plain = asMatched(name);
  return SECRET_NAME.test(plain) || SECRET_NAME.test(camelApart(plain));
}

/** A rectangle of the screen, in pixels of the whole desktop. */
export interface UiRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a control can say of itself besides its name. Empty: it has no such state, or the program does not say. */
export const UI_STATES = ['on', 'off', 'mixed', 'selected', 'expanded', 'collapsed'] as const;
export type UiState = (typeof UI_STATES)[number] | '';

export interface UiControl {
  /** What the program calls the control for as long as it shows it, as text ("42.1311.4"); empty when it gives none. */
  id: string;
  /** What the app called it, on one line with nothing hidden in it. Empty for a control that has no name. */
  name: string;
  /** What kind of control it is, in plain words: "button", "edit box", "menu item". */
  kind: string;
  rect: UiRect;
  enabled: boolean;
  focused: boolean;
  state: UiState;
  /**
   * The program was asked for the state of the control and did not give it (or gave one that is not known): `state` is empty,
   * and that is not what a control that has none says. Two reads are compared by the state of a control only when it was read
   * in both. Left out when the state was read.
   */
  stateUnread?: boolean;
  /**
   * The whole of the name, as far as the helper kept it, when what is shown of it (`name`) is shorter: two controls whose
   * names differ only past the end of what is shown are told apart by this, and by nothing else. Left out when `name` is
   * the whole of it.
   */
  fullName?: string;
  /**
   * The whole of the name as it was read, where what is told of it has something hidden in it (GU-07): two controls whose names are told alike are told apart by it. It is for comparing,
   * and is never shown. Left out when nothing was hidden.
   */
  identity?: string;
  /**
   * The helper itself cut the name short: what is left of it cannot tell this control from another, and no control is
   * found again by it. Left out when it did not.
   */
  nameCut?: boolean;
  /**
   * Another window lies over part of the control, so that some of its name may not be in view: all of the name is given, since
   * what the program says of it does not say which of its words lie where. Left out when none does.
   */
  partlyCovered?: true;
  /**
   * The processes, other than the window's, that the control belongs to or lies under: its own, when it is not the window's, and
   * those of the nodes above it that are not either, once each, the one nearest the window first (a frame, a web view, a window
   * that was put inside another belong to other processes). The program of each is judged as a window of it would be. Left out
   * when the control is of the window's own process and lies under none of another.
   */
  pids?: readonly number[];
}

/** The words in a document or an edit box of the window, as far as they are in view. */
export interface UiText {
  /** The name of the control that holds them. */
  control: string;
  text: string;
  /** The words as they were read, where `text` has something hidden in it: for comparing, never shown (see `UiControl.identity`). */
  identity?: string;
  /** Where the control is that holds them, in the pixels of the screen: what tells whether another window lies over it. */
  rect: UiRect;
  /**
   * Another window lies over part of the control, so that some of the words may not be in view: they are all given, since
   * what the program says of them does not say which lie where. Left out when none does.
   */
  partlyCovered?: true;
  /** The processes, other than the window's, that the control belongs to or lies under (see `UiControl.pids`). Left out when none. */
  pids?: readonly number[];
}

export interface UiWindow {
  /** The window that was read, as the window probe names it, and the process that it belongs to. */
  handle: string;
  pid: number;
  title: string;
  /**
   * The title as it is told, where hiding something in it changes it (GU-07): the rules for apps are held to `title`, which stays as it was read (and cut when long). Left out when nothing was
   * hidden.
   */
  shownTitle?: string;
  /**
   * The whole of the title, as it was read (what cannot be seen taken out and the spaces made one), when what is shown of it
   * (`title`) is shorter: two reads of a window whose titles differ only past the end of what is shown are told apart by this, and
   * by nothing else. It is for comparing, and is never shown. Left out when `title` is the whole of it.
   */
  fullTitle?: string;
  /** The program the window belongs to, when it could be told. */
  app: string | null;
  rect: UiRect;
  /** In reading order: from the top of the window to the bottom, left to right. */
  controls: UiControl[];
  texts: UiText[];
  /**
   * What the title, the names and the words were before the characters that cannot be seen were taken out, for those that
   * had any, one to a line; empty when none had. It is only checked for an instruction that was hidden in it, and is shown
   * to nobody.
   */
  concealed: string;
  /** There were more controls in the window than were read: a limit was reached, and those at the end of the list are missing. */
  truncated: boolean;
  /** A step of the read failed (a node that could not be read): controls may be missing anywhere in the list, not only at its end. */
  failed: boolean;
  /**
   * Something under a box that holds a secret, or that could not be told from one that does, was left unread on purpose (`failed`
   * is true too, as far as what is missing goes). Left out when nothing was.
   */
  withheld?: true;
  /** There were more words in the window than were read, or words that lie wholly under another window were left out. */
  textCut: boolean;
  /** Words were left out because another window lies wholly over the control that holds them (`textCut` is true too). Left out when none were. */
  textCovered?: true;
  /**
   * Controls were left out, with their names, because another window lies wholly over them (`failed` is true too, as far as
   * what is missing goes). Left out when none were.
   */
  controlsCovered?: true;
  /**
   * Controls or words were left out because they belong to, or lie under, a program other than the window's that may not be looked
   * at, or that could not be told (`failed` is true as far as controls go, and `textCut` as far as words go). Left out when none were.
   */
  othersLeftOut?: true;
  /** Windows did not let Beekeeper read what is in the window (a program that runs with more rights, for one). */
  unreadable: boolean;
}

/** The kinds of control that a person presses, types in or picks from: these are kept even when they have no name. */
export const INTERACTIVE_KINDS: readonly string[] = [
  'button',
  'check box',
  'combo box',
  'edit box',
  'hyperlink',
  'list item',
  'menu item',
  'radio button',
  'slider',
  'spinner',
  'split button',
  'tab item',
  'tree item',
];

/** UI Automation's "ControlType.MenuItem" in plain words: "menu item". */
export function kindOfControlType(programmaticName: string): string {
  const words = programmaticName
    .replace(/^ControlType\./, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim();
  if (words === 'edit') return 'edit box';
  return words === '' ? 'control' : words;
}
