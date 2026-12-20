/**
 * What is, and what is not, a complete request to stop. One list for the two sides that must agree on it: the stop command of the main
 * process (which takes these) and the assistant bar (which must not keep them for itself as the answer to a question of a task).
 */

/** Every word that the stop command takes, bare and with each of the words that it takes after it. */
const WORDS = [
  'stop',
  'cancel',
  'never mind',
  'nevermind',
  'nvm',
  'forget it',
  'forget that',
  'forget about it',
  'be quiet',
  'quiet',
  'silence',
  'hush',
  'shush',
  'enough',
  "that's all",
  'thats all',
  "that's enough",
  'that will be all',
  "that'll be all",
  'thatll be all',
  'dismiss',
  'close',
] as const;

const AFTER = [
  'that',
  'it',
  'this',
  'now',
  'listening',
  'talking',
  'speaking',
  'everything',
] as const;

/** What a recognizer or a keyboard adds to the same words, which does not change what they are. */
const DRESSED = [
  'Stop.',
  'STOP',
  'Stop!',
  'Stop?',
  '  stop  ',
  'stop...',
  'Never mind.',
  'Never Mind!',
  'Cancel!',
  "That's all.",
  'That\u2019s all.',
  'Be quiet!',
  'Quiet.',
  'Enough.',
  'Hey Beekeeper, stop.',
  'Hey Beekeeper, stop please',
  'Okay, never mind!',
  'OK Beekeeper, cancel',
  'beekeeper stop',
  'please stop',
  'stop please',
  'can you stop',
  'stop right now',
  'stop talking.',
  'Cancel that.',
  'Close that!',
  'quiet please',
] as const;

export const STOPS: readonly string[] = [
  ...WORDS,
  ...WORDS.flatMap((word) => AFTER.map((after) => `${word} ${after}`)),
  ...DRESSED,
];

/** Words that begin like a stop, or hold one, and are a request of their own: they are not the stop. */
export const NOT_STOPS: readonly string[] = [
  'stop the timer',
  'stop the music',
  'Stop the music.',
  'stop at the second one',
  'stop playing',
  'stop recording',
  'stopwatch',
  "don't stop",
  'do not stop',
  'stop and go',
  'stop stop',
  'cancel my timer',
  'cancel the reminder',
  'cancel the booking',
  'cancel all timers',
  'close notepad',
  'close the window',
  'close this window',
  'dismiss the notification',
  "that's all folks",
  'never mind the weather',
  'forget it all',
  'quietly',
  'enough already',
  'Chrome',
  'yes',
  'priya at example dot com',
  'what time is it',
  '',
  '   ',
  '.',
];
