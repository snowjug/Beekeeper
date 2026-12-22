import { describe, expect, it } from 'vitest';
import { PHRASE_REFUSED_WORDS, phraseResult } from '@main/workflows/phraseCard';
import { emptyPhraseFile, PhraseFileSchema } from '@main/workflows/phrases';

describe('what the bar shows when a phrase was said', () => {
  const card = { id: 'card-1', createdAt: 1 };

  it('says to answer the window when it is open, with the name of the workflow', () => {
    const result = phraseResult({ name: 'Morning', refusal: null }, card);
    expect(result.cards).toEqual([
      {
        ...card,
        kind: 'status',
        tone: 'neutral',
        icon: 'sparkle',
        title: 'Asked in a window to run “Morning”',
        detail: 'It runs only if you press Run workflow there.',
      },
    ]);
    expect(result.speech).toBe('Check the window to run it.');
    expect(result.pin).toBe(true);
  });

  it('says why it was not run, and says it aloud', () => {
    const result = phraseResult({ name: 'Morning', refusal: 'private' }, card);
    expect(result.cards[0]).toMatchObject({
      tone: 'warning',
      title: '“Morning” was not run',
      detail: PHRASE_REFUSED_WORDS.private,
    });
    expect(result.speech).toBe(PHRASE_REFUSED_WORDS.private);
  });
});

describe('the file of the phrases', () => {
  it('holds a phrase for the id of a workflow, and nothing else', () => {
    expect(PhraseFileSchema.parse(emptyPhraseFile())).toEqual({ version: 1, phrases: {} });
    expect(
      PhraseFileSchema.safeParse({ version: 1, phrases: { 'wf-000001': 'start my day' } }).success,
    ).toBe(true);
    for (const wrong of [
      { version: 2, phrases: {} },
      { version: 1, phrases: {}, more: true },
      { version: 1, phrases: { x: 'start my day' } },
      { version: 1, phrases: { 'wf-000001': 'a'.repeat(81) } },
      { version: 1, phrases: { 'wf-000001': 3 } },
    ]) {
      expect(PhraseFileSchema.safeParse(wrong).success).toBe(false);
    }
  });
});
