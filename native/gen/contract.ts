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
import { analyzeAudio } from '../../src/main/dictation/audio';
import { postProcess } from '../../src/main/dictation/postProcess';
import { keepsSaid } from '../../src/main/commands/lib/thisPc';
import { timeZonesByName } from '../../src/main/commands/lib/timezones';
import { BROWSERS, TERMINALS } from '../../src/shared/hive/tools/clipboard/transfer';
import { UNITS } from '../../src/main/commands/lib/units';
import type { AnyCommandModule, RunContext } from '../../src/main/commands/types';
import { kindOfCommand } from '../../src/main/hive/tools/effects';
import { lockedSettings } from '../../src/main/services/settingsStore';
import { splitForWhisper, trimSilence } from '../../src/main/speech/audio';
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
import { BUILTIN_BLOCKED_APPS, isOffLimits } from '../../src/shared/guardian/policy';
import { asMatched, LETTER_FORMS } from '../../src/shared/guardian/text';
import { programsOf } from '../../src/main/system/appPrograms';
import { GUARD_RULES, GUARD_WINDOWS, MATCHED_TEXTS, RULE_NAMES } from './guardian-cases';
import phrases from './command-phrases.json';
import keepsPhrases from './keeps-phrases.json';
import { APP_CASE_APPS, APP_CASE_NAMES, APP_CASE_QUERIES } from './app-cases';
import { PROCESS_CASE_QUERIES, PROCESS_CASE_WINDOWS } from './process-cases';
import { CALC_SENTENCES, CALC_SOURCES, CONVERSIONS } from './calc-cases';
import { DICTATION_SENTENCES } from './dictation-cases';
import { EVENT_CHANNELS, INVOKE_CHANNELS, keepsBacklog } from '../../src/shared/ipc/channels';
import { ACCENT_PRESETS } from '../../src/shared/appearance/accent';
import { HTTP_STATUSES, WINDOW_CODES, WINDOW_NAMES, WINDOW_WORDS } from '../../src/shared/failure';
import { parseStoredSettings, SettingsSchema } from '../../src/shared/settings';
import { KEYS_SAVED, SETTINGS_FIELDS } from '../../src/shared/settingsViews';
import { MAX_TRANSCRIBE_SECONDS } from '../../src/shared/ipc/areas/speech.contract';
import { SPEECH_PACK_IDS, SPEECH_PACKS } from '../../src/shared/speech/packs';
import { detectLanguage } from '../../src/shared/speech/text';
import { NATURAL_VOICES } from '../../src/shared/speech/voices';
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

/** Audio described by its stretches, `[seconds, amplitude]`, its samples alternating in sign, so the data stays small. */
function signal(stretches: [number, number][], rate: number): Float32Array {
  const samples: number[] = [];
  for (const [seconds, level] of stretches) {
    for (let n = Math.round(seconds * rate); n > 0; n -= 1) {
      samples.push(samples.length % 2 === 0 ? level : -level);
    }
  }
  return Float32Array.from(samples);
}

/** How the speech engine cuts and trims audio, and which language it takes a sentence for. */
function speechCases(): unknown {
  const long: [number, number][][] = [
    [[20, 0.3]],
    [
      [25, 0.3],
      [0.3, 0.001],
      [10, 0.3],
    ],
    [
      [23, 0.3],
      [0.2, 0.0005],
      [3, 0.2],
      [0.5, 0.01],
      [20, 0.3],
      [1, 0.001],
      [13, 0.3],
    ],
    // No quiet point: cut at the quietest of equals, which is the first.
    [[59, 0.3]],
  ];
  const quiet: [number, [number, number][]][] = [
    [
      44_100,
      [
        [0.5, 0.001],
        [1, 0.2],
        [0.7, 0.002],
      ],
    ],
    [16_000, [[1, 0]]],
    [16_000, [[0.02, 0.5]]],
    [
      24_000,
      [
        [0.01, 0.0041],
        [0.3, 0.0039],
        [0.01, 0.0041],
        [0.5, 0],
      ],
    ],
  ];
  return {
    split: long.map((stretches) => ({
      stretches,
      lengths: splitForWhisper(signal(stretches, 16_000)).map((chunk) => chunk.length),
    })),
    trim: quiet.map(([rate, stretches]) => {
      const kept = trimSilence(signal(stretches, rate), rate);
      return { rate, stretches, from: kept.byteOffset / 4, length: kept.length };
    }),
    languages: [
      'turn off the lights',
      'आज मौसम कैसा है',
      'आज का weather',
      'play कोई अच्छा song on youtube please',
      '१२३ 456',
      'ok। ।',
      '',
      'Über café',
    ].map((text) => [text, detectLanguage(text)]),
  };
}

/** What dictation makes of what Whisper heard, and of a recording. */
function dictationCases(): unknown {
  const clips = {
    loud: { durationMs: 3000, voicedMs: 2000, peakRms: 0.2 },
    short: { durationMs: 500, voicedMs: 200, peakRms: 0.2 },
    faint: { durationMs: 3000, voicedMs: 2000, peakRms: 0.001 },
  };
  const recordings: [number, number][][] = [
    [],
    [[1, 0]],
    [
      [1, 0.002],
      [0.6, 0.2],
      [0.3, 0.002],
      [0.4, 0.05],
    ],
    [
      [0.5, 0.008],
      [0.5, 0.02],
      [0.5, 0.03],
      [0.005, 0.5],
    ],
    [[0.03, 0.1]],
  ];
  return {
    clips,
    text: DICTATION_SENTENCES.map((raw) => [
      raw,
      postProcess(raw, { spokenPunctuation: true }),
      postProcess(raw, { spokenPunctuation: false }),
      ...Object.values(clips).map((audio) => postProcess(raw, { spokenPunctuation: true, audio })),
    ]),
    audio: recordings.map((stretches) => ({
      stretches,
      facts: analyzeAudio(signal(stretches, 16_000)),
    })),
  };
}

/** What the guardian's "never" rules are matched as, and which windows they hold for. */
function guardianCases(): unknown {
  const rules = GUARD_RULES.map((rule) => ({ ...rule }));
  return {
    matched: MATCHED_TEXTS.map((text) => [text, asMatched(text).toLowerCase()]),
    programs: RULE_NAMES.map((name) => [name, [...programsOf(name)].sort()]),
    rules,
    windows: GUARD_WINDOWS.map(([app, title, cut = false]) => [
      app,
      title,
      cut,
      isOffLimits({ appRules: rules }, { app, title, titleCut: cut }, programsOf),
    ]),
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
  // The speech packs (what each needs on disk), the natural voices and the longest recording taken.
  speech: {
    packs: Object.fromEntries(
      SPEECH_PACK_IDS.map((id) => {
        const spec = SPEECH_PACKS[id];
        const files = spec.archive
          ? Object.entries(spec.archive.files).map(([name, bytes]) => ({ name, bytes }))
          : (spec.files ?? []).map(({ name, bytes }) => ({ name, bytes }));
        return [id, files];
      }),
    ),
    voices: NATURAL_VOICES.map(({ id, sid }) => ({ id, sid })),
    maxTranscribeSeconds: MAX_TRANSCRIBE_SECONDS,
  },
  'speech-cases': speechCases(),
  'dictation-cases': dictationCases(),
  // The letters that are matched as the letters they are forms of (asMatched), and the "never" rules' cases.
  'letter-forms': LETTER_FORMS,
  'guardian-cases': guardianCases(),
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
    // `HOLDS_MANY` of processes.ts, which it does not export.
    holdsMany: [...TERMINALS, ...BROWSERS, 'openconsole', 'explorer'],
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
