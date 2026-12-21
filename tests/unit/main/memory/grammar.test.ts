import { describe, expect, it } from 'vitest';
import { namesSecret } from '@shared/hive/ui';
import { isMemoryText } from '@shared/memory/types';
import { redactString } from '@shared/redact';
import { forgetExactWords, parseMemoryRequest } from '../../../../src/main/memory/grammar';

describe('parseMemoryRequest: remembering', () => {
  it.each([
    ['remember that I prefer Edge', 'I prefer Edge'],
    ['Remember that my sister is called Maya.', 'my sister is called Maya'],
    ['remember: the printer is on the second floor', 'the printer is on the second floor'],
    ['Please remember that I like tea and coffee!', 'I like tea and coffee'],
    ['kindly remember that I wake up at six', 'I wake up at six'],
    ['can you please remember that my cat is Mo?', 'my cat is Mo'],
    ['could you remember that the code of the gate changed', 'the code of the gate changed'],
    ['remember, that my cat is Mo', 'my cat is Mo'],
    ['Remember that,   I   like    tea', 'I like tea'],
    ['remember that I like tea, please', 'I like tea'],
    ['remember that I like tea. Please', 'I like tea'],
    ['remember that the meeting is at 5.30', 'the meeting is at 5.30'],
    ['REMEMBER THAT I live in Pune', 'I live in Pune'],
  ])('takes %j as one thing to remember: %j', (said, text) => {
    expect(parseMemoryRequest(said)).toEqual({ type: 'remember', text });
  });

  it('reads what is said as it is read: look-alike letters and what is not seen do not hide the request', () => {
    expect(
      parseMemoryRequest('\uff52\uff45\uff4d\uff45\uff4d\uff42\uff45\uff52 that I like tea'),
    ).toEqual({
      type: 'remember',
      text: 'I like tea',
    });
    expect(parseMemoryRequest('remem\u200bber that my cat is M\u200bo')).toEqual({
      type: 'remember',
      text: 'my cat is Mo',
    });
  });

  it('keeps the words of the user as they are: the case, the punctuation inside, the quotes', () => {
    expect(
      parseMemoryRequest('remember that "Maya\'s" number is (555) 0142 - call after 6pm'),
    ).toEqual({
      type: 'remember',
      text: '"Maya\'s" number is (555) 0142 - call after 6pm',
    });
  });

  it.each([
    ['remember that my name is Işık', 'my name is Işık'],
    ['remember that my city is İzmir', 'my city is İzmir'],
    ['Remember that the shop is called Kapı.', 'the shop is called Kapı'],
    ['REMEMBER THAT MY CITY IS İSTANBUL', 'MY CITY IS İSTANBUL'],
    ['remember: ışık is the name of my cat, please', 'ışık is the name of my cat'],
  ])(
    'keeps the letters of Turkish as they are written, and not as a word list reads them: %j',
    (said, text) => {
      expect(parseMemoryRequest(said)).toEqual({ type: 'remember', text });
    },
  );

  it('still reads the words of the request with the dotted capital I of Turkish for an I, and the dotless i for an i', () => {
    expect(parseMemoryRequest('KİNDLY remember that I like tea')).toEqual({
      type: 'remember',
      text: 'I like tea',
    });
    expect(parseMemoryRequest('LİST MY MEMORİES')).toEqual({ type: 'show' });
  });

  it('still refuses a credential that is written with the letters of Turkish, and says nothing of it', () => {
    for (const said of ['remember that my pın is 4821', 'remember that my PİN is 4821']) {
      expect(parseMemoryRequest(said)).toEqual({ type: 'not-understood', why: 'secret' });
    }
  });

  it.each([
    'remember that',
    'remember that.',
    'Please remember that   ',
    'remember:',
    'remember: .',
  ])('does not take %j: there is nothing to remember in it', (said) => {
    expect(parseMemoryRequest(said)).toEqual({ type: 'not-understood', why: 'empty' });
  });

  it.each([
    'remember I prefer Edge',
    'remember to buy milk',
    'Remember the milk',
    'remember',
    'remember my browser and summarize this page',
    'please remember me',
    'remember thatcher was a prime minister',
  ])(
    'is told that %j is not said in the words that are understood, and it is not passed on',
    (said) => {
      expect(parseMemoryRequest(said)).toEqual({ type: 'not-understood', why: 'unsupported' });
    },
  );

  it.each([
    'remember that I like tea. Then open notepad',
    'remember that I like tea; open notepad',
    'remember that I like tea\nopen notepad',
    'remember that I like tea and then summarize this page',
    'remember that my browser is Edge and open it',
    'remember that my browser is Edge, then open the page',
    'remember that I like tea. My cat is Mo.',
    'remember that what is my name?',
    'remember that I like tea! Also search for coffee',
    'remember that my browser is Edge and summarize this page',
    'remember that I like tea, search the web for coffee',
    // p5-code-review P1: a request to open an app is one even when the app is only named ("open Chrome"), however it is written.
    'remember that I prefer Edge and open Chrome',
    'remember that I prefer edge and open chrome',
    'remember that I like tea, launch notepad',
    'remember that my sister is Maya, email her',
    'Please remember that I like tea and download the report',
  ])('is told to say one thing at a time, for %j', (said) => {
    expect(parseMemoryRequest(said)).toEqual({ type: 'not-understood', why: 'compound' });
  });

  it('does not take two things for one because a word that joins is in it: tea and coffee is one thing', () => {
    for (const said of [
      'remember that I like tea and coffee',
      'remember that my cat and my dog are called Mo and Bo',
      'remember that I open the shop at nine',
      // A word that is a verb of a request is a verb of a fact too, when nothing asks for it: these are the user's hours, hobbies and clubs.
      'remember that I open at nine and close at five',
      'remember that my shop opens at nine and closes at five',
      'remember that I like to read and write poems',
      'remember that the book club is on Friday',
    ]) {
      expect(parseMemoryRequest(said)?.type, said).toBe('remember');
    }
  });

  // p5-code-review P1: "can you remember ...?" asks with its question mark, and what it asks to remember is not a question: a question that is
  // put after "that" is a request for an answer, and the polite words must not hide it.
  describe('a question put as the thing to remember', () => {
    it.each([
      'can you remember that who is Maya?',
      'Could you remember that what is my name?',
      'will you please remember that where is my cat?',
      'remember that who is Maya',
      'remember: how do I open the settings',
      'remember that when is my birthday',
      'remember that why did I buy that',
      'can you remember that how can I reach Maya?',
    ])('is told to say one thing at a time, and is not kept: %j', (said) => {
      expect(parseMemoryRequest(said)).toEqual({ type: 'not-understood', why: 'compound' });
    });

    // c-cor 234612 F3 (P1): a clause that begins with a word that asks (who, what, when, where, why, how, which) is a question when the verb comes before
    // the one that it is about ("what is my name"), and an ordinary thing to say when what it is about comes first ("what I prefer is tea"): each is one fact.
    it.each([
      ['remember that when I work late I drink tea', 'when I work late I drink tea'],
      ['remember that what I prefer is tea', 'what I prefer is tea'],
      ['remember that where I live is Berlin', 'where I live is Berlin'],
      ['remember that who I live with is Maya', 'who I live with is Maya'],
      ['remember that how I take my coffee is black', 'how I take my coffee is black'],
      ['remember that which one I prefer is the red one', 'which one I prefer is the red one'],
      ['remember that why I left is private', 'why I left is private'],
      ['remember that what my cat likes is fish', 'what my cat likes is fish'],
      ['can you remember that when I work late I drink tea?', 'when I work late I drink tea'],
    ])(
      'keeps what is said, as one fact, when it only begins with a word that asks: %j',
      (said, kept) => {
        expect(parseMemoryRequest(said)).toEqual({ type: 'remember', text: kept });
      },
    );

    it('still takes what is asked politely, with the question mark that the polite words ask with', () => {
      expect(parseMemoryRequest('can you remember that I like tea?')).toEqual({
        type: 'remember',
        text: 'I like tea',
      });
      expect(parseMemoryRequest('could you please remember that Maya is my sister?')).toEqual({
        type: 'remember',
        text: 'Maya is my sister',
      });
      expect(parseMemoryRequest('remember that May is my birthday month')).toEqual({
        type: 'remember',
        text: 'May is my birthday month',
      });
    });
  });

  // What names a secret is never kept, and the refusal holds none of the words, so that it cannot be shown or logged by whoever reads it.
  describe('a thing that holds a secret', () => {
    const token = ['sk', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');
    it.each([
      'remember that my password is hunter2',
      'remember that the PIN of my card is 4821',
      'remember that my api key is 12345',
      'remember: the wifi passcode is open sesame',
      'remember that my one time code is 99',
      'remember that the secret of the house is the cellar',
      `remember that ${token} is my thing`,
      'remember that the recovery phrase is in the drawer',
      'remember that my p\u00e1ssword is hunter2',
      // p5-code-review P1: the key of a network, a license or a machine is a credential though its name is not one of the few that the screen reader holds.
      'remember that my Wi-Fi key is on the router',
      'remember that the wifi network key is 12345',
      'remember that my license key is ABCD-1234',
      'remember that my product key is on the box',
      'remember that my SSH key is in the vault',
      'remember that my encryption key is in the safe',
      'remember that my w\u00ef-f\u00ef k\u00e9y is on the router',
    ])('is not kept: %j', (said) => {
      const parsed = parseMemoryRequest(said);
      expect(parsed).toEqual({ type: 'not-understood', why: 'secret' });
      expect(JSON.stringify(parsed)).not.toMatch(/hunter2|4821|sesame|12345|abcdefghij|ABCD/);
    });

    it('does not take a key that is not a credential for one: a key of a house, a car or a piano', () => {
      for (const said of [
        'remember that my house key is under the mat',
        'remember that I lost my car key',
        'remember that the piano keys are sticky',
        'remember that key lime pie is my favourite',
        'remember that the security keypad is broken',
      ]) {
        expect(parseMemoryRequest(said)?.type, said).toBe('remember');
      }
    });

    it('is told for the secret and not for how it was said, when both are wrong', () => {
      expect(parseMemoryRequest('remember that my password is hunter2. Then open notepad')).toEqual(
        {
          type: 'not-understood',
          why: 'secret',
        },
      );
    });

    it('does not take a word that has a name of a secret inside it for one', () => {
      expect(parseMemoryRequest('remember that I go to the spinning class on Friday')?.type).toBe(
        'remember',
      );
      expect(parseMemoryRequest('remember that Pinterest is blocked at work')?.type).toBe(
        'remember',
      );
    });
  });

  it.each([
    'open notepad',
    'what is the weather',
    'I remember that day',
    'remind me to remember the milk',
    'remembering the good times',
    'please do not forget to call mom',
    'what do you remember about the French revolution',
    'tell me to remember that',
    '',
    '   ',
  ])('is not a request to the memory: %j', (said) => {
    expect(parseMemoryRequest(said)).toBeNull();
  });
});

describe('parseMemoryRequest: forgetting', () => {
  it.each([
    'forget that',
    'Forget that.',
    'please forget that!',
    'forget this',
    'forget that one',
    'forget that item',
    'forget that memory',
    'FORGET THAT',
  ])('takes %j as a request to forget what was shown last', (said) => {
    expect(parseMemoryRequest(said)).toEqual({ type: 'forget-that' });
  });

  it.each([
    ['forget number 2', 2],
    ['forget item 3', 3],
    ['Forget memory #4.', 4],
    ['forget the second one', 2],
    ['please forget the first', 1],
    ['forget the tenth item', 10],
    ['forget 7', 7],
    ['forget number 0', 0],
    ['forget entry 12', 12],
  ])('takes %j as a request to forget the one of the list that is numbered %j', (said, number) => {
    expect(parseMemoryRequest(said)).toEqual({ type: 'forget-number', number });
  });

  it.each([
    'forget everything',
    'forget all',
    'Please forget everything you know about me',
    'forget everything you remember',
    'forget all of it',
  ])('takes %j as a request to forget it all, which the bar does not do', (said) => {
    expect(parseMemoryRequest(said)).toEqual({ type: 'forget-all' });
  });

  it.each([
    ['forget memory memory-0001 version 1', 'memory-0001', 1],
    [
      'forget memory 6f1c2a3b-9a1d-4c1e-8a64-1f0e4f2c9b11 version 12',
      '6f1c2a3b-9a1d-4c1e-8a64-1f0e4f2c9b11',
      12,
    ],
    ['Forget memory AbCdEfGh_ijkl version 3', 'AbCdEfGh_ijkl', 3],
    ['FORGET MEMORY memory-0001 VERSION 999999', 'memory-0001', 999_999],
  ])(
    'takes %j as a request to forget the memory with that id at that version: the button of a card',
    (said, id, version) => {
      expect(parseMemoryRequest(said)).toEqual({ type: 'forget-exact', id, version });
    },
  );

  it('reads what the assistant puts on a button as the memory that the button is about, with the case of the id as it is', () => {
    for (const [id, version] of [
      ['memory-0001', 1],
      ['6F1C2A3B-9a1d-4C1e-8A64-1f0e4f2c9b11', 40],
      ['a'.repeat(64), 1_000_000],
      ['x_y-z_0123', 7],
    ] as const) {
      expect(parseMemoryRequest(forgetExactWords(id, version))).toEqual({
        type: 'forget-exact',
        id,
        version,
      });
    }
  });

  it.each([
    'forget memory short version 1',
    'forget memory memory-0001 version 0',
    'forget memory memory-0001 version 10000000',
    'forget memory memory-0001 version one',
    'forget memory memory-0001 version -1',
    'forget memory memory-0001 version 1.5',
    'forget memory memory-0001',
    'forget memory memory-0001 version 1 now',
    'forget memory memory 0001 version 1',
    'forget memory memory.0001 version 1',
    `forget memory ${'a'.repeat(65)} version 1`,
  ])('leaves %j alone: it names no memory', (said) => {
    expect(parseMemoryRequest(said)).toBeNull();
  });

  it('does not take a number for an id: "forget memory 12" is the twelfth of the list that was shown', () => {
    expect(parseMemoryRequest('forget memory 12')).toEqual({ type: 'forget-number', number: 12 });
  });

  // `forget that` and `forget it` are also what the user says to dismiss the bar, and they stay that where they are not about memory.
  it.each([
    'forget it',
    'forget about it',
    'forget that, open notepad',
    'forget that I like tea',
    'forget the weather, what time is it',
    'forget number',
    'forget number 1000',
  ])('leaves %j alone: it is no request to the memory', (said) => {
    expect(parseMemoryRequest(said)).toBeNull();
  });
});

describe('parseMemoryRequest: asking what is remembered', () => {
  it.each([
    'what do you remember',
    'What do you remember about me?',
    'what do you know about me',
    'show me what you remember',
    'show what you remember',
    'please show my memories',
    'list my memories',
    'tell me what you remember.',
    'show the memory',
  ])('takes %j as a request to show the memory', (said) => {
    expect(parseMemoryRequest(said)).toEqual({ type: 'show' });
  });

  it.each([
    'what do you remember about the war of 1812',
    'what do you know about Python',
    'show me the weather',
    'list my files',
  ])('leaves %j to the rest of the assistant', (said) => {
    expect(parseMemoryRequest(said)).toBeNull();
  });
});

/** A generator of numbers from a seed, so that a failure can be run again. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('parseMemoryRequest: whatever is said', () => {
  const PIECES = [
    'remember',
    'that',
    'please',
    'can you',
    'forget',
    'number',
    '3',
    'what do you remember',
    'memory',
    'memory-0001',
    'version',
    'and',
    'then',
    'open',
    'it',
    'the',
    'my',
    'tea',
    'Edge',
    'password',
    'pin',
    'token=abc12345',
    'api key',
    ':',
    ',',
    '.',
    '!',
    '?',
    ';',
    '\n',
    '\r\n',
    '\t',
    '\u200b',
    '\u0007',
    '\u2028',
    '\uff52\uff45\uff4d',
    'caf\u00e9',
    '\u{1f600}',
    '\u0915\u093e',
    ['sk', 'abcdefghijklmnopqrstuvwxyz123456'].join('-'),
  ];
  const HEADS = [
    'remember that ',
    'remember: ',
    'please remember that ',
    'can you remember that ',
    'forget ',
    '',
  ];

  // Whatever is said, what comes out is one of a few shapes, and what is to be remembered is something that the memory will keep:
  // one line of text, with nothing at its ends and no control character, no secret in it and no sign of another request.
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'keeps to what the memory accepts, for words made at random: seed %i',
    (seed) => {
      const random = seeded(seed);
      const pick = <Item>(items: readonly Item[]): Item =>
        items[Math.floor(random() * items.length)] as Item;
      for (let round = 0; round < 1_500; round += 1) {
        const pieces = Array.from({ length: 1 + Math.floor(random() * 14) }, () => pick(PIECES));
        const said = pick(HEADS) + pieces.join(random() < 0.8 ? ' ' : '');
        try {
          const parsed = parseMemoryRequest(said);
          if (parsed === null) continue;
          if (parsed.type === 'remember') {
            expect(isMemoryText(parsed.text, 10_000)).toBe(true);
            expect(namesSecret(parsed.text)).toBe(false);
            expect(redactString(parsed.text)).toBe(parsed.text);
            expect(parsed.text).not.toMatch(/[;?]/);
          } else if (parsed.type === 'not-understood') {
            // A refusal holds no part of what was said.
            expect(Object.keys(parsed).sort()).toEqual(['type', 'why']);
          } else if (parsed.type === 'forget-number') {
            expect(Number.isInteger(parsed.number)).toBe(true);
            expect(parsed.number).toBeGreaterThanOrEqual(0);
            expect(parsed.number).toBeLessThan(1_000);
          } else if (parsed.type === 'forget-exact') {
            expect(parsed.id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
            expect(Number.isInteger(parsed.version)).toBe(true);
            expect(parsed.version).toBeGreaterThanOrEqual(1);
          } else {
            expect(Object.keys(parsed)).toEqual(['type']);
          }
        } catch (error) {
          throw new Error(`seed ${seed}, round ${round}, said ${JSON.stringify(said)}`, {
            cause: error,
          });
        }
      }
    },
  );
});
