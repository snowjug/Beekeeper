import { holdsCardNumber } from '@shared/hive/tools/clipboard/capture';
import { property, type Random } from '../../../../support/property';

/** A plain check: the matchers of the runner cost more than the thing that is checked, over many cases. */
function holds(condition: boolean, what: string): void {
  if (!condition) throw new Error(what);
}

/** The digit that makes a payment card number of the digits before it (written apart from the code under test: it finds the digit by trying them all against the sum of the doubled ones). */
function withCheckDigit(body: string): string {
  const total = (digits: string): number =>
    [...digits].reverse().reduce((sum, character, index) => {
      const digit = Number(character);
      const counted = index % 2 === 1 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit;
      return sum + counted;
    }, 0);
  for (let check = 0; check <= 9; check += 1) {
    if (total(`${body}${String(check)}`) % 10 === 0) return `${body}${String(check)}`;
  }
  throw new Error('No digit makes the number pass.');
}

function digits(random: Random, count: number): string {
  return Array.from({ length: count }, () => String(random.int(0, 9))).join('');
}

/** A number of a payment card of the length that was asked for (13 to 19 digits). */
function cardNumber(random: Random, length: number): string {
  return withCheckDigit(digits(random, length - 1));
}

const apart = (random: Random, number: string): string => {
  const separator = random.pick([' ', '-', '\t', '\n', '  ', '\u00a0', '\u2011', '\u2013', ' - ']);
  if (number.length === 15 && random.chance(0.5)) {
    return [number.slice(0, 4), number.slice(4, 10), number.slice(10)].join(separator);
  }
  return [number.slice(0, 4), number.slice(4, 8), number.slice(8, 12), number.slice(12)].join(
    separator,
  );
};

const around = (random: Random, text: string): string =>
  `${random.pick(['', 'card: ', 'Pay with ', 'x'])}${text}${random.pick(['', ' thanks', '.\n', ' (exp 12/29)'])}`;

property(
  'a number of a payment card is found whatever it is written in, and whatever is around it',
  (random) => {
    const length = random.int(13, 19);
    const number = cardNumber(random, length);
    holds(holdsCardNumber(number), `solid ${number}`);
    holds(holdsCardNumber(around(random, number)), `solid in a text ${number}`);
    // Written in groups: the shapes of 16 and 19 digits (4-4-4-n) and of 15 (4-6-5).
    const grouped = apart(random, number);
    holds(holdsCardNumber(around(random, grouped)), `in groups ${grouped}`);
  },
  { runs: 300 },
);

property(
  'a run of 13 to 19 digits that fails the check, and a text with no digits, is not taken for a card',
  (random) => {
    const length = random.int(13, 19);
    const valid = cardNumber(random, length);
    const wrong = `${valid.slice(0, -1)}${String((Number(valid.slice(-1)) + random.int(1, 9)) % 10)}`;
    holds(!holdsCardNumber(wrong), `a number that fails the check ${wrong}`);
    holds(!holdsCardNumber(around(random, apart(random, wrong))), `in groups ${wrong}`);
    const words = random.text(0, 60, [...'abcdefgh XYZ.,:;-_/()\n']);
    holds(!holdsCardNumber(words), `words ${words}`);
  },
  { runs: 300 },
);

property(
  'a number that is longer than a card, or shorter, is not taken for one even when a part of it passes the check',
  (random) => {
    const inner = cardNumber(random, random.int(13, 19));
    // Digits before or after a card number make a longer number, which is no card number (a card number is a whole run of digits).
    const longer = random.chance(0.5)
      ? `${digits(random, random.int(1, 3))}${inner}`
      : `${inner}${digits(random, random.int(1, 3))}`;
    // A longer run can itself pass the check or be a card number's length: only runs beyond 19 digits are held to be no card.
    if (longer.length > 19)
      holds(!holdsCardNumber(longer), `a number of ${String(longer.length)} digits ${longer}`);
    const shorter = withCheckDigit(digits(random, random.int(5, 10)));
    holds(!holdsCardNumber(shorter), `a number of ${String(shorter.length)} digits ${shorter}`);
  },
  { runs: 300 },
);
