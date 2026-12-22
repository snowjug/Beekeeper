/**
 * The words that ask for a workspace (TO-11): "start my writing workspace", "what is in my writing workspace", "list my workspaces", "save my windows as writing", "delete the writing workspace".
 * Read by rules, with no model. Pure: the text is the words of the user, already in lower case, and what comes out is what is asked of which workspace.
 */
import { MAX_NAME } from './names';

export type ParsedWorkspace =
  | { action: 'list' }
  | { action: 'start'; name: string }
  | { action: 'show'; name: string }
  | { action: 'capture'; name: string; replace: boolean }
  | { action: 'delete'; name: string };

/** Words that are no name by themselves ("start my workspace" names none), and the two that tell a name from what comes after it. */
const NOT_NAMES = new Set([
  'this',
  'that',
  'these',
  'those',
  'it',
  'them',
  'my',
  'the',
  'a',
  'an',
  'all',
  'any',
  'one',
  'new',
  'current',
  'everything',
  'workspace',
  'workspaces',
  'window',
  'windows',
  'app',
  'apps',
  'program',
  'programs',
]);
const LINKS = new Set(['called', 'named']);

/** The name that these words make, or null when they are no name: nothing but the words that are no name, too long, or one that holds "called" (that is what comes before a name, "the file called x"). */
function nameOf(words: string | undefined): string | null {
  const name = (words ?? '').trim().replace(/\s+/g, ' ');
  if (name === '' || name.length > MAX_NAME) return null;
  const parts = name.split(' ');
  if (parts.some((part) => LINKS.has(part))) return null;
  if (parts.every((part) => NOT_NAMES.has(part))) return null;
  return name;
}

const POSSESSIVE = String.raw`(?:(?:my|the)\s+)?`;
const CALLED = String.raw`(?:(?:called|named)\s+)?`;
// Letters and numbers of any language with the marks that go on them (the vowel signs of Hindi, an accent that stands apart), and the few marks that a name has; at most 61 characters, so that a long text is given up on at once.
const NAME = String.raw`([\p{L}\p{N}][\p{L}\p{N}\p{M} .+#'&-]{0,60}?)`;

/** The windows that a workspace is made of: "my windows", "these windows", "my open windows", "my layout", "my apps". */
const WINDOWS = String.raw`(?:(?:my|the|these|all\s+my|all\s+the)\s+)?(?:(?:open|current)\s+)?(?:windows|layout|apps|programs)`;

/** Both ways that a name follows a verb: "open workspace writing" and "open my writing workspace". `after` is what follows the name. */
function named(before: string, after = ''): RegExp[] {
  return [
    new RegExp(String.raw`^${before}\s+${POSSESSIVE}workspace\s+${CALLED}${NAME}${after}$`, 'u'),
    new RegExp(String.raw`^${before}\s+${POSSESSIVE}${NAME}\s+workspace${after}$`, 'u'),
  ];
}

function nameFrom(patterns: readonly RegExp[], words: string): string | null {
  for (const pattern of patterns) {
    const name = nameOf(pattern.exec(words)?.[1]);
    if (name !== null) return name;
  }
  return null;
}

const START = named(String.raw`(?:start|open|launch|load|set\s+up|switch\s+to)`);
const SHOW = [
  ...named(String.raw`what(?:'s|\s+is)\s+in`),
  ...named(String.raw`show(?:\s+me)?`),
  new RegExp(
    String.raw`^what\s+(?:does|do)\s+${POSSESSIVE}${NAME}\s+workspace\s+(?:open|start|launch|have|contain|include)$`,
    'u',
  ),
];
const DELETE = named(String.raw`(?:delete|remove|forget|get\s+rid\s+of)`);
const REPLACE = named(String.raw`(?:replace|overwrite)`, String.raw`\s+with\s+${WINDOWS}`);

const LIST = [
  /^(?:(?:list|show(?:\s+me)?|what\s+are)\s+(?:all\s+)?(?:(?:of\s+)?(?:my|the)\s+)?|my\s+)workspaces$/,
  /^(?:what|which)\s+workspaces\s+(?:do\s+i\s+have|are\s+there|have\s+i\s+saved)$/,
];

/** What follows "as" in "save my windows as …": "writing", "the writing workspace", "a workspace called writing". The words are the name as they are when none of them is the word "workspace". */
function nameAfterAs(rest: string): string | null {
  return nameFrom(
    [
      new RegExp(String.raw`^(?:(?:a|the|my)\s+)?workspace\s+${CALLED}${NAME}$`, 'u'),
      new RegExp(String.raw`^(?:(?:a|the|my)\s+)?${NAME}\s+workspace$`, 'u'),
      new RegExp(String.raw`^${NAME}$`, 'u'),
    ],
    rest,
  );
}

const SAVE_AS = new RegExp(String.raw`^save\s+${WINDOWS}\s+as\s+(.+)$`);
const MAKE = String.raw`(?:make|create|build)\s+(?:a\s+|the\s+)?(?:new\s+)?workspace`;
const FROM = String.raw`(?:from|of|out\s+of)`;
const MAKE_FROM_WINDOWS = new RegExp(
  String.raw`^${MAKE}\s+${FROM}\s+${WINDOWS}\s+(?:called|named)\s+${NAME}$`,
  'u',
);
const MAKE_CALLED = new RegExp(
  String.raw`^${MAKE}\s+(?:called|named)\s+${NAME}\s+${FROM}\s+${WINDOWS}$`,
  'u',
);

/** The request that these words make, or null when they are no request about a workspace. */
export function parseWorkspace(text: string): ParsedWorkspace | null {
  const words = text.trim().replace(/\s+/g, ' ');
  if (LIST.some((pattern) => pattern.test(words))) return { action: 'list' };

  const replace = nameFrom(REPLACE, words);
  if (replace !== null) return { action: 'capture', name: replace, replace: true };

  const saveAs = SAVE_AS.exec(words);
  if (saveAs !== null) {
    const name = nameAfterAs(saveAs[1] ?? '');
    return name === null ? null : { action: 'capture', name, replace: false };
  }
  const made = nameFrom([MAKE_FROM_WINDOWS, MAKE_CALLED], words);
  if (made !== null) return { action: 'capture', name: made, replace: false };

  const start = nameFrom(START, words);
  if (start !== null) return { action: 'start', name: start };

  const show = nameFrom(SHOW, words);
  if (show !== null) return { action: 'show', name: show };

  const removal = nameFrom(DELETE, words);
  if (removal !== null) return { action: 'delete', name: removal };
  return null;
}
