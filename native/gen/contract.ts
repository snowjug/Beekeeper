/**
 * What the Rust app takes from the TypeScript so that the two cannot drift: who may call which channel, what each window is
 * given of the settings, and the settings' defaults. Written to JSON by generate.mjs; the native CI checks it is current.
 */
import { z } from 'zod';
import modelManifest from '../../src/shared/model-manifest.json';
import { allCommands, createCommandEngine } from '../../src/main/commands';
import { decideLaunch } from '../../src/main/commands/apps-web/open-app';
import { KNOWN_SITES } from '../../src/main/commands/apps-web/sites';
import { calculateCommand } from '../../src/main/commands/info/calculate';
import { convertCommand } from '../../src/main/commands/info/convert';
import { keepsSaid } from '../../src/main/commands/lib/thisPc';
import { timeZonesByName } from '../../src/main/commands/lib/timezones';
import { UNITS } from '../../src/main/commands/lib/units';
import type { AnyCommandModule, RunContext } from '../../src/main/commands/types';
import { kindOfCommand } from '../../src/main/hive/tools/effects';
import { lockedSettings } from '../../src/main/services/settingsStore';
import { APP_ALIASES, normalizeAppName } from '../../src/main/system/appAliases';
import { isNoiseName, mergeApps } from '../../src/main/system/appIndex';
import { rankApps } from '../../src/main/system/appRanking';
import { builtinApps, presentBuiltinApps } from '../../src/main/system/builtinApps';
import {
  matchProcesses,
  NO_FORCE_PROCESSES,
  PROTECTED_PROCESSES,
} from '../../src/main/system/processes';
import type { InstalledApp } from '../../src/main/system/types';
import { ACTION_CATALOG } from '../../src/shared/guardian/actions';
import { BUILTIN_BLOCKED_APPS } from '../../src/shared/guardian/policy';
import phrases from './command-phrases.json';
import keepsPhrases from './keeps-phrases.json';
import { APP_CASE_APPS, APP_CASE_NAMES, APP_CASE_QUERIES } from './app-cases';
import { PROCESS_CASE_QUERIES, PROCESS_CASE_WINDOWS } from './process-cases';
import { CALC_SENTENCES, CALC_SOURCES, CONVERSIONS } from './calc-cases';
import { EVENT_CHANNELS, INVOKE_CHANNELS, keepsBacklog } from '../../src/shared/ipc/channels';
import { ACCENT_PRESETS } from '../../src/shared/appearance/accent';
import { HTTP_STATUSES, WINDOW_CODES, WINDOW_NAMES, WINDOW_WORDS } from '../../src/shared/failure';
import { parseStoredSettings, SettingsSchema } from '../../src/shared/settings';
import { KEYS_SAVED, SETTINGS_FIELDS } from '../../src/shared/settingsViews';
import {
  ASSISTANT_BAR_WIDTH,
  ASSISTANT_BOTTOM_MARGIN,
  ASSISTANT_MAX_HEIGHT,
  ASSISTANT_WINDOW_PADDING,
} from '../../src/shared/windows';
import { STORED_SETTINGS } from './stored-settings';

/**
 * The settings' schema, with what JSON Schema leaves out of zod: trims (made before the other checks), `/i`, `.catch`,
 * and the defaults that zod drops for a schema with a transform in it.
 */
const settingsSchema = z.toJSONSchema(SettingsSchema, {
  io: 'input',
  unrepresentable: 'any',
  override: ({ zodSchema, jsonSchema }) => {
    const marks = jsonSchema as Record<string, unknown>;
    const inner = zodSchema._zod.def as {
      type: string;
      catchValue?: (context: never) => unknown;
      defaultValue?: unknown;
    };
    if (inner.type === 'catch') marks['x-catch'] = inner.catchValue?.({} as never);
    if (inner.type === 'default') marks['default'] ??= inner.defaultValue;
    for (const check of zodSchema._zod.def.checks ?? []) {
      const def = check._zod.def as { tx?: (text: string) => unknown; pattern?: RegExp };
      if (def.tx?.(' x ') === 'x') marks['x-trim'] = true;
      if (def.pattern?.flags.includes('i')) marks['x-ignore-case'] = true;
    }
  },
});

