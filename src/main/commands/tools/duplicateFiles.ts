/**
 * "find duplicate files in downloads", "remove duplicate photos in my pictures", "remove all duplicate files in documents, keep the newest": it looks, shows every file that would go to the
 * Recycle Bin and the one of each set that stays, and moves them only after a click. A search and a removal are one request: nothing is removed without the click.
 */
import type { FileKindName } from '@shared/hive/tools/fileKinds';
import type { DuplicateScope, KeepPolicy } from '@shared/hive/tools/duplicates';
import { defineCommand } from '../types';
import { USER } from '../../hive/tools/files/changes/engine';
import {
  duplicateCards,
  duplicateRefusalCard,
  duplicatesHeldCard,
  removalQuestion,
  removedCard,
} from '../../hive/tools/files/duplicates/present';
import { FOLDER, FOLDER_WORDS, whichFolderCard } from './organizeFiles';

const VERB = String.raw`(?:please\s+)?(?:find|show(?:\s+me)?|list|check\s+for|look\s+for|search\s+for|remove|delete|clean(?:\s+up)?|clear(?:\s+(?:up|out))?|get\s+rid\s+of|recycle)`;
const NOUN = String.raw`(files?|copies|photos?|pictures?|images?|videos?|documents?|docs|music|songs?|stuff|things)`;
const IN_FOLDER = String.raw`(?:\s+(?:in|from|of|inside|on)\s+(?:my\s+|the\s+)?${FOLDER}(?:\s+folder)?)?`;
const KEEP = String.raw`(?:\s*,?\s*(?:and\s+|but\s+)?keep(?:ing)?\s+(?:the\s+)?(newest|latest|oldest|first|original)(?:\s+(?:one|copy|file)s?)?)?`;

const ASKED = new RegExp(
  String.raw`^${VERB}\s+(?:(all)\s+)?(?:(?:of\s+)?(?:the|my)\s+|any\s+)?duplicated?s?(?:\s+${NOUN})?${IN_FOLDER}${KEEP}\??$`,
);
const WHICH = new RegExp(
  String.raw`^(?:which|what)\s+${NOUN}\s+are\s+duplicate[ds]?${IN_FOLDER}\??$`,
);
const ARE_THERE = new RegExp(
  String.raw`^(?:are|is)\s+there\s+(?:any\s+)?duplicated?s?(?:\s+${NOUN})?${IN_FOLDER}\??$`,
);

const KINDS: readonly (readonly [RegExp, FileKindName])[] = [
  [/^(?:photo|picture|image)/, 'image'],
  [/^video/, 'video'],
  [/^(?:doc|document)/, 'document'],
  [/^(?:music|song)/, 'audio'],
];

/** What the files are called in words that ask about them, by their kind. */
const NOUN_OF: Partial<Record<FileKindName, string>> = {
  image: 'photos',
  video: 'videos',
  document: 'documents',
  audio: 'music',
};

const KEEP_WORDS: Readonly<Record<string, KeepPolicy>> = {
  newest: 'newest',
  latest: 'newest',
  oldest: 'oldest',
  first: 'oldest',
  original: 'original',
};

interface DuplicateSlots {
  /** The folder by the name that the user knows it by, or none when the words did not say. */
  folder: string | undefined;
  kinds: FileKindName[];
  keep: KeepPolicy;
  scope: DuplicateScope;
}

function slotsOf(
  noun: string | undefined,
  folder: string | undefined,
  keep: string | undefined,
  all: boolean,
): DuplicateSlots {
  const kind = KINDS.find(([pattern]) => pattern.test(noun ?? ''))?.[1];
  return {
    folder: folder === undefined ? undefined : FOLDER_WORDS[folder],
    kinds: kind === undefined ? [] : [kind],
    keep: keep === undefined ? 'original' : (KEEP_WORDS[keep] ?? 'original'),
    scope: all ? 'all' : 'copies',
  };
}

/** The words that ask the same about a folder. */
function wordsFor(slots: DuplicateSlots, folder: string): string {
  const noun = (slots.kinds[0] === undefined ? undefined : NOUN_OF[slots.kinds[0]]) ?? 'files';
  const all = slots.scope === 'all' ? 'all ' : '';
  const keep = slots.keep === 'original' ? '' : `, keep the ${slots.keep}`;
  return `find ${all}duplicate ${noun} in my ${folder}${keep}`;
}

export const duplicateFilesCommand = defineCommand<DuplicateSlots>({
  id: 'find-duplicates',
  number: 56,
  group: 'productivity',
  title: 'Find duplicate files',
  icon: 'app',
  examples: [
    'Find duplicate files in downloads',
    'Remove duplicate photos in my pictures',
    'Find duplicates in documents, keep the newest',
  ],

  match(input) {
    const asked = ASKED.exec(input.text);
    if (asked !== null) {
      const [, all, noun, folder, keep] = asked;
      return { slots: slotsOf(noun, folder, keep, all !== undefined), score: 0.97 };
    }
    const question = WHICH.exec(input.text) ?? ARE_THERE.exec(input.text);
    if (question === null) return null;
    const [, noun, folder] = question;
    return { slots: slotsOf(noun, folder, undefined, false), score: 0.97 };
  },

  async run(slots, ctx) {
    const copies = ctx.services.tools?.duplicates;
    if (copies === undefined) return { cards: [duplicatesHeldCard(ctx, 'off')] };
    const held = copies.unavailable();
    // A look changes nothing: in read-only mode it is made, and nothing can be removed.
    if (held !== null && held !== 'read-only') return { cards: [duplicatesHeldCard(ctx, held)] };
    if (slots.folder === undefined) {
      return {
        cards: [
          whichFolderCard(ctx, copies, 'Which folder should I look for copies in?', (name) =>
            wordsFor(slots, name),
          ),
        ],
      };
    }
    const found = await copies.find(
      { folder: slots.folder, kinds: slots.kinds, keep: slots.keep, scope: slots.scope },
      USER,
      ctx.signal,
    );
    if (!found.ok) return { cards: [duplicateRefusalCard(ctx, found, copies.folders())] };
    const { plan } = found;
    const cards = duplicateCards(ctx, plan, { readOnly: held === 'read-only' });
    if (plan.removals === 0 || held === 'read-only') return { cards };

    let result: Awaited<ReturnType<typeof copies.apply>> | undefined;
    const words = removalQuestion(plan);
    const question = ctx.services.confirm.request({
      action: 'remove-copies',
      title: words.title,
      detail: words.detail,
      confirmLabel: 'Move to Recycle Bin',
      danger: true,
      run: async (signal) => {
        result = await copies.apply(plan.id, USER, signal);
      },
      outcome: () => (result === undefined ? undefined : removedCard(ctx, result)),
    });
    return {
      cards: [...cards, question],
      speech: `${words.title} Please confirm on the screen.`,
      pin: true,
    };
  },
});
