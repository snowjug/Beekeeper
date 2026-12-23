import { z } from 'zod';
import {
  ACCENT_CHOICES,
  DEFAULT_ACCENT,
  DEFAULT_CUSTOM_ACCENT,
  HEX_COLOUR,
  normalizeHex,
} from './appearance/accent';
import { aiModelsShape } from './ai/settings';
import { safeBaseUrl } from './ai/providers';
import { aiStyleShape } from './ai/style';
import { TRANSLATE_CODES } from './circle/translate';
import { recoverBees } from './hive/agents/custom';
import { aiAgentShape, TestCommandSchema } from './hive/settings';
import { DoctorSchema } from './hive/doctor/settings';
import { recoverDownloadRules } from './hive/tools/downloadRules';
import { ToolsSchema } from './hive/tools/settings';
import { DEFAULT_HOTKEYS } from './constants';
import { AppRuleSchema, GuardianSchema, MAX_APP_RULES } from './guardian/policy';
import { parseAccelerator } from './hotkeys';
import { DEFAULT_NATURAL_VOICE, NATURAL_VOICE_IDS } from './speech/voices';

const accelerator = z.string().refine((value) => parseAccelerator(value) !== null, {
  message: 'Invalid keyboard shortcut',
});

/**
 * An address the Azure key may be sent to: https, and the same rules as for any model's address (no user name, query
 * or fragment: with a user name the host is the part after the "@", which is not the one that was typed first).
 */
const httpsUrlOrEmpty = z
  .string()
  .trim()
  .max(300)
  .refine((value) => {
    if (value === '') return true;
    return safeBaseUrl(value)?.startsWith('https://') === true;
  }, 'Must be an https:// address, without a user name, query or fragment');

export const GeneralSchema = z.object({
  startWithWindows: z.boolean().default(false),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  /** The accent colour of the interface (UX-17): a colour of the palette, or `custom` for the one that is in `accentCustom`. */
  accent: z.enum(ACCENT_CHOICES).default(DEFAULT_ACCENT),
  /** The colour that the user typed, as six lower-case hex digits after a number sign. It is the accent only when `accent` is `custom`. */
  accentCustom: z.string().regex(HEX_COLOUR).default(DEFAULT_CUSTOM_ACCENT),
  language: z.literal('en-US').default('en-US'),
  units: z.enum(['metric', 'imperial']).default('metric'),
  weatherLocation: z
    .object({
      mode: z.enum(['auto', 'manual']).default('auto'),
      city: z.string().trim().max(80).default(''),
    })
    .default({ mode: 'auto', city: '' }),
});

export const VOICE_LANGUAGES = ['auto', 'en', 'hi'] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

export const VoiceSchema = z.object({
  /** Whether Beekeeper may open the microphone at all (GU-01): the wake word, push to talk, dictation and the microphone tests. On, as it always was. Switched in Settings > Guardian. */
  microphoneAllowed: z.boolean().default(true),
  micDeviceId: z.string().max(300).default('default'),
  ttsEnabled: z.boolean().default(true),
  ttsVoiceUri: z.string().max(300).default(''),
  ttsRate: z.number().min(0.5).max(2).default(1),
  pushToTalk: z.boolean().default(false),
  wakeWord: z.boolean().default(false),
  /**
   * The phrase that wakes Beekeeper when the wake word is on; empty is the built-in "hey beekeeper". Two to four words of
   * letters (see `normalizePhrase` in shared/wake/phrase.ts, which decides). It is only a phrase: choosing one never turns
   * the wake word on. A phrase that is not valid is kept as it is and not listened for, and the wake word says so.
   */
  wakePhrase: z.string().trim().max(80).default(''),
  wakeWordPauseOnBatterySaver: z.boolean().default(true),
  /**
   * In a voice conversation, a voice over the answer that is being said cuts it. Off until the user turns it on: the microphone
   * is open while Beekeeper speaks, and it can only tell a voice from the answer that comes back to it with the natural voice
   * (which gives the sound that is played), so it does nothing with another voice.
   */
  bargeIn: z.boolean().default(false),
  earcons: z.boolean().default(true),
  /**
   * A live conversation (LV-02): the microphone's sound streams to the service that is chosen while its answer streams back.
   * Off until the user turns it on; Beekeeper keeps none of it.
   */
  liveConversation: z.boolean().default(false),
  /** `azure`, or the id of a language-model provider of Settings > AI. */
  liveService: z.string().trim().max(40).default(''),
  /** The realtime model or deployment of that service. */
  liveModel: z.string().trim().max(128).default(''),
  /** whisper = on-device Whisper (accents + Hindi), offline = Vosk (small), azure = cloud. */
  sttEngine: z.enum(['whisper', 'offline', 'azure']).default('whisper'),
  /** natural = on-device human-like voice, system = Windows voices, elevenlabs/azure = cloud. */
  ttsEngine: z.enum(['natural', 'system', 'elevenlabs', 'azure']).default('natural'),
  /** Language you speak: auto detects English and Hindi (and Hinglish). */
  language: z.enum(VOICE_LANGUAGES).default('auto'),
  whisperModel: z.enum(['small', 'base']).default('small'),
  naturalVoice: z.enum(NATURAL_VOICE_IDS).default(DEFAULT_NATURAL_VOICE),
  naturalSpeed: z.number().min(0.7).max(1.4).default(1),
  elevenLabsVoiceId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{0,40}$/)
    .default(''),
  elevenLabsModel: z
    .enum(['eleven_flash_v2_5', 'eleven_multilingual_v2'])
    .default('eleven_flash_v2_5'),
  azureVoice: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,64}$/)
    .default('en-US-AriaNeural'),
});

