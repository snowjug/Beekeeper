import { statusCard } from '../lib/status';
import { defineCommand, type RunContext } from '../types';
import { USER, type ApplyOutcome } from '../../hive/tools/files/changes/engine';
import {
  appliedCard,
  heldCard,
  leftWords,
  planRefusalCard,
  previewCards,
  questionWords,
} from '../../hive/tools/files/changes/present';
import { readRenameWords, type RenameProblem, type RenameWords } from './renameWords';

// ---------------------------------------------------------------------------------------------------------------------
// "rename the photos in my pictures folder: replace "IMG" with "Holiday""
// ---------------------------------------------------------------------------------------------------------------------

/** What is said when the request cannot be read: what was not understood, and a way of saying it that is. The examples are not read from the request: nothing of what was typed is in them. */
const HELP: Readonly<Record<RenameProblem, { title: string; detail: string }>> = {
  quotes: {
    title: 'A quote is not closed',
    detail:
      'Put the words that go into a name in double quotes, and close them, like "2026-". Nothing was changed.',
  },
  folder: {
    title: 'Which folder should I rename files in?',
    detail:
      'I rename the files of one of your folders (Documents, Downloads, Pictures or Desktop). For example: rename the files in my downloads folder: replace "IMG" with "Holiday". Nothing was changed.',
  },
  selection: {
    title: 'Which files should I rename?',
    detail:
      'Say a kind of file (photos, documents, videos, music), an extension (pdf, jpg) or just files, and the folder. For example: rename my photos in my pictures folder to lowercase. Nothing was changed.',
  },
  steps: {
    title: 'What should I change in the names?',
    detail:
      'For example: replace "IMG" with "Holiday"; add "2026-" at the start; add "_final" at the end; lowercase; title case; replace spaces with underscores; add the date; number them. Put the words that go into a name in double quotes, and say what to do after the folder: rename my files in my downloads folder: add "2026-" at the start. The ending of a name (.pdf) never changes. Nothing was changed.',
  },
};

export const renameFilesCommand = defineCommand<RenameWords>({
  id: 'rename-files',
  number: 54,
  group: 'productivity',
  title: 'Rename files in a folder',
  icon: 'app',
  readsQuotedText: true,
  examples: [
    'Rename the photos in my pictures folder: replace "IMG" with "Holiday"',
    'Rename my files in downloads to lowercase',
    'Add "2026-" to the start of the names of my files in documents',
  ],

  match(input) {
    // What is typed is read from the original words: the quoted text goes into a name as it was written.
    const words = readRenameWords(input.raw);
    return words === null ? null : { slots: words, score: words.ok ? 0.96 : 0.9 };
  },

  async run(words, ctx) {
    const changes = ctx.services.tools?.changes;
    if (changes === undefined) return { cards: [heldCard(ctx, 'off')] };
    const held = changes.unavailable();
    if (held !== null) return { cards: [heldCard(ctx, held)] };
    if (!words.ok) return { cards: [helpCard(ctx, words.problem)] };

    const planned = await changes.planRename(
      { folder: words.folder, selection: words.selection, steps: words.steps },
      USER,
      ctx.signal,
    );
    if (!planned.ok) return { cards: [planRefusalCard(ctx, planned, changes.folders())] };
    const { plan } = planned;
    if (plan.moves.length === 0) {
      const left = leftWords(plan.skippedCount, 'rename');
      // Part of a folder that has nothing to rename says nothing of the rest of it.
      if (plan.capped) {
        return {
          cards: [
            statusCard(ctx, {
              tone: 'neutral',
              icon: 'info',
              title: 'I only looked at part of that folder',
              detail: `Your ${words.folder} folder has more files than I look at in one go, and I found none to rename among those that I looked at. Say a kind or an extension of file (photos, pdf) to look at fewer.${left === '' ? '' : ` Left as they are: ${left}.`}`,
            }),
          ],
          speech: 'I only looked at part of that folder.',
        };
      }
      return {
        cards: [
          statusCard(ctx, {
            tone: 'neutral',
            icon: 'check',
            title: 'There is nothing to rename',
            detail:
              left === ''
                ? `I found no file in ${words.folder} that I may rename.`
                : `Left as they are: ${left}.`,
          }),
        ],
        speech: 'There is nothing to rename.',
      };
    }

    let result: ApplyOutcome | undefined;
    const question = questionWords(plan);
    const asked = ctx.services.confirm.request({
      action: 'file-changes',
      title: question.title,
      detail: question.detail,
      confirmLabel: 'Rename the files',
      danger: false,
      run: async (signal) => {
        result = await changes.apply(plan.id, USER, signal);
      },
      outcome: () =>
        result === undefined ? undefined : appliedCard(ctx, result, plan.moves.length, 'rename'),
    });
    return {
      cards: [...previewCards(ctx, plan), asked],
      speech: `${question.title} Please confirm on the screen.`,
      pin: true,
    };
  },
});

/** What was not understood of the request, and what to say instead. */
function helpCard(ctx: RunContext, problem: RenameProblem) {
  const { title, detail } = HELP[problem];
  return statusCard(ctx, { tone: 'neutral', icon: 'info', title, detail });
}
