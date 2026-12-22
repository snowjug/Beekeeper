/**
 * The one thing that the memory is told by its words, and that code reads: the browser of the user. A thing that is said in words is kept as it was said, and
 * reaches no code; it is a typed memory (a key that the code knows, and a value) only when what was said is an explicit statement of the one thing in one of a few
 * plain forms. What is not that (a negation, a condition, two browsers, a browser that is not known) gets no key and is kept as words, and is never taken for a
 * choice. A key is only as good as its value: what a typed memory is read as is checked again where it is read (`preferredBrowser`).
 */
import { asRead } from '@shared/guardian/text';
import type { MemoryView } from '@shared/memory/types';

export const BROWSER_KEY = 'default_browser';

/** The browsers that are known, each with the names that it is called and the name that is kept. */
const BROWSERS: ReadonlyArray<{ name: string; called: string }> = [
  { name: 'Edge', called: 'microsoft edge|ms edge|edge' },
  { name: 'Chrome', called: 'google chrome|chrome' },
  { name: 'Firefox', called: 'mozilla firefox|firefox' },
  { name: 'Brave', called: 'brave' },
  // Opera and Opera GX are two apps, each with its own shortcut and profile: neither is the other.
  { name: 'Opera GX', called: 'opera gx' },
  { name: 'Opera', called: 'opera' },
  { name: 'Vivaldi', called: 'vivaldi' },
];

const ANY_BROWSER = BROWSERS.map((browser) => browser.called).join('|');
const MY_BROWSER = String.raw`my (?:default |main |favou?rite |preferred )?(?:web )?browser`;
const AS_MY_BROWSER = String.raw`(?: (?:as|for) my (?:default |main )?(?:web )?browser)?`;

/** The statements that are explicit and positive, whole: nothing may come before or after them. */
const STATEMENTS = [
  new RegExp(String.raw`^${MY_BROWSER} is (?:the )?(${ANY_BROWSER})$`),
  new RegExp(String.raw`^(${ANY_BROWSER}) is ${MY_BROWSER}$`),
  new RegExp(String.raw`^(?:i )?prefer (${ANY_BROWSER})${AS_MY_BROWSER}$`),
  new RegExp(
    String.raw`^(?:please )?use (${ANY_BROWSER}) as my (?:default |main )?(?:web )?browser$`,
  ),
  new RegExp(
    String.raw`^i (?:always |usually )?use (${ANY_BROWSER}) as my (?:default |main )?(?:web )?browser$`,
  ),
];

/** The name that is kept for a browser that is called so, or null when it is not one that is known. */
export function canonicalBrowser(called: string): string | null {
  const plain = asRead(called).replace(/\s+/g, ' ').trim().toLowerCase();
  for (const browser of BROWSERS) {
    if (browser.called.split('|').includes(plain)) return browser.name;
  }
  return null;
}

/** The name that is kept for the browser that a program is called, as Windows lists it: the shortcut of some browsers says "Browser" after the name ("Opera Browser", "Opera GX Browser"). */
export function browserCalled(program: string): string | null {
  return canonicalBrowser(program) ?? canonicalBrowser(program.replace(/\s+browser$/i, ''));
}

/** What asks to open the browser of the user, whichever it is: no name of one, with the few words that are put with it. */
const BROWSER_REQUEST =
  /^(?:(?:my|the) )?(?:(?:default web|default|main|favou?rite|preferred|usual|web|internet) )?browser[.!?]?$/;

/** Whether a name that is asked to be opened is the browser of the user, and not the name of an app (`edge browser` is one). */
export function isBrowserRequest(query: string): boolean {
  return BROWSER_REQUEST.test(asRead(query).replace(/\s+/g, ' ').trim().toLowerCase());
}

export interface TypedMemory {
  key: typeof BROWSER_KEY;
  value: string;
}

/**
 * What a thing that was said is as a typed memory, or null: it is kept as words and no code reads it. The end of a sentence (a full stop, an exclamation mark, dots, a
 * blank; the character of an ellipsis is read as its three dots) is no part of what is stated: what is said to remember has it cut off before it gets here
 * (`parseRemember`), and the words of an edit come as they were written, so that "my browser is Chrome." is the statement that "my browser is Chrome" is. A question
 * mark is not cut: "my browser is Chrome?" states nothing.
 */
export function typedMemoryOf(said: string): TypedMemory | null {
  const plain = asRead(said)
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[\s.!]+$/, '');
  for (const statement of STATEMENTS) {
    const named = statement.exec(plain)?.[1];
    const browser = named === undefined ? null : canonicalBrowser(named);
    if (browser !== null) return { key: BROWSER_KEY, value: browser };
  }
  return null;
}

/** What the memory says of the browser of the user. */
export type BrowserPreference =
  | { state: 'known'; browser: string }
  /** Nothing was said of it, or the memory was never written. */
  | { state: 'unknown' }
  /** The memory is off: the assistant neither reads nor writes it, so nothing is known of the browser from it. */
  | { state: 'off' }
  /** Two different browsers were said: none is taken, and the user is asked. They are named, by the names that are kept, in order. */
  | { state: 'conflict'; browsers: readonly string[] }
  /** The memory cannot be read (locked, damaged, not reachable). */
  | { state: 'unavailable' };

/** Reads the browser of the user from the memory as it stands: a read, which writes nothing and counts no use. */
export function preferredBrowser(view: MemoryView): BrowserPreference {
  if (!view.enabled) return { state: 'off' };
  if (view.state === 'absent') return { state: 'unknown' };
  if (view.state !== 'ready') return { state: 'unavailable' };
  const browsers = new Set<string>();
  for (const item of view.items) {
    if (item.key !== BROWSER_KEY || item.value === undefined) continue;
    const browser = canonicalBrowser(item.value);
    if (browser !== null) browsers.add(browser);
  }
  const [only, ...others] = [...browsers].sort();
  if (only === undefined) return { state: 'unknown' };
  return others.length === 0
    ? { state: 'known', browser: only }
    : { state: 'conflict', browsers: [only, ...others] };
}
