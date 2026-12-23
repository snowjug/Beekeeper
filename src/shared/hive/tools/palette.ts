/**
 * The command palette (TO-01): what the bar lists while the person types, and what running a row may answer. The main process matches the words; the words of the pages of
 * Settings are here so that the tests can hold them against the window that they name.
 */
import type { SETTINGS_PAGES } from '../../ipc/schemas';

export type PaletteSettingsPage = (typeof SETTINGS_PAGES)[number];

/**
 * The quick rows (commands, pages of Settings, workspaces) and the slow ones (apps, files) are asked for apart, so that nothing waits for a disk. `apps` alone is asked once more when
 * the slow rows came before every app was listed.
 */
export type PalettePart = 'quick' | 'slow' | 'apps';

export type PaletteItem =
  /** A command: its example is put in the field for the person to finish, and is never run by itself. */
  | { id: string; kind: 'command'; title: string; example: string }
  | { id: string; kind: 'settings'; title: string; page: PaletteSettingsPage }
  /** A workspace or an app: the words are submitted as if they had been typed. */
  | { id: string; kind: 'workspace' | 'app'; title: string; text: string }
  /** A file that a search found: `ref` names it to the main process, which alone holds its path. */
  | {
      id: string;
      kind: 'file';
      title: string;
      folder: string;
      ref: string;
      action: 'open' | 'reveal';
    };

export interface PaletteAnswer {
  items: PaletteItem[];
  /** Some apps were not listed yet when the slow rows were made: the bar asks for the `apps` once more a little later. */
  again?: true;
}

export type PaletteOpenResult =
  { ok: true } | { ok: false; why: 'off' | 'denied' | 'read-only' | 'gone' | 'failed' };

export const PALETTE_MIN_CHARS = 2;
/** Longer is a sentence for the assistant, not a name to look up. */
export const PALETTE_MAX_CHARS = 100;
/** Apps and files are looked for only from this many characters, and not for a sentence. */
export const PALETTE_SLOW_MIN_CHARS = 3;
export const PALETTE_SLOW_MAX_WORDS = 4;

export function paletteTakes(text: string): boolean {
  const asked = text.trim();
  return asked.length >= PALETTE_MIN_CHARS && asked.length <= PALETTE_MAX_CHARS;
}

export function paletteSlowTakes(text: string): boolean {
  const asked = text.trim();
  return (
    paletteTakes(asked) &&
    asked.length >= PALETTE_SLOW_MIN_CHARS &&
    !asked.includes('?') &&
    asked.split(/\s+/).length <= PALETTE_SLOW_MAX_WORDS
  );
}

/** The pages of Settings by the name in their navigation, and more words that find them. */
export const PALETTE_PAGES: Readonly<
  Record<PaletteSettingsPage, { title: string; words: string }>
> = {
  dashboard: { title: 'Dashboard', words: 'overview home status' },
  general: { title: 'General', words: 'startup appearance accent color theme weather location' },
  voice: { title: 'Voice', words: 'language speech recognition microphone wake word speak' },
  hotkeys: { title: 'Hotkeys', words: 'shortcuts keyboard keys' },
  circle: { title: 'Circle to Search', words: 'screen scribble lens' },
  capture: { title: 'Capture Studio', words: 'screenshot markup annotate pin share' },
  dictation: { title: 'Dictation', words: 'dictate typing voice type' },
  tools: {
    title: 'Tools',
    words: 'files search clipboard windows focus workspaces organize duplicates summarize palette',
  },
  ai: { title: 'AI', words: 'models providers ollama openai azure api keys cloud' },
  memory: { title: 'Memory', words: 'remember forget facts learn suggestions' },
  workflows: { title: 'Workflows', words: 'steps automation routines' },
  hive: { title: 'Hive', words: 'bees tasks agents' },
  privacy: { title: 'Privacy', words: 'history private data network delete' },
  doctor: { title: 'Doctor', words: 'pc slow diagnose fix performance health' },
  guardian: { title: 'Guardian', words: 'permissions autonomy allow deny read only audit apps' },
  updates: { title: 'Updates', words: 'update version' },
  about: { title: 'About', words: 'version licenses links' },
};
