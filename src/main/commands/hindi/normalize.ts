import { normalizeInput } from '@shared/assistant/normalize';
import { findDuration } from '../timeparse';
import { detectLocale } from './detect';
import { glossUtterance } from './gloss';
import { translate } from './rules';
import type { NormalizedUtterance } from './types';
import { Utterance } from './utterance';

/** Commands are short: a longer utterance is a question or a dictation for the AI, not worth rewriting. */
const MAX_COMMAND_LENGTH = 400;

/** A text in double quotes, straight or curly. */
const QUOTED = /["\u201c\u201d]([^"\u201c\u201d]+)["\u201c\u201d]/g;
/** What stands for a quoted text while the rest is rewritten: a free word of its own length, which no rule knows. */
const STAND_IN = /qzq(x*)z/g;

function unchanged(text: string, locale: NormalizedUtterance['locale']): NormalizedUtterance {
  return { text, locale, changed: false, original: text };
}

function rewrite(text: string): NormalizedUtterance {
  const locale = detectLocale(text);
  if (locale === 'en' || text.length > MAX_COMMAND_LENGTH) return unchanged(text, locale);
  try {
    const utterance = Utterance.from(text);
    const english = translate(utterance)?.english ?? glossUtterance(utterance);
    if (english === null || english === text) return unchanged(text, 'hi');
    return { text: english, locale: 'hi', changed: true, original: text };
  } catch {
    return unchanged(text, 'hi');
  }
}

/** Whether the words say how long, or when: "5 minutes", "पाँच मिनट", "7 बजे". */
function saysWhen(text: string): boolean {
  return (
    findDuration(normalizeInput(text).tokens) !== null || Utterance.from(text).has('DUR', 'CLK')
  );
}

/**
 * Understands Hindi and Hinglish: rewrites an utterance such as "5 मिनट का टाइमर लगाओ" or
 * "volume badha do" into the English command form the matchers know ("set a timer for 5
 * minutes", "volume up"). English input is returned untouched. When the words say how long or when
 * outside their quotes, what is in the quotes is a name (of a timer): it is neither read as the time
 * nor translated.
 */
export function normalizeUtterance(text: string): NormalizedUtterance {
  const outside = text.replace(QUOTED, ' ');
  if (outside === text || text.length > MAX_COMMAND_LENGTH || !saysWhen(outside)) {
    return rewrite(text);
  }
  const names: string[] = [];
  const masked = text.replace(QUOTED, (_quoted, name: string) => {
    names.push(name);
    return ` qzq${'x'.repeat(names.length - 1)}z `;
  });
  const read = rewrite(masked);
  if (!read.changed) return unchanged(text, read.locale);
  const english = read.text.replace(STAND_IN, (_word, x: string) => names[x.length] ?? '');
  return { ...read, text: english, original: text };
}
