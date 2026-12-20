import { describe, expect, it } from 'vitest';
import {
  cleanForSpeech,
  detectLanguage,
  speechChunks,
  splitScriptRuns,
  splitSentences,
  spokenAnswer,
} from '@shared/speech/text';

describe('detectLanguage', () => {
  it('detects Hindi by script and defaults to English', () => {
    expect(detectLanguage('आज मौसम कैसा है')).toBe('hi');
    expect(detectLanguage('What is the weather today')).toBe('en');
    expect(detectLanguage('12345')).toBe('en');
    expect(detectLanguage('Open Chrome खोलो')).toBe('en');
    expect(detectLanguage('मेरा laptop slow है')).toBe('hi');
  });
});

describe('cleanForSpeech', () => {
  it('removes markdown, links, code and emoji', () => {
    const text = '## Weather\n- **Sunny** in [Mumbai](https://example.com) \u2600\uFE0F\n`code` ok';
    const clean = cleanForSpeech(text);
    expect(clean).not.toMatch(/[#*`[\]()]/);
    expect(clean).not.toContain('https');
    expect(clean).not.toContain('\u2600');
    expect(clean).toContain('Sunny in Mumbai');
    expect(clean).toContain('code ok');
  });

  it('speaks units and symbols', () => {
    expect(cleanForSpeech('It is 23\u00B0C and 60% humid')).toBe(
      'It is 23 degrees Celsius and 60 percent humid',
    );
    expect(cleanForSpeech('Tom & Jerry')).toBe('Tom and Jerry');
    expect(cleanForSpeech('see https://example.com/a?b=1 now')).toBe('see link now');
  });

  it('uses Hindi words for Hindi text', () => {
    expect(cleanForSpeech('तापमान 30% है')).toContain('प्रतिशत');
  });

  it('turns line breaks into pauses without doubling punctuation', () => {
    expect(cleanForSpeech('First line.\nSecond line')).toBe('First line. Second line');
    expect(cleanForSpeech('First line\nSecond line')).toBe('First line. Second line');
  });
});

describe('splitSentences', () => {
  it('splits on English and Hindi sentence ends', () => {
    expect(splitSentences('It is sunny today. Take an umbrella anyway! Really?')).toEqual([
      'It is sunny today.',
      'Take an umbrella anyway!',
      'Really?',
    ]);
    expect(splitSentences('आज मौसम साफ़ है। आपके दो रिमाइंडर हैं।')).toEqual([
      'आज मौसम साफ़ है।',
      'आपके दो रिमाइंडर हैं।',
    ]);
  });

  it('merges fragments that are too short to be spoken alone', () => {
    expect(splitSentences('Hi. Good morning to you all today.')).toEqual([
      'Hi. Good morning to you all today.',
    ]);
  });

  it('wraps very long sentences at word boundaries', () => {
    const long = Array.from({ length: 80 }, (_, index) => `word${index}`).join(' ');
    const parts = splitSentences(long, 100);
    expect(parts.length).toBeGreaterThan(3);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(100);
    expect(parts.join(' ')).toBe(long);
  });

  it('returns nothing for blank input', () => {
    expect(splitSentences('   ')).toEqual([]);
  });
});

describe('splitScriptRuns', () => {
  it('splits mixed Hindi and English into runs of one language', () => {
    expect(splitScriptRuns('मेरा laptop बहुत slow है')).toEqual([
      { text: 'मेरा ', lang: 'hi' },
      { text: 'laptop ', lang: 'en' },
      { text: 'बहुत ', lang: 'hi' },
      { text: 'slow ', lang: 'en' },
      { text: 'है', lang: 'hi' },
    ]);
  });

  it('keeps digits and punctuation with the run before them', () => {
    expect(splitScriptRuns('Timer set for 5 minutes.')).toEqual([
      { text: 'Timer set for 5 minutes.', lang: 'en' },
    ]);
    expect(splitScriptRuns('5 मिनट')).toEqual([{ text: '5 मिनट', lang: 'hi' }]);
  });
});

describe('speechChunks', () => {
  it('produces one chunk per sentence and language run', () => {
    const chunks = speechChunks('It is sunny. आज मौसम साफ़ है।');
    expect(chunks.map((chunk) => chunk.lang)).toEqual(['en', 'hi']);
  });

  it('forces a language when asked to', () => {
    const chunks = speechChunks('Namaste, aap kaise hain?', { forceLang: 'hi' });
    expect(chunks).toEqual([{ text: 'Namaste, aap kaise hain?', lang: 'hi' }]);
  });

  it('drops chunks without anything to say', () => {
    expect(speechChunks('... \u2600\uFE0F ...')).toEqual([]);
  });

  it('speaks a tiny Latin fragment inside Hindi with the Hindi voice', () => {
    const chunks = speechChunks('आप का OK कहना ठीक है');
    expect(chunks.every((chunk) => chunk.lang === 'hi')).toBe(true);
  });
});

describe('spokenAnswer', () => {
  const SENTENCE = 'The meeting moved to Thursday at ten.';

  it('is the prose of an answer, without the marks that are for the eye', () => {
    const answer =
      '## Plan\n- **Call** the [bank](https://example.com/a) today\n```\nrm -rf x\n```';
    expect(spokenAnswer(answer)).toBe(cleanForSpeech(answer));
    expect(spokenAnswer(answer)).not.toMatch(/[#*`[\]()]|https|rm -rf/);
  });

  it('says nothing for an answer that is only code', () => {
    expect(spokenAnswer('```ts\nconst a = 1;\n```')).toBe('');
  });

  it('keeps an answer that is exactly as long as the limit, and cuts one that is a character longer at the end of a sentence', () => {
    const exact = `${SENTENCE} ${SENTENCE}`;
    expect(spokenAnswer(exact, exact.length)).toBe(exact);
    expect(spokenAnswer(exact, exact.length - 1)).toBe(SENTENCE);
  });

  it('keeps the sentences that fill the limit exactly, and not the next one', () => {
    const two = `${SENTENCE} ${SENTENCE}`;
    expect(spokenAnswer(`${two} ${SENTENCE}`, two.length)).toBe(two);
  });

  it('gives the first sentences of a long answer: whole sentences, in order, within the limit', () => {
    const answer = Array.from({ length: 60 }, (_, index) => `${SENTENCE} Number ${index}.`).join(
      ' ',
    );
    const said = spokenAnswer(answer, 300);
    expect(said.length).toBeLessThanOrEqual(300);
    expect(said.length).toBeGreaterThan(200);
    expect(answer.startsWith(said)).toBe(true);
    // It ends where a sentence of the answer ends, whichever of its two kinds that is: the short ones are sentences of their own.
    expect(said).toMatch(/(?:ten|Number \d+)\.$/);
    expect(answer.charAt(said.length)).toBe(' ');
  });

  it('cuts a first sentence that is longer than the limit at a word, and never says nothing for an answer that has words', () => {
    const said = spokenAnswer('alpha bravo charlie delta echo foxtrot golf hotel', 23);
    expect(said).toBe('alpha bravo charlie');
  });

  it('does not cut an answer that fits, though it has no sentence end and no space to wrap it at', () => {
    const one = 'x'.repeat(300);
    expect(spokenAnswer(one, 300)).toBe(one);
  });

  // c-adv 101923 F5: the sentences were those that the voice is given to synthesize: wrapped at 240 characters, and a short one joined
  // to the next. A long sentence that does not fit was then cut in the middle, though the whole sentence before it fitted.
  it('keeps only whole sentences when the first fits and the second, which has no end for 1,100 characters, does not', () => {
    const first = 'This sentence is complete.';
    const second = `${'A long continuation without punctuation '.repeat(30)}ends here.`;
    expect(spokenAnswer(`${first} ${second}`, 900)).toBe(first);
  });

  it('counts a short sentence as a sentence of its own: it is said when the one after it does not fit', () => {
    expect(spokenAnswer('Hi. Good morning to you all today.', 10)).toBe('Hi.');
  });

  // c-adv 101923 F2: only a closed fence of three backticks was code, so a code-only answer of another kind was read out.
  it.each([
    ['fenced with tildes', '~~~typescript\nconst password = "example";\n~~~'],
    ['indented', '    const value = 42;\n    console.log(value);'],
    ['indented with a tab', '\tconst value = 42;'],
    ['fenced, and cut off before the fence was closed', '```typescript\nconst value = 42;'],
    ['fenced with tildes, and cut off before the fence was closed', '~~~\nconst value = 42;\n'],
  ])('says nothing for an answer that is only code, %s', (_how, markdown) => {
    expect(spokenAnswer(markdown)).toBe('');
  });

  it('says the prose of an answer whose code is of another kind than a closed fence of backticks', () => {
    expect(spokenAnswer('Use this.\n~~~sh\nrm -rf x\n~~~\nThen wait.')).toBe(
      'Use this. Then wait.',
    );
    expect(spokenAnswer('Use this.\n\n    rm -rf x\n\nThen wait.')).toBe('Use this. Then wait.');
    expect(spokenAnswer('Use this.\n```sh\nrm -rf x')).toBe('Use this.');
  });
});

describe('cleanForSpeech: blocks of code', () => {
  const SAID = 'Run this. Then wait.';

  it.each([
    ['a fence of backticks', 'Run this.\n```sh\nrm -rf x\n```\nThen wait.'],
    ['a fence of tildes', 'Run this.\n~~~sh\nrm -rf x\n~~~\nThen wait.'],
    [
      'a fence that is indented by up to three spaces',
      'Run this.\n   ```sh\n   rm -rf x\n   ```\nThen wait.',
    ],
    [
      'a long fence that holds shorter ones: only a fence as long as itself ends it',
      'Run this.\n````md\n```sh\nrm -rf x\n```\n````\nThen wait.',
    ],
    [
      'a fence of tildes that holds a fence of backticks',
      'Run this.\n~~~md\n```sh\nrm -rf x\n```\n~~~\nThen wait.',
    ],
    ['a block that is indented by four spaces', 'Run this.\n\n    rm -rf x\n    ls\n\nThen wait.'],
    ['a block that is indented by a tab', 'Run this.\n\n\trm -rf x\n\nThen wait.'],
    [
      'a block that is indented, with a blank line inside it',
      'Run this.\n\n    rm -rf x\n\n    ls\n\nThen wait.',
    ],
    [
      'a block that is indented right after a fence',
      'Run this.\n```sh\nrm -rf x\n```\n    ls\nThen wait.',
    ],
  ])('leaves out %s, and says the words around it', (_what, markdown) => {
    expect(cleanForSpeech(markdown)).toBe(SAID);
  });

  // Phase-gate review of the fix of c-adv 101923 F2: as in CommonMark, only a fence that has nothing but blanks after it ends a block of
  // code. A line that has a label or an info string after the fence is code too, and the fence that ends the block is the one after it.
  it.each([
    [
      'a line of tildes that has a label',
      'Run this.\n~~~sh\nrm -rf x\n~~~ sample label\nls\n~~~\nThen wait.',
    ],
    [
      'a line of backticks that has an info string',
      'Run this.\n```sh\nrm -rf x\n```js\nls\n```\nThen wait.',
    ],
    ['a fence that has only blanks after it', 'Run this.\n```sh\nrm -rf x\n```   \nThen wait.'],
  ])('ends a block of code at the first fence that has nothing after it: %s', (_what, markdown) => {
    expect(cleanForSpeech(markdown)).toBe(SAID);
  });

  it('takes the words after a fence for code: the block goes on to the end of the text when no fence ends it', () => {
    expect(cleanForSpeech('Run this.\n```sh\nrm -rf x\n``` Then wait.')).toBe('Run this.');
  });

  it('still takes a fence of three backticks that is opened and closed in one line for code', () => {
    expect(cleanForSpeech('Run this.\n```rm -rf x``` Then wait.')).toBe(SAID);
  });

  it('does not take the words of a list for code because they are indented: a nested point, or a paragraph of an item', () => {
    expect(cleanForSpeech('1. First step\n    - a nested point\n2. Second step')).toBe(
      'First step. a nested point. Second step',
    );
    expect(cleanForSpeech('- item one\n\n    still item one\n- item two')).toBe(
      'item one. still item one. item two',
    );
  });

  it('does not take a line for code because it is indented, when it goes on the line before it: a paragraph does not end for it', () => {
    expect(cleanForSpeech('Total:\n    42 items')).toBe('Total: 42 items');
    expect(cleanForSpeech('Run this.\n```sh\nrm -rf x\n```\nThen wait.\n    More.')).toBe(
      'Run this. Then wait. More.',
    );
  });

  it('leaves out a fence that holds blank lines, and one that has an info string of its own', () => {
    expect(cleanForSpeech('A.\n```ts title="x"\n\nconst a = 1;\n\n```\nB.')).toBe('A. B.');
  });
});
