/**
 * The tools that are not commands, because Beekeeper's commands have no such thing: look for a file, open it,
 * write an e-mail draft. Each is a tool and a small hidden command module (a command nobody can say, so the
 * parser never matches it) over a port; the executor runs it like any other, through the gate.
 */
import { z } from 'zod';
import type { CommandResult, TextCard } from '@shared/cards';
import { buildMailDraftUrl, isValidEmailAddress } from '@shared/webLinks';
import { statusCard } from '../../commands/lib/status';
import type { AnyCommandModule, BeforeHandoff, RunContext } from '../../commands/types';
import type { GateRequest } from '../../guardian/gate';
import type { FilePort, FoundFile, MailPort } from './ports';
import { line, paragraph, plainLine } from './text';
import { defineTool, type HiveTool } from './types';

/** What a file may be to be opened from a task: documents, pictures, sound and video, never a program. */
export const OPENABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.doc',
  '.docx',
  '.odt',
  '.rtf',
  '.txt',
  '.md',
  '.pdf',
  '.xls',
  '.xlsx',
  '.ods',
  '.csv',
  '.ppt',
  '.pptx',
  '.odp',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.bmp',
  '.webp',
  '.mp3',
  '.wav',
  '.mp4',
  '.mov',
]);

const DRIVE_PATH = /^[A-Za-z]:[\\/]/;
/**
 * An ordinary share, "\\server\share\": the two slashes are followed by a server name (not "?", which makes the long form
 * of a path, and not ".", which makes a device) and a share name. Windows can redirect Documents or Desktop to one.
 */
const SHARE_PATH = /^[\\/]{2}[^\\/?.][^\\/]*[\\/]([^\\/]+)[\\/]/;

/** What follows the drive ("C:\") or the share ("\\server\share\") of a path, or null when it begins with neither. */
function belowItsRoot(path: string): string | null {
  if (DRIVE_PATH.test(path)) return path.slice(3);
  const share = SHARE_PATH.exec(path);
  if (share === null || share[1] === '.' || share[1] === '..') return null;
  return path.slice(share[0].length);
}

/**
 * An absolute path on a drive or on a share, to a file of a kind that is safe to open, without a way to climb out of a
 * folder. Where it may be is not this check's: the port opens only what is inside the folders that are searched.
 */
