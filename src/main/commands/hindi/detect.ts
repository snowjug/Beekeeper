/** Tells Hindi / Hinglish from English before any work is done on an utterance. */
import { HINGLISH_MARKERS } from '@shared/assistant/hinglish';
import { hasDevanagari } from './script';

const MARKERS: ReadonlySet<string> = new Set(HINGLISH_MARKERS);

const LATIN_WORD = /[a-z]+(?:['\u2019-][a-z]+)*/g;

/** 'hi' for Devanagari text and for Latin text with a romanised Hindi word (`HINGLISH_MARKERS`), otherwise 'en'. */
export function detectLocale(text: string): 'en' | 'hi' {
  if (hasDevanagari(text)) return 'hi';
  const words = text.toLowerCase().match(LATIN_WORD);
  if (words === null) return 'en';
  return words.some((word) => MARKERS.has(word)) ? 'hi' : 'en';
}
