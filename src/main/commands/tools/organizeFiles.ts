import { statusCard } from '../lib/status';
import { defineCommand, type ParseContext, type RunContext } from '../types';
import { USER, type ApplyOutcome, type UndoOutcome } from '../../hive/tools/files/changes/engine';
import type { Strategy } from '../../hive/tools/files/changes/organize';
import {
  appliedCard,
  heldCard,
  planRefusalCard,
  previewCards,
  questionWords,
  undoneCard,
  WAY_BUTTONS,
} from '../../hive/tools/files/changes/present';
import type { PlanKind } from '../../hive/tools/files/changes/types';
import { recycleBinCard } from '../../hive/tools/files/duplicates/present';
import type { FileChangesService } from '../../hive/tools/services';

// ---------------------------------------------------------------------------------------------------------------------
// "organize my downloads", "sort my downloads by month"
// ---------------------------------------------------------------------------------------------------------------------

const VERB = String.raw`(?:please\s+)?(?:organi[sz]e|sort(?:\s+out)?|tidy(?:\s+up)?|clean\s+up|clear\s+up|arrange)`;
/** The folders of the user that the words stand for, and what they are called on this PC. */
export const FOLDER_WORDS: Readonly<Record<string, string>> = {
  downloads: 'downloads',
  download: 'downloads',
  documents: 'documents',
  docs: 'documents',
  pictures: 'pictures',
  photos: 'pictures',
  desktop: 'desktop',
};
export const FOLDER = String.raw`(downloads?|documents|docs|pictures|photos|desktop)`;

/** How the files are to be sorted, when the words say: "by month", "using my rules". */
const BY = String.raw`(?:\s+(?:by|according\s+to|with|using)\s+(.+))?`;
const NAMED = new RegExp(String.raw`^${VERB}\s+(?:my\s+|the\s+)?${FOLDER}(?:\s+folder)?${BY}$`);
const GENERIC = new RegExp(
  String.raw`^${VERB}\s+(?:all\s+)?(?:my\s+|the\s+)?(?:files|folders|stuff|things)${BY}$`,
);

/** How the words that follow "by" say that the files are to be sorted, or null when they say nothing that is known. The rules of the user are by their kind where they say nothing. */
function strategyOf(by: string): Strategy | null {
  const kind = /\b(?:file\s+)?(?:type|kind|extension)s?\b/.test(by);
  const month = /\b(?:month|date|time|when|year)s?\b/.test(by);
  if (/\brules?\b/.test(by)) return month ? null : 'rules';
  if (kind && month) return 'kind-and-month';
  if (kind) return 'kind';
  if (month) return 'month';
  return null;
}

interface OrganizeSlots {
  /** The folder by the name that the user knows it by, or none when the words did not say. */
  folder: string | undefined;
  /** How the words say that the files are to be sorted, or none when they did not: the answer is by the rules of the user for Downloads, when there are any, and by kind of file otherwise. */
  strategy: Strategy | undefined;
}

export const organizeFilesCommand = defineCommand<OrganizeSlots>({
  id: 'organize-files',
  number: 52,
  group: 'productivity',
  title: 'Organize a folder',
  icon: 'app',
  examples: ['Organize my downloads', 'Sort my downloads by month', 'Tidy up my desktop'],

  match(input) {
    const named = NAMED.exec(input.text);
    if (named !== null) {
      const said = named[2];
      const strategy = said === undefined ? undefined : strategyOf(said);
      const folder = FOLDER_WORDS[named[1] ?? ''];
      return strategy === null || folder === undefined
        ? null
        : { slots: { folder, strategy }, score: 0.96 };
    }
    const generic = GENERIC.exec(input.text);
    if (generic === null) return null;
    const strategy = generic[1] === undefined ? undefined : strategyOf(generic[1]);
    return strategy === null ? null : { slots: { folder: undefined, strategy }, score: 0.9 };
  },

  async run({ folder, strategy }, ctx) {
    const changes = ctx.services.tools?.changes;
    if (changes === undefined) return { cards: [heldCard(ctx, 'off')] };
    const held = changes.unavailable();
    if (held !== null) return { cards: [heldCard(ctx, held)] };
    if (folder === undefined) {
      const said = strategy === undefined ? '' : ` ${WAY_BUTTONS[strategy].say}`;
      return {
        cards: [whichFolderCard(ctx, changes, undefined, (name) => `organize my ${name}${said}`)],
      };
    }

    // Said or not: the rules that the user wrote for Downloads are used when they asked for them, and when they said nothing and there are some.
    const way = strategy ?? (folder === 'downloads' && changes.hasRules() ? 'rules' : 'kind');
    const planned = await changes.plan({ folder, strategy: way }, USER, ctx.signal);
    if (!planned.ok) return { cards: [planRefusalCard(ctx, planned, changes.folders())] };
    const { plan } = planned;
    if (plan.moves.length === 0) {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'neutral',
            icon: 'check',
            title: 'There is nothing to sort',
            detail: `I found no file in ${folder} that I may move.`,
          }),
        ],
        speech: 'There is nothing to sort.',
      };
    }

    let result: ApplyOutcome | undefined;
    const words = questionWords(plan);
    const question = ctx.services.confirm.request({
      action: 'file-changes',
      title: words.title,
      detail: words.detail,
      confirmLabel: 'Move the files',
      danger: false,
      run: async (signal) => {
        result = await changes.apply(plan.id, USER, signal);
      },
      outcome: () =>
        result === undefined ? undefined : appliedCard(ctx, result, plan.moves.length),
    });
    return {
      cards: [...previewCards(ctx, plan), question],
      speech: `${words.title} Please confirm on the screen.`,
      pin: true,
    };
  },
});

