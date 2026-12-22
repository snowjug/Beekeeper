/**
 * What a workspace is (TO-11): a name, and a few things that are opened together, an app, a file or a web page, each app with the place of the screen that its window goes to. It is checked once here,
 * where it is stored, where it is typed (Settings) and where it comes from the file, and the service that starts it checks each item again right before it opens it: a workspace can only name a program
 * (never a path or a command line), a file by a full path of a drive (the files service decides whether it may be opened), and a page by an https address.
 */
import { z } from 'zod';
import { hasUnseen, isControlCodePoint } from '@shared/guardian/text';
import { parseSafeExternalUrl } from '@shared/url';
import { SNAPS, type Snap } from '../windows/types';
import { PLACE_WORDS } from '../windows/words';

export const MAX_WORKSPACES = 20;
export const MAX_ITEMS = 8;
export const MAX_NAME = 40;
export const MAX_APP = 60;
export const MAX_PATH = 400;
export const MAX_URL = 2000;

/** What the group of Settings > Tools that holds the workspaces is called: the page and the words that send the user to it use this one name. */
export const WORKSPACES_GROUP_TITLE = 'Workspaces';

/** What the switch of that group is called: the row of the page and the words that tell the user to turn it on use this one name. */
export const WORKSPACES_SWITCH_LABEL = 'Start workspaces';

const isPlain = (text: string): boolean =>
  [...text].every((character) => !isControlCodePoint(character.codePointAt(0) ?? 0));

/** One line that a reader sees whole: no control character, and nothing that is not seen (a zero-width space, a mark that turns the text round). */
const seen = (text: string): boolean => isPlain(text) && !hasUnseen(text);

/** What a name of a program may not have: it would be a path, a switch or a command line, and a workspace opens programs by their names only. */
const NOT_IN_A_PROGRAM_NAME = /[\\/:*?"<>|]/;

const workspaceName = z
  .string()
  .trim()
  .min(1)
  .max(MAX_NAME)
  .refine(seen, { message: 'a name is one line of plain text' });

const appName = z
  .string()
  .trim()
  .min(1)
  .max(MAX_APP)
  .refine(seen, { message: 'a program is named in one line of plain text' })
  .refine((text) => !NOT_IN_A_PROGRAM_NAME.test(text), {
    message: 'a program is named, not found by a path',
  });

const filePath = z
  .string()
  .trim()
  .min(1)
  .max(MAX_PATH)
  .regex(/^[A-Za-z]:[\\/]/, { message: 'a file is named by its full path on a drive' })
  .refine(seen, { message: 'a path is one line of plain text' });

const webAddress = z
  .string()
  .trim()
  .min(1)
  .max(MAX_URL)
  // After "https://" comes the name of a site: a slash there ("https:///path") would make the first word of the path the site.
  .regex(/^https:\/\/[^/\\]/i, { message: 'a web address is https and names a site' })
  .refine(
    (text) => {
      const url = parseSafeExternalUrl(text);
      return url !== null && url.protocol === 'https:';
    },
    { message: 'a web address is https, and has no name and password in it' },
  );

const place = z.enum(SNAPS);

export const WorkspaceItemSchema = z.discriminatedUnion('kind', [
  /** A program, by the name that the person knows it by, and where its window goes. */
  z.object({ kind: z.literal('app'), app: appName, slot: place.optional() }).strict(),
  z.object({ kind: z.literal('file'), path: filePath }).strict(),
  z.object({ kind: z.literal('url'), url: webAddress }).strict(),
]);

export type WorkspaceItem = z.infer<typeof WorkspaceItemSchema>;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const WorkspaceSchema = z
  .object({
    /** Names the workspace for as long as it is kept: a name can be changed, and the words that start it are not an id. */
    id: z.string().regex(ID),
    name: workspaceName,
    items: z.array(WorkspaceItemSchema).min(1).max(MAX_ITEMS),
  })
  .strict();

export type Workspace = z.infer<typeof WorkspaceSchema>;

/**
 * What tells one name from another: the same words in lower case with one space between them, and a letter that is written in two ways (an "é", or an "e" and an accent) as one.
 * "My writing" and "my  Writing" are one name; "my writing" and "mywriting" are two.
 */
export function workspaceKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export const WorkspacesFileSchema = z
  .object({
    version: z.literal(1),
    workspaces: z.array(WorkspaceSchema).max(MAX_WORKSPACES),
  })
  .strict()
  .superRefine((file, context) => {
    const ids = new Set<string>();
    const keys = new Set<string>();
    for (const workspace of file.workspaces) {
      const key = workspaceKey(workspace.name);
      if (ids.has(workspace.id.toLowerCase())) {
        context.addIssue({ code: 'custom', message: 'two workspaces have the same id' });
      }
      if (keys.has(key)) {
        context.addIssue({ code: 'custom', message: 'two workspaces have the same name' });
      }
      ids.add(workspace.id.toLowerCase());
      keys.add(key);
    }
  });

export type WorkspacesFile = z.infer<typeof WorkspacesFileSchema>;

/** The name of a program as it is said to the person: the name of its file without ".exe". */
export const shownApp = (app: string): string => app.replace(/\.exe$/i, '');

const clip = (text: string, most: number): string =>
  text.length <= most ? text : `${text.slice(0, most - 1)}…`;

const baseName = (path: string): string =>
  path
    .split(/[\\/]/)
    .filter((part) => part !== '')
    .at(-1) ?? path;

/** Where a window goes, in the words of a sentence: "on the left half", "in the center". */
export function placeWords(slot: Snap): string {
  return slot === 'center' ? 'in the center' : `on ${PLACE_WORDS[slot]}`;
}

/**
 * What an item is called to the person who is asked to start the workspace, or told what it holds: a program by its name and its place, a file by its own name (and not the folders that it is
 * in), a page by its site (and not what comes after it, which may hold a name or a code). Never longer than a line. `quote` is put around the name that the item holds (and not around the words that
 * are ours), for a place that shows a name as text and not as markup.
 */
export function describeItem(
  item: WorkspaceItem,
  quote: (name: string) => string = (name) => name,
): string {
  switch (item.kind) {
    case 'app': {
      const app = quote(clip(shownApp(item.app), MAX_APP));
      return item.slot === undefined ? app : `${app}, ${placeWords(item.slot)}`;
    }
    case 'file':
      return `the file ${quote(clip(baseName(item.path), 60))}`;
    case 'url': {
      const url = parseSafeExternalUrl(item.url);
      return `the page ${quote(clip(url === null ? 'a web address' : url.host, 60))}`;
    }
  }
}
