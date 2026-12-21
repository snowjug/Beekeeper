/**
 * Whether the Hindi or Hinglish words that the commands read as a stop end what is going on, as what is said to the question of a task must, to be the stop of the user and not the answer. The
 * commands read more than the words that end things as a stop: the rule of the stop takes any words that are made of the words that stand beside one ("जाओ", "अभी", "मुझे"), and of the words for
 * "off" ("बंद", "off"), which are an answer to a question ("on or off?") as often as a stop. These are the commands' to run when they are said by themselves, and are no stop for the question of a task: it
 * is answered with them. What ends what is going on is a word for stop, for cancel, for "be quiet" and for "never mind", and "close", "quit", "exit" and "kill" (`OFF=exit` in the vocabulary); the words
 * that stand beside them make no difference. English is read by the stop command's own words alone, and has no such words.
 */
import { detectLocale } from './detect';
import { Utterance } from './utterance';

/** The words of the vocabulary that end what is going on by themselves. */
const ENDINGS = ['STOPW', 'QUIET', 'CANCEL', 'NEVERMIND'] as const;

export function endsWhatIsGoingOn(text: string): boolean {
  if (detectLocale(text) === 'en') return true;
  try {
    const utterance = Utterance.from(text);
    return (
      utterance.has(...ENDINGS) ||
      utterance.toks.some((token) => token.sym === 'OFF' && token.payload === 'exit')
    );
  } catch {
    // A stop is never taken for an answer on a guess.
    return true;
  }
}