export const HotkeysSchema = z.object({
  assistant: accelerator.default(DEFAULT_HOTKEYS.assistant),
  circle: accelerator.default(DEFAULT_HOTKEYS.circle),
  capture: accelerator.default(DEFAULT_HOTKEYS.capture),
  dictation: accelerator.default(DEFAULT_HOTKEYS.dictation),
});

export const CircleSchema = z.object({
  defaultAction: z.enum(['show', 'copy', 'search', 'translate']).default('show'),
  /** The language that "Translate here" draws over a selection (VI-01): the one picked last. */
  translateTo: z.enum(TRANSLATE_CODES).default('hi'),
});

/** Capture Studio: the preview that opens after a screenshot (frame, toolbar, pin, share). */
export const CaptureSchema = z.object({
  /** Open the Studio preview after a capture (otherwise the capture is saved with a toast). */
  openStudio: z.boolean().default(true),
  /** Flowing gradient glow around the preview. */
  glowFrame: z.boolean().default(true),
  /** Save every capture to the screenshots folder right away. */
  autoSave: z.boolean().default(true),
  /** Copy every capture to the clipboard right away. */
  autoCopy: z.boolean().default(false),
  /** Absolute folder for saved captures; empty = Pictures\Beekeeper. */
  saveFolder: z.string().trim().max(260).default(''),
  /** Close the preview after this many seconds without interaction; 0 = stay open. */
  dismissAfterSeconds: z.number().int().min(0).max(60).default(0),
  /** Play the shutter sound when the earcons setting is on. */
  shutterSound: z.boolean().default(true),
});

/** Dictation anywhere: speak, and Beekeeper types the text into the app you are using. */
export const DictationSchema = z.object({
  enabled: z.boolean().default(true),
  /** inherit = same as voice.language. */
  language: z.enum(['inherit', 'auto', 'en', 'hi']).default('inherit'),
  /** type = synthetic keystrokes (works everywhere), paste = clipboard paste (faster for long text). */
  method: z.enum(['type', 'paste']).default('type'),
  /** Seconds of silence that end dictation automatically. */
  silenceSeconds: z.number().min(0.8).max(8).default(2),
  /** Turn spoken "comma", "full stop", "new line" (and Hindi equivalents) into punctuation. */
  spokenPunctuation: z.boolean().default(true),
});

export const AiSchema = z.object({
  useAzureSpeech: z.boolean().default(false),
  speechRegion: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{0,40}$/i)
    .default(''),
  useAzureOpenAi: z.boolean().default(false),
  openAiEndpoint: httpsUrlOrEmpty.default(''),
  openAiDeployment: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{0,64}$/)
    .default(''),
  openAiApiVersion: z
    .string()
    .trim()
    .regex(/^[0-9a-z-]{0,32}$/)
    .default('2024-10-21'),
  // Language models beyond the Azure deployment, and how they are chosen between.
  ...aiModelsShape,
  // How the answers of a language model sound.
  ...aiStyleShape,
  // Whether the Queen plans tasks, and how much one task may take.
  ...aiAgentShape,
});

