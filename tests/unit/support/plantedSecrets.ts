import type { Random } from './property';

const SECRET_WORDS = [
  'correct',
  'horse',
  'battery',
  'staple',
  'hunter',
  'tango',
  'quiet',
  'orchid',
];

/**
 * A secret of a shape that a person keeps (a PIN, an account number, a passphrase of words, a code of capitals and digits, a word with a digit, a run of mixed characters) and that the logs withhold from any text
 * whatever else it says: a run of more than six digits, a mix of letters and digits of more than six characters, a word of more than 24. A shorter secret that is plain is the limit that SECURITY.md says: the logs
 * keep it, in any text, because nothing about it differs from what a person said.
 */
export function plantedSecret(random: Random): string {
  const digits = (count: number): string => random.text(count, count, [...'0123456789']);
  switch (random.int(0, 5)) {
    case 0:
      return digits(random.int(8, 12));
    case 1:
      return `pin${digits(random.int(4, 8))}`;
    case 2:
      return random.list(5, 7, () => random.pick(SECRET_WORDS)).join('-');
    case 3:
      return `${random.pick(SECRET_WORDS).toUpperCase()}${digits(2)}${random.pick(SECRET_WORDS).toUpperCase()}${digits(2)}`;
    case 4:
      return `${random.pick(SECRET_WORDS)}${digits(random.int(2, 4))}`;
    default:
      return `${random.text(6, 12, [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'])}${digits(3)}`;
  }
}

/**
 * The ways that a secret is put into a line that is made to look like the line of a failure that a window writes: as a name, as a field of any kind, as a place, with other fields, with other
 * separators and with a letter that is not Latin. A line that has the secret by itself is no failure, and is not one of them.
 */
export const FAILURE_PLANTINGS: readonly ((secret: string, random: Random) => string)[] = [
  (s) => `${s}Error`,
  (s) => `${s}Exception`,
  (s) => `${s} (ENOENT)`,
  (s) => `Error (${s})`,
  (s) => `Error (${s.toUpperCase()})`,
  (s) => `Error (${s.toLowerCase()})`,
  (s) => `Error (status ${s})`,
  (s) => `Error (kind ${s})`,
  (s) => `Error (reason ${s})`,
  (s) => `Error (ENOENT, ${s})`,
  (s) => `Error (${s}, ENOENT)`,
  (s) => `Error (ENOENT,${s})`,
  (s) => `Error (${s}, ${s})`,
  (s) => `TypeError (kind denied, ${s}, status 404)`,
  (s) => `MicError (kind ${s}, reason ${s})`,
  (s) => `Error | at ${s}`,
  (s) => `Error | at run (C:\\Users\\${s}\\a.js:1:2)`,
  (s) => `Error (${s}) | at run (app://assistant/index.js:1:2)`,
  (s) => `Error (ENOENT) | at ${s} | at go (a.js:3:4)`,
  (s) => `Еrror (${s})`,
  (s) => `Error  (${s})`,
  (s, random) =>
    `${random.pick(['Error', 'TypeError', 'NotAllowedError'])} (${random.pick(['EACCES', '404', '12'])}, ${s})`,
];