/** The card that asks which folder, with a button for each: `ask` is what the button says for a folder. */
export function whichFolderCard(
  ctx: RunContext,
  changes: Pick<FileChangesService, 'folders'>,
  title = 'Which folder should I sort?',
  ask: (name: string) => string = (name) => `organize my ${name}`,
  detail = `I can sort ${changes.folders().join(', ')}.`,
) {
  return {
    ...statusCard(ctx, {
      tone: 'neutral',
      icon: 'app',
      title,
      detail,
    }),
    actions: changes.folders().map((name) => ({
      type: 'command' as const,
      label: name,
      text: ask(name.toLowerCase()),
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// "undo the sorting", "undo the renaming", "put my files back", and "undo" right after one of them
// ---------------------------------------------------------------------------------------------------------------------

const UNDO_VERB = String.raw`(?:please\s+)?(?:undo|revert|reverse|roll\s+back)`;
const SORTING = String.raw`(?:sorting|sort|organi[sz]ing|organi[sz]ation|organi[sz]e|clean\s*up|tidying)`;
const RENAMING = String.raw`(?:renam(?:e|es|ed|ing)|name\s+changes?)`;
const CHANGE = String.raw`(?:file\s+|files\s+|folder\s+)?(?:${SORTING}|${RENAMING}|changes?|moves?)`;
const EXPLICIT_UNDO = new RegExp(
  String.raw`^${UNDO_VERB}\s+(?:the\s+|my\s+|that\s+|last\s+|latest\s+|previous\s+)*${CHANGE}(?:\s+of\s+(?:my\s+|the\s+)?${FOLDER}(?:\s+folder)?)?(?:\s+(?:of|in)\s+(?:my\s+|the\s+)?${FOLDER}(?:\s+folder)?)?$`,
);
const ORGANIZED = new RegExp(
  String.raw`^${UNDO_VERB}\s+(?:organi[sz]ing|sorting|tidying(?:\s+up)?|cleaning\s+up)\s+(?:my\s+|the\s+)?${FOLDER}(?:\s+folder)?$`,
);
const RENAMED = new RegExp(
  String.raw`^${UNDO_VERB}\s+renaming\s+(?:(?:my\s+|the\s+)?files\s+(?:in|of)\s+)?(?:my\s+|the\s+)?${FOLDER}(?:\s+folder)?$`,
);
const PUT_BACK = new RegExp(
  String.raw`^(?:please\s+)?put\s+(?:back\s+)?(?:all\s+)?(?:my\s+|the\s+)?(?:files|downloads|documents|docs|pictures|photos)\s+back(?:\s+where\s+(?:they\s+were|i\s+had\s+them))?$`,
);
const NAMES_BACK = new RegExp(
  String.raw`^(?:please\s+)?(?:(?:put|restore|bring)\s+(?:back\s+)?(?:all\s+)?(?:the\s+|my\s+)?(?:old|original|previous)\s+(?:file\s*)?names?(?:\s+back)?|put\s+(?:the\s+|my\s+)?(?:file\s*)?names\s+back)$`,
);
const BARE_UNDO = /^(?:please\s+)?undo(?:\s+(?:that|it|this))?$/;

/** How long after a sorting or a renaming a bare "undo" is taken to be about it. */
const FOLLOW_UP_MS = 30 * 60 * 1000;

/** What the answer right before this one was about, when it was about sorting, renaming or putting back, and recent: only then does a bare "undo" mean a change of files. */
function followed(ctx: ParseContext): { kind: PlanKind | undefined; copies?: true } | null {
  const last = ctx.turns.at(-1);
  if (last === undefined || ctx.now.getTime() - last.at > FOLLOW_UP_MS) return null;
  switch (last.commandId) {
    case 'organize-files':
      return { kind: 'organize' };
    case 'rename-files':
      return { kind: 'rename' };
    case 'undo-file-changes':
      return { kind: undefined };
    case 'find-duplicates':
      return { kind: undefined, copies: true };
    default:
      return null;
  }
}

/** Which change the words of an undo are about, when they say. */
function kindOfWords(text: string): PlanKind | undefined {
  if (/\brenam|\bname\s+changes?\b|\b(?:file\s*)?names\b/.test(text)) return 'rename';
  if (/\b(?:sort|organi|tidy|clean)/.test(text)) return 'organize';
  return undefined;
}

interface UndoSlots {
  /** The change that the words are about: nothing is put back when the last change is not of this kind. */
  kind?: PlanKind;
  /** The words came right after a search for copies: they are about what that did, and about no older change. */
  copies?: true;
}

const CHANGED_WORDS: Readonly<Record<PlanKind, string>> = {
  organize: 'a sorting',
  rename: 'a renaming',
};

export const undoFileChangesCommand = defineCommand<UndoSlots>({
  id: 'undo-file-changes',
  number: 53,
  group: 'productivity',
  title: 'Undo sorting or renaming files',
  icon: 'app',
  examples: ['Undo the file sorting', 'Put my files back', 'Undo the renaming'],

  match(input, ctx) {
    const named =
      EXPLICIT_UNDO.test(input.text) ||
      ORGANIZED.test(input.text) ||
      RENAMED.test(input.text) ||
      NAMES_BACK.test(input.text);
    const kind = named ? kindOfWords(input.text) : undefined;
    if (named || PUT_BACK.test(input.text)) {
      return { slots: kind === undefined ? {} : { kind }, score: 0.97 };
    }
    if (BARE_UNDO.test(input.text)) {
      const after = followed(ctx);
      if (after !== null) {
        return {
          slots: {
            ...(after.kind === undefined ? {} : { kind: after.kind }),
            ...(after.copies === undefined ? {} : { copies: after.copies }),
          },
          score: 0.97,
        };
      }
    }
    return null;
  },

  run(slots, ctx) {
    const changes = ctx.services.tools?.changes;
    // Copies that went to the Recycle Bin are put back from there: an older sorting or renaming is not what an "undo" after that is about.
    const removedAt = ctx.services.tools?.duplicates?.lastRemoval() ?? null;
    if (
      slots.kind === undefined &&
      removedAt !== null &&
      removedAt >= (changes?.lastChange()?.at ?? 0)
    ) {
      return { cards: [recycleBinCard(ctx)], speech: 'Those files are in the Recycle Bin.' };
    }
    if (slots.copies === true) {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'neutral',
            icon: 'info',
            title: 'There is nothing to undo',
            detail: 'No copy was removed.',
          }),
        ],
        speech: 'There is nothing to undo.',
      };
    }
    if (changes === undefined) return { cards: [heldCard(ctx, 'off')] };
    const held = changes.unavailable();
    if (held !== null) return { cards: [heldCard(ctx, held)] };
    const last = changes.lastChange();
    if (last === null) {
      return {
        cards: [
          statusCard(ctx, { tone: 'neutral', icon: 'info', title: 'There is nothing to undo' }),
        ],
        speech: 'There is nothing to undo.',
      };
    }
    // Words about a sorting do not put back a renaming, nor the other way round: the last change is not what was asked about, and it is said what it is.
    if (slots.kind !== undefined && slots.kind !== last.kind) {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'neutral',
            icon: 'info',
            title: `The last change was ${CHANGED_WORDS[last.kind]}`,
            detail: `You asked about ${CHANGED_WORDS[slots.kind]}. Nothing was put back: say "undo" to put back the last change.`,
          }),
        ],
        speech: `The last change was ${CHANGED_WORDS[last.kind]}, and nothing was put back.`,
      };
    }
    const folder = last.root.split(/[\\/]/).at(-1) ?? last.root;
    let result: UndoOutcome | undefined;
    const files = `${String(last.files)} ${last.files === 1 ? 'file' : 'files'}`;
    const renamed = last.kind === 'rename';
    // An undo that was cut off after the files were back left folders that the sorting made: what is asked about then is those.
    const foldersOnly = last.files === 0;
    const title = foldersOnly
      ? `Remove the empty folders that the sorting made in ${folder}?`
      : renamed
        ? `Put back the old names of ${files} in ${folder}?`
        : `Put back ${files} in ${folder}?`;
    // The question is about this change, and the yes is for it: when another is the last by then, nothing is put back.
    const asked = last.id;
    const question = ctx.services.confirm.request({
      action: 'file-changes',
      title,
      detail: foldersOnly
        ? 'The files are back where they were. Only folders that the sorting made, and that are empty, are removed.'
        : renamed
          ? 'They get the names that they had. A file that changed since, or whose old name is taken, keeps the name that it has.'
          : 'They go back where they were. A file that changed since, or whose old place is taken, stays where it is.',
      confirmLabel: foldersOnly
        ? 'Remove the folders'
        : renamed
          ? 'Put the names back'
          : 'Put them back',
      danger: false,
      run: async (signal) => {
        result = await changes.undo(asked, signal);
      },
      outcome: () => {
        if (result === undefined) return undefined;
        const after = changes.lastChange();
        const left = after?.id === asked && after.files === 0;
        return undoneCard(ctx, result, left ? 'left' : foldersOnly ? 'cleared' : undefined);
      },
    });
    return { cards: [question], speech: `${title} Please confirm on the screen.`, pin: true };
  },
});
