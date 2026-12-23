/**
 * The translation in place of what Circle selected (VI-01): the languages it goes into, the limits of what is sent, and
 * what comes back. The text is what the offline OCR read, which is English.
 */

export const TRANSLATE_CODES = [
  'en',
  'hi',
  'es',
  'fr',
  'de',
  'pt',
  'it',
  'ja',
  'zh',
  'ko',
  'ar',
  'ru',
  'bn',
  'ta',
  'te',
  'mr',
  'gu',
  'ur',
] as const;

export type TranslateCode = (typeof TRANSLATE_CODES)[number];

/** `name` is what the model is asked for, `own` how the language calls itself. */
export const TRANSLATE_LANGUAGES: Readonly<Record<TranslateCode, { name: string; own: string }>> = {
  en: { name: 'English', own: 'English' },
  hi: { name: 'Hindi', own: 'हिन्दी' },
  es: { name: 'Spanish', own: 'Español' },
  fr: { name: 'French', own: 'Français' },
  de: { name: 'German', own: 'Deutsch' },
  pt: { name: 'Portuguese', own: 'Português' },
  it: { name: 'Italian', own: 'Italiano' },
  ja: { name: 'Japanese', own: '日本語' },
  zh: { name: 'Chinese (Simplified)', own: '中文' },
  ko: { name: 'Korean', own: '한국어' },
  ar: { name: 'Arabic', own: 'العربية' },
  ru: { name: 'Russian', own: 'Русский' },
  bn: { name: 'Bengali', own: 'বাংলা' },
  ta: { name: 'Tamil', own: 'தமிழ்' },
  te: { name: 'Telugu', own: 'తెలుగు' },
  mr: { name: 'Marathi', own: 'मराठी' },
  gu: { name: 'Gujarati', own: 'ગુજરાતી' },
  ur: { name: 'Urdu', own: 'اردو' },
};

/** What one translation is sent at most: a larger selection is refused, never cut. */
export const TRANSLATE_LIMITS = { segments: 60, segmentChars: 1000, totalChars: 4000 } as const;

/** Whether pieces of text are within what one translation takes. */
export function withinTranslateLimits(pieces: readonly string[]): boolean {
  return (
    pieces.length <= TRANSLATE_LIMITS.segments &&
    pieces.every((text) => text.length <= TRANSLATE_LIMITS.segmentChars) &&
    pieces.reduce((sum, text) => sum + text.length, 0) <= TRANSLATE_LIMITS.totalChars
  );
}

/** Which model would translate, and whether it runs on this PC. */
export interface Translator {
  model: string;
  local: boolean;
}

export type CircleTranslateResult =
  | (Translator & {
      ok: true;
      /** One for each piece that was given, in the same order; null keeps the text as it is. */
      translations: Array<string | null>;
      /** Another model took over from the one that was to translate. */
      notice?: string;
      /** The reply ran out of room: some pieces may be missing. */
      cut: boolean;
      /** Pieces that look like they hold a password, a key or a card number: they were not sent. */
      held: number;
    })
  | { ok: false; message: string };