export const PrivacySchema = z.object({
  saveHistory: z.boolean().default(true),
  /** The last conversation is kept, sealed, across a restart (LV-14); needs saveHistory. */
  keepConversation: z.boolean().default(false),
});

export const UpdatesSchema = z.object({
  autoUpdate: z.boolean().default(true),
});

export const OnboardingSchema = z.object({
  completed: z.boolean().default(false),
});

/** The memory of Beekeeper (what you asked it to remember), which is off until you turn it on. */
export const MemorySchema = z.object({
  enabled: z.boolean().default(false),
  /** Whether the memories that fit a request may go to a cloud model with it. Off: they stay on this PC (a model on this PC still gets them). */
  useWithCloud: z.boolean().default(false),
  /**
   * Whether Beekeeper learns from how it is used: how each task ended (the kinds of work, how many steps, whether it worked and how long it took, never what it was about). Off until you
   * turn it on; what was learned is listed in Settings > Memory, where it can be forgotten also while this is off.
   */
  learn: z.boolean().default(false),
  /**
   * Whether Beekeeper now and then points out, in the bar, that it noticed something about how you open apps, so that you look at it in Settings > Memory (it says nothing of what it noticed,
   * and decides nothing). Off until you turn it on; it works only while `learn` is on.
   */
  suggestions: z.boolean().default(false),
});

/**
 * The workflows of Beekeeper (steps that you saved, which run when you click Run), all of which are off until you turn them on. `history` keeps what each run came to
 * (the outcome of each step and how long it took, never a word of the workflow), and `offers` lets a schedule that you made offer a workflow in the bar: it never runs one.
 */
export const WorkflowsSchema = z.object({
  enabled: z.boolean().default(false),
  history: z.boolean().default(false),
  offers: z.boolean().default(false),
});

export const SettingsSchema = z.object({
  general: GeneralSchema.prefault({}),
  voice: VoiceSchema.prefault({}),
  hotkeys: HotkeysSchema.prefault({}),
  circle: CircleSchema.prefault({}),
  capture: CaptureSchema.prefault({}),
  dictation: DictationSchema.prefault({}),
  tools: ToolsSchema.prefault({}),
  ai: AiSchema.prefault({}),
  privacy: PrivacySchema.prefault({}),
  guardian: GuardianSchema.prefault({}),
  updates: UpdatesSchema.prefault({}),
  onboarding: OnboardingSchema.prefault({}),
  memory: MemorySchema.prefault({}),
  workflows: WorkflowsSchema.prefault({}),
  doctor: DoctorSchema.prefault({}),
});

export type Settings = z.infer<typeof SettingsSchema>;
export type SettingsSection = keyof Settings;

export const SETTINGS_SECTIONS = [
  'general',
  'voice',
  'hotkeys',
  'circle',
  'capture',
  'dictation',
  'tools',
  'ai',
  'privacy',
  'guardian',
  'updates',
  'onboarding',
  'memory',
  'workflows',
  'doctor',
] as const satisfies readonly SettingsSection[];

export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({});

/**
 * Section validators without defaults: a patch must never re-apply defaults to untouched fields. A field of `strict` is refused in a patch for a value that the stored settings read as its
 * default, so that a change that cannot be kept does not take the saved value away.
 */
function patchOf(
  schema: z.ZodObject<z.ZodRawShape>,
  strict: Readonly<Record<string, z.ZodType>> = {},
): z.ZodType {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    const inner =
      strict[key] ?? (field instanceof z.ZodDefault ? (field.unwrap() as z.ZodType) : field);
    shape[key] = z.optional(inner);
  }
  return z.object(shape);
}

type PatchableSection = Exclude<SettingsSection, 'hotkeys'>;

/** Partial update sent by the settings window. Hotkeys go through their own channel (conflict checks). */
export type SettingsPatch = { [S in PatchableSection]?: Partial<Settings[S]> };

