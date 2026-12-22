/**
 * What the card in the bar says when Beekeeper points out that it noticed something about how the user opens apps (ME-14). It is fixed: it names no app, no word that the user said and no number,
 * so that nothing that was learned is on a screen that somebody else may see or that a task may read. It says where the user decides what is done with it. The words are in a module of their
 * own that holds nothing else, so that the bar does not take the rules and their schemas with them.
 */
export const SUGGESTION_WORDS = {
  title: 'Beekeeper noticed something about how you open apps.',
  detail: 'You decide what it does with it, in Settings > Memory.',
  /** What a screen reader is told when the card comes: the card takes no focus, so this is how it is heard. */
  announce:
    'Beekeeper noticed something about how you open apps. You can look at it, say not now, or say not again.',
  region: 'Something that Beekeeper noticed',
  buttons: { accept: 'Look at it', later: 'Not now', never: 'Not again' },
} as const;
