import { describe, expect, it } from 'vitest';
import { PHRASE_LIMITS, phraseKey, phraseProblem } from '@shared/hive/workflowPhrase';
import { property } from '../../support/property';

describe('what a phrase and what was said are compared as', () => {
  it.each([
    ['Start my day', 'start my day'],
    ['  start   my day.  ', 'start my day'],
    ['Hey Beekeeper, start my day!', 'start my day'],
    ['Please start my day', 'start my day'],
    ['start my day, please', 'start my day'],
    ['Start, my day?', 'start my day'],
    ['start-my-day', 'start my day'],
    ["the team's standup", "the team's standup"],
    ['मेरा दिन शुरू करो', 'मेरा दिन शुरू करो'],
    ['अरे सुनो, मेरा दिन शुरू करो जी', 'मेरा दिन शुरू करो'],
    ['zara start my day, yaar', 'start my day'],
    ['a morning routine', 'a morning routine'],
    ['…', ''],
    ['', ''],
  ])('reads %j as %j', (said, key) => {
    expect(phraseKey(said)).toBe(key);
  });

  property(
    'is the same for a phrase written again with marks, spaces and case around its words',
    (random) => {
      const words = Array.from({ length: random.int(1, 6) }, () =>
        random.pick(['morning', 'setup', 'focus', 'mode', 'दिन', 'शुरू', 'alpha', "can't"]),
      );
      const noisy = words
        .map((word) => (random.int(0, 1) === 0 ? word.toUpperCase() : word))
        .join(random.pick([' ', '  ', ', ', '; ', ' - ']));
      const key = phraseKey(`${noisy}${random.pick(['', '.', '!', '?'])}`);
      expect(key).toBe(phraseKey(words.join(' ')));
      expect(phraseKey(key)).toBe(key);
    },
    { runs: 100 },
  );
});

describe('what a phrase has to be', () => {
  it.each([
    ['start my day', null],
    ['two words', null],
    ['standup', 'short'],
    ['hey beekeeper standup', 'short'],
    ['... !', 'short'],
    ['', 'short'],
    [`a ${'b'.repeat(PHRASE_LIMITS.maxChars - 2)}`, null],
    [`a ${'b'.repeat(PHRASE_LIMITS.maxChars - 1)}`, 'long'],
  ] as const)('says of %j that it is %j', (phrase, problem) => {
    expect(phraseProblem(phrase)).toBe(problem);
  });
});
