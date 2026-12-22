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

// c-adv 213635 F6: a fence that is in a quotation or in a list item is code as well. The marks of the container come before it, so it was
// not found as a fence, and its lines (and the fence itself) were read aloud.
describe('cleanForSpeech: blocks of code inside a quotation or a list item', () => {
  const SAID = 'Run this. Then wait.';

  it.each([
    ['a quotation that holds only a fence of tildes', '> ~~~python\n> print("example")\n> ~~~'],
    ['a quotation that holds only a fence of backticks', '> ```python\n> print("example")\n> ```'],
    ['a list item that holds only a fence of tildes', '1. ~~~python\n   print("example")\n   ~~~'],
    ['a list item that holds only a fence of backticks', '- ```python\n  print("example")\n  ```'],
    ['a quotation in a list item', '- > ~~~python\n  > print("example")\n  > ~~~'],
    ['a list item in a quotation', '> 1. ~~~python\n>    print("example")\n>    ~~~'],
    ['a quotation in a quotation', '> > ```python\n> > print("example")\n> > ```'],
    ['a fence that is cut off in a quotation', '> ~~~python\n> print("example")'],
    ['a fence that is cut off in a list item', '1. ~~~python\n   print("example")'],
  ])('says nothing for an answer that is only code in %s', (_what, markdown) => {
    expect(spokenAnswer(markdown)).toBe('');
  });

  it('still says nothing for the same fence when it is not in a container: the control', () => {
    expect(spokenAnswer('~~~python\nprint("example")\n~~~')).toBe('');
  });

  it.each([
    ['a quotation of its own', 'Run this.\n> ```sh\n> rm -rf x\n> ```\nThen wait.'],
    [
      'a quotation, with the words around the fence in it',
      '> Run this.\n> ~~~sh\n> rm -rf x\n> ~~~\n> Then wait.',
    ],
    [
      'a list item that is among others',
      '1. Run this.\n2. ~~~sh\n   rm -rf x\n   ~~~\n3. Then wait.',
    ],
    [
      'a list item that begins with it, among bullets',
      '- Run this.\n- ```sh\n  rm -rf x\n  ```\n- Then wait.',
    ],
    ['a quotation in a list item', '- Run this.\n  > ~~~sh\n  > rm -rf x\n  > ~~~\n- Then wait.'],
    [
      'a list item in a quotation',
      '> Run this.\n> 1. ~~~sh\n>    rm -rf x\n>    ~~~\n> Then wait.',
    ],
    [
      'a quotation that holds a blank line of the code',
      '> Run this.\n> ~~~\n> rm -rf x\n>\n> ls\n> ~~~\n> Then wait.',
    ],
    [
      'a list item that holds a blank line of the code',
      'Run this.\n1. ~~~\n   rm -rf x\n\n   ls\n   ~~~\n2. Then wait.',
    ],
    [
      'a quotation with a long fence that holds a shorter one',
      '> Run this.\n> ````md\n> ```sh\n> rm -rf x\n> ```\n> ````\n> Then wait.',
    ],
    [
      'a list item with a fence of tildes that holds a fence of backticks',
      'Run this.\n1. ~~~md\n   ```sh\n   rm -rf x\n   ```\n   ~~~\n2. Then wait.',
    ],
    [
      'a list item whose code has lines that look like the marks of a quotation and of a list',
      'Run this.\n- ```md\n  > quoted\n  - item\n  ```\n- Then wait.',
    ],
  ])('leaves out the fence of %s, and says the words around it', (_what, markdown) => {
    expect(cleanForSpeech(markdown)).toBe(SAID);
  });

  it('still leaves out a fence that is on a line of a list item that goes on after its first line: the control', () => {
    expect(cleanForSpeech('- Run this.\n  ```sh\n  rm -rf x\n  ```\n- Then wait.')).toBe(SAID);
    expect(
      cleanForSpeech('1. Run this.\n   ```md\n   > quoted\n   - item\n   ```\n2. Then wait.'),
    ).toBe(SAID);
  });

  // As in CommonMark, a fence ends with the quotation or the list item that it is in: a line that is out of it is not a line of the code.
  it.each([
    ['a line that is not of the quotation', 'Run this.\n> ```sh\n> rm -rf x\nThen wait.'],
    ['a blank line, which ends a quotation', 'Run this.\n> ```sh\n> rm -rf x\n\nThen wait.'],
    [
      'a blank line, which ends a quotation, before words that are quoted again',
      'Run this.\n> ```sh\n> rm -rf x\n\n> Then wait.',
    ],
    [
      'a line that is not indented under the list item',
      'Run this.\n1. ```sh\n   rm -rf x\nThen wait.',
    ],
    [
      'a line that is indented less than the content of the list item',
      'Run this.\n1. ```sh\n   rm -rf x\n  Then wait.',
    ],
    ['the next item of the list', 'Run this.\n1. ```sh\n   rm -rf x\n2. Then wait.'],
    [
      'a line that is of the quotation, but not of its list item',
      '> Run this.\n> 1. ```sh\n>    rm -rf x\n> Then wait.',
    ],
  ])('ends a fence that is not closed where its container ends: %s', (_what, markdown) => {
    expect(cleanForSpeech(markdown)).toBe(SAID);
  });

  it('does not take a paragraph of a list item for code because it is indented, when it comes after the fence of the item', () => {
    expect(cleanForSpeech('Run this.\n- ```sh\n  rm -rf x\n  ```\n\n    Then wait.')).toBe(SAID);
    // c-cor 051814 F1: a quoted fence, or one with no mark of a list on its line, is in the item as well.
    expect(
      cleanForSpeech('1. Run this.\n   > ```sh\n   > rm -rf x\n   > ```\n    Then wait.'),
    ).toBe(SAID);
    expect(cleanForSpeech('- Run this.\n  ```sh\n  rm -rf x\n  ```\n\n    Then wait.')).toBe(SAID);
  });

  // c-adv 120851 F5: a fence on a line that goes on with a list item, indented under its content.
  it.each([
    [
      'an ordered item',
      '10. Run this.\n\n    ~~~python\n    print("example")\n    ~~~\n\nThen wait.',
    ],
    ['an item with a wide mark', '1.  Run this.\n\n    ```sh\n    rm -rf x\n    ```\nThen wait.'],
    ['a cut-off answer', '10. Run this. Then wait.\n\n    ```sh\n    rm -rf x'],
  ])('leaves out a fence that goes on with %s', (_what, markdown) => {
    expect(cleanForSpeech(markdown)).toBe(SAID);
  });

  it('leaves out a fence that goes on with a quoted list, past a blank line of the quotation', () => {
    const spoken = cleanForSpeech(
      '> 10. Run this.\n>\n>     ```sh\n>     rm -rf x\n>     ```\n> Then wait.',
    );
    expect(spoken).not.toContain('rm');
    expect(spoken).toContain('Then wait.');
  });

  it('keeps the words of a list item that go on, indented, after a paragraph that ended the list', () => {
    expect(cleanForSpeech('10. Run this.\nDone.\n    Then wait.')).toBe(
      'Run this. Done. Then wait.',
    );
  });

  it('ends the list item at a line of words, so that a fence after it goes on to its closing line', () => {
    expect(
      cleanForSpeech(
        '- Run this.\n\nNow the code.\n  ```sh\n  rm -rf x\nnot indented\n  ```\nThen wait.',
      ),
    ).toBe('Run this. Now the code. Then wait.');
  });

  it('ends a fence of a quoted list item where a line is not indented into it, past a blank quoted line', () => {
    const spoken = cleanForSpeech('> - Run this.\n>\n>   ```sh\n>   rm -rf x\n> Then wait.');
    expect(spoken).not.toContain('rm');
    expect(spoken).toContain('Then wait.');
  });

  it.each([
    ['-', 1],
    ['1.', 1],
    ['1.', 2],
    ['10.', 1],
    ['10.', 2],
    ['10.', 3],
  ] as const)(
    'ends the list item of %s at a quotation that is indented %i, less than its content: an indented block after it is code (c-adv 182814 F6)',
    (marker, indent) => {
      const quote = `${' '.repeat(indent)}>`;
      const markdown = [
        `${marker} Run this.`,
        `${quote} \`\`\`sh`,
        `${quote} rm -rf x`,
        `${quote} \`\`\``,
        '    rm -rf y',
        'Then wait.',
      ].join('\n');
      expect(cleanForSpeech(markdown)).not.toContain('rm');
      expect(cleanForSpeech(markdown)).toContain('Then wait.');
    },
  );

  it('takes an indented block for code after a quotation that is not of the list, which ends the list', () => {
    expect(
      cleanForSpeech('- Run this.\n> ```sh\n> rm -rf x\n> ```\n    rm -rf y\nThen wait.'),
    ).toBe(SAID);
  });

  it('keeps the words of a quotation and of a list that holds no fence, and of a bullet that holds a span of code', () => {
    expect(cleanForSpeech('> Run this.\n> Then wait.')).toBe(SAID);
    expect(cleanForSpeech('1. Run this.\n2. Then wait.')).toBe(SAID);
    expect(cleanForSpeech('- Run this.\n  - Then wait.')).toBe(SAID);
    expect(cleanForSpeech('- Run this.\n- ```rm -rf x``` Then wait.')).toBe(SAID);
  });

  // Where the marks of a container end: a line that is indented by four spaces is no quotation, and a marker that is stuck to what follows
  // it is no list item. The fence that they seem to open is none, and does not hide what comes after it.
  it('does not take an indented line for a quotation, nor a marker that is stuck to a fence for a list item', () => {
    expect(cleanForSpeech('Run this.\n    > ~~~sh\n> Then wait.')).toContain('Then wait.');
    expect(cleanForSpeech('Run this.\n-~~~~ is a rule.\n  Then wait.')).toContain('Then wait.');
  });

  it('does not take the lines of a fence for the marks of a container: they are code', () => {
    expect(cleanForSpeech('Run this.\n```md\n> ~~~\n1. ```\n```\nThen wait.')).toBe(SAID);
  });
});
