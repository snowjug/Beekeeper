import type { Translator } from '@shared/circle/translate';

/** Which model translates, and whether the text leaves this PC for it. */
export function translatorWords(translator: Translator | null): string {
  if (translator === null) return '';
  const { model, local } = translator;
  return local ? `by ${model}, on this PC` : `by ${model}, in the cloud`;
}