export const SettingsPatchSchema = z
  .object({
    general: patchOf(GeneralSchema).optional(),
    voice: patchOf(VoiceSchema).optional(),
    circle: patchOf(CircleSchema).optional(),
    capture: patchOf(CaptureSchema).optional(),
    dictation: patchOf(DictationSchema).optional(),
    tools: patchOf(ToolsSchema).optional(),
    ai: patchOf(AiSchema, { developerTestCommand: TestCommandSchema }).optional(),
    privacy: patchOf(PrivacySchema).optional(),
    guardian: patchOf(GuardianSchema).optional(),
    updates: patchOf(UpdatesSchema).optional(),
    onboarding: patchOf(OnboardingSchema).optional(),
    memory: patchOf(MemorySchema).optional(),
    workflows: patchOf(WorkflowsSchema).optional(),
    doctor: patchOf(DoctorSchema).optional(),
  })
  .strict() as unknown as z.ZodType<SettingsPatch, SettingsPatch>;

/** Secrets never leave the main process; renderers only see masked hints. */
export interface SecretsView {
  speechKey: string | null;
  openAiKey: string | null;
  elevenLabsKey: string | null;
  /** Masked hint of the key of each language-model provider that has one, by provider id. */
  llmKeys: Record<string, string>;
}

export interface SettingsView extends Settings {
  secrets: SecretsView;
}

/** Applies a patch section by section (sections are one level deep). */
export function applySettingsPatch(settings: Settings, patch: SettingsPatch): Settings {
  const next: Settings = structuredClone(settings);
  for (const section of Object.keys(patch) as Array<keyof SettingsPatch>) {
    const values = patch[section];
    if (values) Object.assign(next[section], values);
  }
  return SettingsSchema.parse(next);
}

/**
 * Reads settings from disk resiliently: every section is validated on its own so one bad
 * value resets that section to defaults instead of wiping everything.
 */
export function parseStoredSettings(raw: unknown): Settings {
  if (typeof raw !== 'object' || raw === null) return structuredClone(DEFAULT_SETTINGS);
  const record = withRecoveredRules(
    withRecoveredAccent(withRecoveredBees(withoutUnusableEndpoint(raw as Record<string, unknown>))),
  );
  const whole = SettingsSchema.safeParse(record);
  if (whole.success) return whole.data;

  const merged: Record<string, unknown> = {};
  for (const section of SETTINGS_SECTIONS) {
    const schema = SettingsSchema.shape[section];
    const result = schema.safeParse(record[section]);
    merged[section] = result.success
      ? result.data
      : { ...DEFAULT_SETTINGS[section], ...keptRestrictions(section, record[section]) };
  }
  return SettingsSchema.parse(merged);
}

/**
 * What a section that has to be given its defaults keeps of what was written in it: each choice that is stricter than the default and can be read on its own, for one bad value must not open what the user had
 * closed (the microphone of GU-01, the hiding of GU-06 and GU-07, read-only mode, programs that are never touched, no history: see also `lockedSettings`).
 */
function keptRestrictions(section: keyof Settings, written: unknown): Record<string, unknown> {
  if (typeof written !== 'object' || written === null) return {};
  const value = written as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  const keep = (key: string, stricter: unknown): void => {
    if (value[key] === stricter) kept[key] = stricter;
  };
  if (section === 'voice') keep('microphoneAllowed', false);
  if (section === 'dictation') keep('enabled', false);
  if (section === 'capture') keep('autoSave', false);
  if (section === 'privacy') keep('saveHistory', false);
  if (section === 'ai') Object.assign(kept, keptLimits(value));
  if (section === 'guardian') {
    keep('readOnly', true);
    keep('hideSecrets', true);
    keep('coverInCaptures', true);
    keep('autonomy', 'suggest');
    keep('screenAccess', 'deny');
    keep('clipboardAccess', 'deny');
    keep('fileAccess', 'deny');
    keep('diagnosticsAccess', 'deny');
    const rules = Array.isArray(value['appRules']) ? value['appRules'] : [];
    kept['appRules'] = rules
      .map((rule) => AppRuleSchema.safeParse(rule).data)
      .filter((rule) => rule !== undefined && rule.access !== 'allow')
      .slice(0, MAX_APP_RULES);
  }
  return kept;
}