export function isOpenablePath(path: string): boolean {
  if (path.length > 500) return false;
  const below = belowItsRoot(path);
  if (below === null) return false;
  const parts = below.split(/[\\/]/);
  if (parts.some((part) => part === '..' || part === '.' || part === '')) return false;
  const name = parts.at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && OPENABLE_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

function baseName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

/** What a port is given as its last argument: the last word of the run before the thing is handed over, if it has one. */
function lastWord(ctx: RunContext): [BeforeHandoff] | [] {
  return ctx.beforeHandoff === undefined ? [] : [ctx.beforeHandoff];
}

function request(
  kind: GateRequest['kind'],
  summary: string,
  extra: Pick<GateRequest, 'detail' | 'target'> = {},
): GateRequest {
  return {
    kind,
    summary,
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
    ...(extra.target === undefined ? {} : { target: extra.target }),
  };
}

function dateText(epoch: number): string {
  return new Date(epoch).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function filesCard(ctx: RunContext, query: string, found: readonly FoundFile[]): TextCard {
  const rows = found.map(
    (file, index) =>
      `${index + 1}. ${file.name} (${file.folder}; ${sizeText(file.sizeBytes)}; changed ${dateText(file.modifiedAt)})\n   ${file.path}`,
  );
  return {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    title: `Files named "${query}"`,
    markdown: rows.join('\n'),
  };
}

const MAX_FOUND = 10;

export interface FileTools {
  tools: HiveTool[];
  /** The command modules the tools run. Give them to the executor next to the commands. */
  modules: AnyCommandModule[];
}

export function createFileTools(ports: { files: FilePort; mail: MailPort }): FileTools {
  const { files, mail } = ports;

  const findFiles = defineTool({
    name: 'find_files',
    description:
      'Look for files by a word or two of their name, in the folders where the user keeps documents. Returns the full paths, newest first. The user is asked before this reads anything.',
    args: z
      .object({ query: line(100), limit: z.number().int().min(1).max(MAX_FOUND).optional() })
      .strict(),
    plan: ({ query, limit }) => {
      const roots = files.roots();
      const [first] = roots;
      if (first === undefined) {
        return { ok: false, message: 'There is no folder set up to look for files in.' };
      }
      return {
        ok: true,
        command: 'find-files',
        slots: { query, limit: limit ?? 5 },
        // Guardian asks what a file step touches: it is the folders that are searched.
        gate: request('file.list', `Look for files named "${query}"`, {
          detail: `Looks in: ${roots.join(', ')}`,
          target: { path: first },
        }),
      };
    },
  });

  const openFile = defineTool({
    name: 'open_file',
    description:
      'Open a document, picture, sound or video with the app Windows uses for it. Give the full path exactly as find_files returned it. Programs and scripts cannot be opened.',
    args: z
      .object({
        path: line(500).refine(
          isOpenablePath,
          'That is not the path of a file that can be opened.',
        ),
      })
      .strict(),
    plan: ({ path }) => ({
      ok: true,
      command: 'open-file',
      slots: { path },
      gate: request('app.open', `Open ${baseName(path)}`, { target: { path } }),
      // Windows opens it in the program the user chose for that kind of file, and the rules for apps hold for that one.
      opens: { kind: 'file', path },
    }),
  });

  const composeEmail = defineTool({
    name: 'compose_email',
    description:
      'Write an e-mail draft to one address in the mail app of the user. It does not send: the user looks at it and presses Send. It cannot attach files.',
    args: z
      .object({
        to: line(254).refine(isValidEmailAddress, 'That is not an e-mail address.'),
        subject: plainLine(150),
        body: paragraph(1000),
      })
      .strict(),
    plan: ({ to, subject, body }) => {
      if (buildMailDraftUrl({ to, subject, body }) === null) {
        return { ok: false, message: 'That draft is too long. Make the body shorter.' };
      }
      return {
        ok: true,
        command: 'compose-email',
        slots: { to, subject, body },
        gate: request('message.compose', `Write an e-mail to ${to}: "${subject}"`, {
          detail: body.length > 300 ? `${body.slice(0, 299)}\u2026` : body,
        }),
        // The draft opens in the mail program that the user chose for mailto addresses.
        opens: { kind: 'address', scheme: 'mailto' },
      };
    },
  });

  const hidden = (
    id: string,
    number: number,
    title: string,
    run: AnyCommandModule['run'],
  ): AnyCommandModule => ({
    id,
    number,
    group: 'assistant',
    title,
    icon: 'app',
    examples: [],
    match: () => null,
    run,
  });

  const modules: AnyCommandModule[] = [
    hidden('find-files', 101, 'Find files', async (slots, ctx): Promise<CommandResult> => {
      const { query, limit } = slots as { query: string; limit: number };
      const found = await files.find(query, limit, ctx.signal);
      if (found.length === 0) {
        return {
          cards: [
            statusCard(ctx, {
              tone: 'neutral',
              icon: 'search',
              title: `No files named "${query}"`,
              detail: 'Nothing in your document folders matches.',
            }),
          ],
        };
      }
      return { cards: [filesCard(ctx, query, found)] };
    }),
    hidden('open-file', 102, 'Open a file', async (slots, ctx): Promise<CommandResult> => {
      const { path } = slots as { path: string };
      const opened = await files.open(path, ctx.signal, ...lastWord(ctx));
      return {
        cards: [
          opened
            ? statusCard(ctx, { tone: 'success', icon: 'app', title: `Opened ${baseName(path)}` })
            : statusCard(ctx, {
                tone: 'error',
                icon: 'error',
                title: `I couldn't open ${baseName(path)}`,
                detail: 'It may have moved, or it is not a file I may open.',
              }),
        ],
        ...(opened ? {} : { failed: true }),
      };
    }),
    hidden('compose-email', 103, 'Write an e-mail', async (slots, ctx): Promise<CommandResult> => {
      const draft = slots as { to: string; subject: string; body: string };
      const opened = await mail.compose(draft, ctx.signal, ...lastWord(ctx));
      return {
        cards: [
          opened
            ? statusCard(ctx, {
                tone: 'success',
                icon: 'note',
                title: `Draft to ${draft.to} is open`,
                detail: 'Look it over and press Send in your mail app.',
              })
            : statusCard(ctx, {
                tone: 'error',
                icon: 'error',
                title: "I couldn't open a mail draft",
                detail: 'Check that you have a mail app set up.',
              }),
        ],
        ...(opened ? {} : { failed: true }),
      };
    }),
  ];

  return { tools: [findFiles, openFile, composeEmail] as HiveTool[], modules };
}
