/**
 * The tool of the Queen that looks for files and folders by what a request says. It is a tool and a hidden command module over the files service: the
 * executor runs it like any other, through the gate, and the service looks at the switch of Settings > Tools again.
 */
import { win32 } from 'node:path';
import { z } from 'zod';
import type { CommandResult } from '@shared/cards';
import { singleLine } from '@shared/guardian/text';
import { FILE_KIND_NAMES } from '@shared/hive/tools/fileKinds';
import {
  describeFileQuery,
  isEmptyFileQuery,
  parseFileQuery,
  refineFileQuery,
  type FileQuery,
} from '@shared/hive/tools/fileQuery';
import type { AnyCommandModule } from '../../../commands/types';
import { hiddenModule } from '../hidden';
import { line } from '../text';
import { defineTool, type HiveTool } from '../types';
import { refusalCard, searchCards } from './present';
import type { FileToolsService } from './service';

/** The most that a task is given at once. */
export const MAX_FOUND = 10;
const DEFAULT_FOUND = 5;
/** What a model is shown of a list of matches, in characters: names and paths, which a model needs whole to go on with them. */
const OBSERVATION_CHARS = 3500;
const FOLDERS = ['documents', 'desktop', 'downloads', 'pictures'] as const;
const day = z.iso.date();

const searchArgs = z
  .object({
    query: line(100).optional(),
    kind: z.enum(FILE_KIND_NAMES).optional(),
    folder: z.enum(FOLDERS).optional(),
    changedAfter: day.optional(),
    changedBefore: day.optional(),
    largerThanMB: z.number().min(0).max(1_000_000).optional(),
    smallerThanMB: z.number().min(0).max(1_000_000).optional(),
    only: z.enum(['files', 'folders']).optional(),
    limit: z.number().int().min(1).max(MAX_FOUND).optional(),
  })
  .strict();

export interface FileWorkTools {
  tools: HiveTool[];
  /** The command modules that the tools run. Give them to the Queen next to the tools. */
  modules: AnyCommandModule[];
}

export function createFileSearchTools(files: FileToolsService): FileWorkTools {
  const searchFiles = defineTool({
    name: 'search_files',
    description:
      'Look for files and folders on this PC by plain words: part of the name, a kind ("pdf", "photos", "spreadsheet"), when it changed, how big it is, and which of the user\'s folders (documents, desktop, downloads, pictures). Put the words in "query" ("budget", "pdfs about taxes from last month") and use the other fields to be exact. Returns the full paths, the best match first. It looks at names only, in those folders; the user is asked before it reads anything.',
    args: searchArgs,
    plan: (args, ctx) => {
      const roots = files.roots();
      const [first] = roots;
      if (first === undefined) {
        return { ok: false, message: 'There is no folder set up to look for files in.' };
      }
      const query = refineFileQuery(parseFileQuery(args.query ?? '', ctx.now), {
        ...(args.kind === undefined ? {} : { kind: args.kind }),
        ...(args.folder === undefined ? {} : { folder: args.folder }),
        ...(args.changedAfter === undefined ? {} : { changedAfter: args.changedAfter }),
        ...(args.changedBefore === undefined ? {} : { changedBefore: args.changedBefore }),
        ...(args.largerThanMB === undefined ? {} : { largerThanMB: args.largerThanMB }),
        ...(args.smallerThanMB === undefined ? {} : { smallerThanMB: args.smallerThanMB }),
        ...(args.only === undefined ? {} : { only: args.only }),
      });
      if (isEmptyFileQuery(query)) {
        return {
          ok: false,
          message: 'Say what to look for: a word of the name, a kind of file, a time or a size.',
        };
      }
      const where =
        roots.find((root) => win32.basename(root).toLowerCase() === query.root) ?? first;
      return {
        ok: true,
        command: 'tools-search-files',
        slots: { query, limit: args.limit ?? DEFAULT_FOUND },
        // The question says what was understood, in words that the code wrote from the request, and not the words that a model sent.
        gate: {
          kind: 'file.list',
          summary: singleLine(`Look for ${describeFileQuery(query)}`, 280),
          // The log says what kind of step it was: the words that were looked for are the user's and stay out of it.
          audit: 'Look for files and folders',
          detail: `Looks in: ${roots.join(', ')}`,
          target: { path: where },
        },
        observationChars: OBSERVATION_CHARS,
      };
    },
  });

  const modules: AnyCommandModule[] = [
    hiddenModule(
      'tools-search-files',
      120,
      'Find files and folders',
      async (slots, ctx): Promise<CommandResult> => {
        const { query, limit } = slots as { query: FileQuery; limit: number };
        const attempt = await files.search(query, limit, ctx.signal);
        if (!attempt.ok) return { cards: [refusalCard(ctx, attempt.reason)], failed: true };
        return { cards: searchCards(ctx, attempt.value) };
      },
    ),
  ];

  return { tools: [searchFiles] as HiveTool[], modules };
}
