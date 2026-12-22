import { describe, expect, it } from 'vitest';
import { PHRASE_REFUSED_WORDS, phraseResult } from '@main/workflows/phraseCard';
import { emptyPhraseFile, PhraseFileSchema, WorkflowPhrases } from '@main/workflows/phrases';
import { fakePhrases } from './support';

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

describe('taking phrases away (c-win 095501 F2, c-adv 100416 F3 and F4)', () => {
  const kept = (): boolean => true;
  const made = () => {
    const held = fakePhrases();
    held.file = { version: 1, phrases: { 'wf-000001': 'start my day' } };
    return { held, phrases: new WorkflowPhrases(held.document) };
  };

  it('is done only when it is on the disk and no copy of it is left, and is tried again when it is asked again', async () => {
    const { held, phrases } = made();
    held.unsaved = true;
    await expect(phrases.remove('wf-000001')).resolves.toBe(false);
    await expect(phrases.remove('wf-000001')).resolves.toBe(false);
    held.unsaved = false;
    held.exitCopy = true;
    await expect(phrases.remove('wf-000001')).resolves.toBe(false);
    await expect(phrases.clear()).resolves.toBe(false);
    held.exitCopy = false;
    await expect(phrases.remove('wf-000001')).resolves.toBe(true);
  });

  it('takes away the phrases of the workflows that are not kept, and nothing while the file cannot be read', async () => {
    const { held, phrases } = made();
    await phrases.set('wf-000002', 'begin the evening routine', kept);
    held.locked = true;
    await expect(phrases.prune(() => false)).resolves.toBe(false);
    held.locked = false;
    await expect(phrases.prune((id) => id === 'wf-000002')).resolves.toBe(true);
    expect(held.file.phrases).toEqual({ 'wf-000002': 'begin the evening routine' });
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