/** What the app reads from each stored file: the sections that differ from the defaults. */
function settingsCases(): unknown[] {
  const defaults: Record<string, unknown> = SettingsSchema.parse({});
  return STORED_SETTINGS.map((stored) => {
    const read: Record<string, unknown> = parseStoredSettings(stored);
    const changed = Object.entries(read).filter(
      ([section, value]) => JSON.stringify(value) !== JSON.stringify(defaults[section]),
    );
    return { stored, read: Object.fromEntries(changed) };
  });
}

/** 2026-06-15 10:30 UTC, a Monday: the command cases are read then, in UTC (generate.mjs sets TZ). */
const NOW = Date.UTC(2026, 5, 15, 10, 30);

/** What the engine reads of each sentence, typed and (where that differs) heard, as [text, typed, heard?]. */
function commandCases(): unknown {
  const engine = createCommandEngine({ modules: allCommands });
  const sentences = [
    ...new Set([...allCommands.flatMap((command) => command.examples), ...phrases]),
  ].sort();
  const read = (text: string, heard: boolean): unknown => {
    const intent = engine.parse(text, { now: new Date(NOW), turns: [], heard });
    if (intent === null) return null;
    const { id } = intent.command;
    // Whether Guardian's read-only mode refuses it (`readOnlyRefusal`).
    const kind = kindOfCommand(id, intent.slots);
    const changes = !(
      kind === 'none' ||
      (kind !== null && ACTION_CATALOG[kind].risk === 'observe')
    );
    return [id, intent.slots, changes];
  };
  return {
    now: NOW,
    cases: sentences.map((text) => {
      const typed = read(text, false);
      const heard = read(text, true);
      return JSON.stringify(typed) === JSON.stringify(heard) ? [text, typed] : [text, typed, heard];
    }),
  };
}

/** Whether a request stays on this PC (`keepsSaid`), as the engine and the fallback read it. */
function keepsCases(): unknown[] {
  return keepsPhrases.map((phrase) => [phrase, keepsSaid(phrase)]);
}

/** The Windows built-ins: those that Windows lets a person take away are not listed where it has none of them. */
const present = await presentBuiltinApps({ exists: () => Promise.resolve(false) }, {});
const builtins = builtinApps().map(({ name, target }) => ({
  name,
  target,
  ...(present.some((app) => app.name === name) ? {} : { removable: true }),
}));

/** How a name finds an app, among the apps of a made-up PC: the ranking and what opening it comes to. */
function appCases(): unknown {
  const installed = mergeApps(
    builtinApps(),
    ...(['shortcut', 'uwp'] as const).map((kind) =>
      APP_CASE_APPS[kind].map(([name, target]): InstalledApp => ({
        name,
        key: normalizeAppName(name),
        kind,
        target,
      })),
    ),
  );
  return {
    apps: installed.map(({ name, kind, target, twin }) => [name, kind, target, twin === true]),
    keys: APP_CASE_NAMES.map((name) => [name, normalizeAppName(name), isNoiseName(name)]),
    queries: APP_CASE_QUERIES.map((query) => {
      const matches = rankApps(query, installed, 5);
      const decision = decideLaunch(query, matches);
      const chosen =
        decision.kind === 'launch'
          ? decision.match.app.key
          : decision.kind === 'site'
            ? decision.site.title
            : decision.kind === 'choose'
              ? decision.choices.map((match) => match.app.key)
              : null;
      return [query, matches.map((m) => [m.app.key, m.score]), decision.kind, chosen];
    }),
  };
}

/** Which running programs a name means, among the windows of a made-up PC. */
function processCases(): unknown {
  const windows = PROCESS_CASE_WINDOWS.map(([pid, name, title]) => ({ pid, name, title }));
  return {
    windows,
    queries: PROCESS_CASE_QUERIES.map((query) => {
      const { matches, protectedName } = matchProcesses(query, windows, 4242);
      return [query, matches.map((m) => m.pid), protectedName];
    }),
  };
}

