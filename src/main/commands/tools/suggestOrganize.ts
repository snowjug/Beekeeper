import { defineCommand } from '../types';
import { heldCard, planRefusalCard, suggestionCards } from '../../hive/tools/files/changes/present';
import { suggestWay } from '../../hive/tools/files/changes/suggest';
import { FOLDER, FOLDER_WORDS, whichFolderCard } from './organizeFiles';

// ---------------------------------------------------------------------------------------------------------------------
// "how should I organize my downloads", "suggest a way to sort my pictures"
// ---------------------------------------------------------------------------------------------------------------------

const SORT = String.raw`(?:organi[sz]e|sort(?:\s+out)?|tidy(?:\s+up)?|clean\s+up|arrange)`;
const SORTING = String.raw`(?:organi[sz]ing|sorting(?:\s+out)?|tidying(?:\s+up)?|cleaning\s+up|arranging)`;
const MINE = String.raw`(?:my\s+|the\s+)?`;
const TARGET = String.raw`${MINE}(?:${FOLDER}(?:\s+folder)?|(files|folders|stuff|things))`;

/** The ways to ask for a suggestion: each ends with the folder, or with "files" for one that did not say which. */
const ASKED: readonly RegExp[] = [
  new RegExp(
    String.raw`^suggest\s+(?:(?:a|some)\s+ways?\s+(?:to\s+${SORT}|of\s+${SORTING})|how\s+(?:to\s+|i\s+(?:should|could|can)\s+)?${SORT})\s+${TARGET}$`,
  ),
  new RegExp(
    String.raw`^how\s+(?:should|could|would|can|do|might)\s+(?:i|you|we)\s+(?:best\s+)?${SORT}\s+${TARGET}(?:\s+best)?$`,
  ),
  new RegExp(
    String.raw`^what(?:'s|\s+is)\s+(?:the\s+|a\s+)?(?:best|good)\s+way\s+(?:to\s+${SORT}|of\s+${SORTING})\s+${TARGET}$`,
  ),
  new RegExp(String.raw`^help\s+me\s+${SORT}\s+${TARGET}$`),
];

interface SuggestSlots {
  /** The folder by the name that the user knows it by, or none when the words did not say. */
  folder: string | undefined;
}

export const suggestOrganizeCommand = defineCommand<SuggestSlots>({
  id: 'suggest-organization',
  number: 55,
  group: 'productivity',
  title: 'Suggest how to organize a folder',
  icon: 'app',
  examples: [
    'How should I organize my downloads?',
    'Suggest a way to sort my pictures',
    "What's the best way to organize my documents?",
  ],

  match(input) {
    for (const pattern of ASKED) {
      const found = pattern.exec(input.text);
      if (found === null) continue;
      const word = found[1];
      return {
        slots: { folder: word === undefined ? undefined : FOLDER_WORDS[word] },
        score: 0.97,
      };
    }
    return null;
  },

  async run({ folder }, ctx) {
    const changes = ctx.services.tools?.changes;
    if (changes === undefined) return { cards: [heldCard(ctx, 'off')] };
    // Nothing is changed by looking, so read-only mode lets it through.
    const held = changes.unavailable();
    if (held !== null && held !== 'read-only') return { cards: [heldCard(ctx, held)] };
    if (folder === undefined) {
      return {
        cards: [
          whichFolderCard(
            ctx,
            changes,
            'Which folder should I look at?',
            (name) => `how should i organize my ${name}`,
          ),
        ],
      };
    }
    const looked = await changes.survey(folder, ctx.signal);
    if (!looked.ok) return { cards: [planRefusalCard(ctx, looked, changes.folders())] };
    return { cards: suggestionCards(ctx, looked.survey, suggestWay(looked.survey), folder) };
  },
});