/** What holds the models back in a section of the AI settings that is reset: questions kept on this PC, a spending limit, the Guardian Bee, and limits of a task that are lower than the default. */
function keptLimits(value: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  if (value['localOnly'] === true) kept['localOnly'] = true;
  if (value['guardianReviewRequired'] === true) kept['guardianReviewRequired'] = true;
  const limit = AiSchema.shape.monthlyLimitUsd.safeParse(value['monthlyLimitUsd']).data;
  if (typeof limit === 'number') kept['monthlyLimitUsd'] = limit;
  const review = AiSchema.shape.guardianReview.safeParse(value['guardianReview']).data;
  if (review !== undefined && review !== 'off') kept['guardianReview'] = review;
  for (const cap of ['agentMaxSteps', 'agentMaxMinutes'] as const) {
    const set = AiSchema.shape[cap].safeParse(value[cap]).data;
    if (set !== undefined && set < DEFAULT_SETTINGS.ai[cap]) kept[cap] = set;
  }
  return kept;
}

/**
 * The colour of the accent that a file holds is looked at before the section is: a colour of another version or one that was edited by hand is not worth losing the theme, the units and the place of the weather for, and
 * the interface has a colour that it begins with. What cannot be read is dropped (the default takes its place), a typed colour that can be written in the form that is kept is repaired. What a change from the settings
 * window carries is not repaired: it is checked as it is, and refused.
 */
function withRecoveredAccent(record: Record<string, unknown>): Record<string, unknown> {
  const general = record['general'];
  if (typeof general !== 'object' || general === null || Array.isArray(general)) return record;
  const { accent, accentCustom, ...rest } = general as Record<string, unknown>;
  const kept: Record<string, unknown> = { ...rest };
  if (typeof accent === 'string' && (ACCENT_CHOICES as readonly string[]).includes(accent)) {
    kept['accent'] = accent;
  }
  const typed = typeof accentCustom === 'string' ? normalizeHex(accentCustom) : null;
  if (typed !== null) kept['accentCustom'] = typed;
  return { ...record, general: kept };
}

/**
 * A rule for Downloads whose folder is kept otherwise than it is shown is given the shown name, or left out (`recoverDownloadRules`): the whole of the
 * settings of the tools would otherwise be reset for it, every switch with them.
 */
function withRecoveredRules(record: Record<string, unknown>): Record<string, unknown> {
  const tools = record['tools'];
  if (typeof tools !== 'object' || tools === null || Array.isArray(tools)) return record;
  const rules = (tools as Record<string, unknown>)['downloadRules'];
  if (rules === undefined) return record;
  return { ...record, tools: { ...tools, downloadRules: recoverDownloadRules(rules) } };
}

/**
 * The bees that the user made are read one by one (`recoverBees`): one that is not well formed is dropped, and the whole AI section would otherwise be reset for it (the providers, the spending limit and
 * the settings of the Queen with it). What a change from the settings window carries is not repaired: it is checked as it is, and refused.
 */
function withRecoveredBees(record: Record<string, unknown>): Record<string, unknown> {
  const ai = record['ai'];
  if (typeof ai !== 'object' || ai === null || Array.isArray(ai)) return record;
  const bees = (ai as Record<string, unknown>)['customBees'];
  if (bees === undefined) return record;
  return { ...record, ai: { ...ai, customBees: recoverBees(bees).bees } };
}

/** How many of the bees in what was read from the file of the settings were left out (see `withRecoveredBees`), for the log. */
export function beesLeftOut(raw: unknown): number {
  if (typeof raw !== 'object' || raw === null) return 0;
  const ai = (raw as Record<string, unknown>)['ai'];
  if (typeof ai !== 'object' || ai === null || Array.isArray(ai)) return 0;
  return recoverBees((ai as Record<string, unknown>)['customBees']).dropped;
}

/**
 * An Azure endpoint that an earlier version took (any https address, a query, a fragment or a user name included) and
 * that is not taken now is emptied. It is the one thing that is wrong, and the whole AI section would otherwise be reset
 * for it: the providers, the spending limit and the settings of the Queen with it.
 */
function withoutUnusableEndpoint(record: Record<string, unknown>): Record<string, unknown> {
  const ai = record['ai'];
  if (typeof ai !== 'object' || ai === null || Array.isArray(ai)) return record;
  const endpoint = (ai as Record<string, unknown>)['openAiEndpoint'];
  if (typeof endpoint !== 'string' || httpsUrlOrEmpty.safeParse(endpoint).success) return record;
  return { ...record, ai: { ...ai, openAiEndpoint: '' } };
}