/** What calculate and convert answer: their cards and words, to sentences and to slots given as they are. */
async function calcCases(): Promise<unknown> {
  const engine = createCommandEngine({ modules: allCommands });
  const context = { now: new Date(NOW), newId: () => 'id' } as RunContext;
  const answer = async (id: string, slots: unknown): Promise<unknown[]> => {
    const command: AnyCommandModule = id === 'calculate' ? calculateCommand : convertCommand;
    const { cards, speech } = await command.run(slots, context);
    return [id, slots, cards, speech];
  };
  // [command, slots] and, for calculate and convert, their cards and speech.
  const read = async (text: string, heard: boolean): Promise<unknown> => {
    const intent = engine.parse(text, { now: new Date(NOW), turns: [], heard });
    if (intent === null) return null;
    const { id } = intent.command;
    return id === 'calculate' || id === 'convert' ? answer(id, intent.slots) : [id, intent.slots];
  };
  return {
    now: NOW,
    sentences: await Promise.all(
      CALC_SENTENCES.map(async (text) => {
        const typed = await read(text, false);
        const heard = await read(text, true);
        return JSON.stringify(typed) === JSON.stringify(heard)
          ? [text, typed]
          : [text, typed, heard];
      }),
    ),
    slots: await Promise.all([
      ...CALC_SOURCES.map((source) => answer('calculate', { source })),
      // The value as text: not every long JSON number is read back to the last bit.
      ...CONVERSIONS.map(async ([value, from, to]) => {
        const [id, , cards, speech] = await answer('convert', { value, from, to });
        return [id, { value: String(value), from, to }, cards, speech];
      }),
    ]),
  };
}

export default {
  channels: {
    invoke: INVOKE_CHANNELS,
    events: Object.fromEntries(
      Object.entries(EVENT_CHANNELS).map(([channel, roles]) => [
        channel,
        { roles, backlog: keepsBacklog(channel) },
      ]),
    ),
  },
  'settings-views': { fields: SETTINGS_FIELDS, keysSaved: KEYS_SAVED },
  'settings-defaults': SettingsSchema.parse({}),
  // What stands for a settings file that another program holds.
  'settings-locked': lockedSettings(),
  'settings-schema': settingsSchema,
  'settings-cases': settingsCases(),
  // The words that a page may write into the log (failureFromWindow).
  failure: {
    names: [...WINDOW_NAMES],
    codes: [...WINDOW_CODES],
    statuses: [...HTTP_STATUSES],
    words: [...WINDOW_WORDS],
  },
  // The speech model of the wake word, which the Electron app downloads.
  'wake-model': modelManifest,
  'command-registry': allCommands.map(({ id, number, priority = 0, sendsWords = false }) => ({
    id,
    number,
    priority,
    sendsWords,
  })),
  'command-cases': commandCases(),
  'keeps-cases': keepsCases(),
  // The places that "what time is it in ..." knows.
  'time-zones': timeZonesByName(),
  'app-aliases': APP_ALIASES,
  'known-sites': KNOWN_SITES,
  'builtin-apps': builtins,
  'app-cases': appCases(),
  processes: {
    protected: [...PROTECTED_PROCESSES],
    noForce: [...NO_FORCE_PROCESSES],
    blocked: [...BUILTIN_BLOCKED_APPS],
  },
  'process-cases': processCases(),
  // The units of convert, which the Rust app reads from here.
  units: UNITS,
  'calc-cases': await calcCases(),
  appearance: {
    accents: Object.fromEntries(Object.entries(ACCENT_PRESETS).map(([id, a]) => [id, a.hex])),
    assistant: {
      width: ASSISTANT_BAR_WIDTH,
      padding: ASSISTANT_WINDOW_PADDING,
      maxHeight: ASSISTANT_MAX_HEIGHT,
      bottomMargin: ASSISTANT_BOTTOM_MARGIN,
    },
  },
};
