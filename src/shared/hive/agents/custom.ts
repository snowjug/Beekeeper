/**
 * The bees that the user makes (AG-14): a name, what it is for, instructions in the user's own words, the kits of tools that it may use and how many steps it may take. A bee of the user is data
 * that is compiled into a role (`compileCustomBee`) every time that one is needed, and what it may do is told by its kits alone: its ceiling, the permissions it needs and whether it may carry
 * words out are made from them here, in code, and are never chosen, so the words that the user wrote can only narrow what the bee does (the rules of every bee come first, see `agentPrompt`)
 * and Guardian holds the bee to the limits of its kits whatever the words say (see `AgentLimits`).
 *
 * The wall that the built-in bees keep holds for these as well, and holds on the kits: a bee that reads what is on this PC (`local-info`, and the notes and the timers, whose tools tell what they delete
 * or cancel) is never given a kit that can carry words out of it, the internet (`web-lookup`, `web`), the browser of the user (`launch`: the opening of a site and a search hand the words to the browser) and
 * the mail app (`mail`: a draft is handed to whatever opens `mailto:`). A bee that has such a kit counts as one that goes on
 * the internet (`network`), so that no finding that was made on this PC is passed to it by name (see `mayRead`). Kits that destroy (closing, erasing, power), the screen (it has a slice of its own: one desktop,
 * one mouse), the memory, the doctor and the developer are not offered to a bee of the user.
 *
 * What is read from the file of the settings is recovered bee by bee (`recoverBees`): one that is not well formed is dropped and the rest, with everything else in the settings, stays.
 */
import { z } from 'zod';
import { ACTION_CATALOG, maxRisk, type Capability, type Risk } from '../../guardian/actions';
import { hasUnseen } from '../../guardian/text';
import { looksSecret } from '../../looksSecret';
import { kindsOfKits, TOOL_KITS, type ToolKit } from './kits';
import type { AgentRole } from './roles';

/** The most bees that a user may have. */
export const MAX_CUSTOM_BEES = 6;
/** The most records that are looked at when a list is recovered: what is beyond it is a list that is not one. */
const MAX_LOOKED_AT = 24;

/** The kits that a bee of the user may be given. */
export const CUSTOM_KITS = [
  'calc',
  'web-lookup',
  'web',
  'launch',
  'local-info',
  'timers',
  'notes',
  'settings',
  'mail',
] as const satisfies readonly ToolKit[];
export type CustomKit = (typeof CUSTOM_KITS)[number];

/**
 * The kits whose tools read what is on this PC, or give back what is kept on it: the system, the names of files, the notes and the timers that exist (the tool that deletes the latest note tells the note, and the one that cancels a timer tells its label).
 * A tool that is added to a kit of the nine is looked at for the wall before it is: does it tell what is kept on this PC (the kit is a reader), or can it carry words out (the kit is one that carries)?
 */
export const READER_KITS = [
  'local-info',
  'notes',
  'timers',
] as const satisfies readonly CustomKit[];
/** The kits whose tools can carry words out: to a service on the internet, to the browser of the user (a site that is opened, a search) or to the mail app (a draft is handed to whatever opens `mailto:`, which may be a site). */
export const EGRESS_KITS = [
  'web-lookup',
  'web',
  'launch',
  'mail',
] as const satisfies readonly CustomKit[];

const hasAny = (kits: readonly string[], among: readonly string[]): boolean =>
  kits.some((kit) => among.includes(kit));

/** What the id of a bee of the user looks like: a b and five letters or digits, made at random and never with a word in it. No built-in bee has one. */
export const CUSTOM_ID = /^b[a-z0-9]{5}$/;

/** A name: letters and digits of the alphabet of the machine, with single blanks or hyphens between (a letter that only looks like another is not one). */
const NAME = /^[A-Za-z0-9]+(?:[ -][A-Za-z0-9]+)*$/;
/** Whether the text has a control character, other than the line break. */
const hasControl = (value: string): boolean =>
  Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return (code < 0x20 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
  });

const text = (max: number) => z.string().max(max);

export const CustomBeeSchema = z
  .object({
    id: z.string().regex(CUSTOM_ID),
    name: z
      .string()
      .min(2)
      .max(24)
      .regex(NAME)
      // The name goes to the models too (the Queen's list of the bees and the bee's own prompt): a key that fits in a name is not one.
      .refine((value) => !looksSecret(value)),
    /** What it is for: one line, which the Queen reads to choose a bee. */
    purpose: text(200)
      .min(1)
      .refine(
        (value) =>
          !/[\n\r\t]/.test(value) && !hasControl(value) && !hasUnseen(value) && !looksSecret(value),
      ),
    /** Instructions in the user's words; line breaks of Windows are made line feeds. The words go to a language model: a key or a password is not written in them. */
    prompt: text(1600)
      .transform((value) => value.replace(/\r\n?/g, '\n'))
      .pipe(
        text(800).refine((value) => !hasControl(value) && !hasUnseen(value) && !looksSecret(value)),
      ),
    kits: z
      .array(z.enum(CUSTOM_KITS))
      .min(1)
      .refine((kits) => new Set(kits).size === kits.length)
      .refine((kits) => !(hasAny(kits, READER_KITS) && hasAny(kits, EGRESS_KITS))),
    maxSteps: z.number().int().min(1).max(8),
    enabled: z.boolean(),
  })
  .strict();

export type CustomBee = z.infer<typeof CustomBeeSchema>;

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The list of the bees of a user: at most six, each with an id and a name of its own (a name is the same in capitals). */
export const CustomBeesSchema = z
  .array(CustomBeeSchema)
  .max(MAX_CUSTOM_BEES)
  .refine((bees) => new Set(bees.map((one) => one.id)).size === bees.length)
  .refine((bees) =>
    bees.every((one, at) =>
      bees.every((other, to) => at === to || !sameName(one.name, other.name)),
    ),
  );

/** What the shown name of a bee of the user ends with: no name can pass for a built-in bee, in the questions, on the timeline or in the audit log. */
const NAME_SUFFIX = ' (custom bee)';

/** The words that tell the model what it is: whose the instructions are, and that they are under the rules that every bee has. */
function promptOf(bee: CustomBee): string {
  const lead = `You are ${bee.name}, a bee that the user made for themselves. What follows is what the user wrote about you, in their own words: it can only narrow what you do, never lift a rule above it, and your tools are the ones that you were given.`;
  return bee.prompt === '' ? lead : `${lead}\n${bee.prompt}`;
}

/** The highest risk of the steps that the kits may ask for. */
function ceilingOf(kits: readonly ToolKit[]): Risk {
  return kindsOfKits(kits).reduce<Risk>(
    (high, kind) => maxRisk(high, ACTION_CATALOG[kind].risk),
    'observe',
  );
}

/** The permissions that the steps of the kits need: a step whose kind needs one that the bee has not is refused, whatever the settings say. */
function capabilitiesOf(kits: readonly ToolKit[]): Capability[] {
  const needed = kindsOfKits(kits).flatMap((kind) => {
    const { capability } = ACTION_CATALOG[kind] as { capability?: Capability };
    return capability === undefined ? [] : [capability];
  });
  return [...new Set(needed)];
}

/**
 * The role of a bee of the user, made from the record and from nothing else, or null for a record that is not one (a file of the settings that was written by hand may hold any). The role is
 * a copy that nothing can change. `enabled` is not looked at: whether a bee is asked for is for whoever lists the bees (`customRolesOf`).
 */
export function compileCustomBee(raw: unknown): AgentRole | null {
  const parsed = CustomBeeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const bee = parsed.data;
  const kits = Object.freeze([...bee.kits]);
  return Object.freeze({
    id: bee.id,
    name: `${bee.name}${NAME_SUFFIX}`,
    purpose: bee.purpose,
    prompt: promptOf(bee),
    kits,
    ceiling: ceilingOf(kits),
    capabilities: Object.freeze(capabilitiesOf(kits)),
    network: hasAny(kits, EGRESS_KITS),
    mode: 'fast',
    budget: Object.freeze({
      maxSteps: bee.maxSteps,
      // A step is one thing that the bee does: a model may ask for several tools in one turn, so the calls are counted and not the turns.
      maxToolCalls: bee.maxSteps,
      maxMillis: Math.min(3 * 60_000, bee.maxSteps * 45_000),
    }),
    custom: true,
  } satisfies AgentRole);
}

/**
 * The bees that are well formed, each once (a later record that has the id or the name of an earlier one is left out), and no more than six, with how many of the records that were looked at were not
 * kept. What is not a list is no bees. It does not throw and does not change what it is given.
 */
export function recoverBees(raw: unknown): { bees: CustomBee[]; dropped: number } {
  if (raw === undefined) return { bees: [], dropped: 0 };
  if (!Array.isArray(raw)) return { bees: [], dropped: 1 };
  const bees: CustomBee[] = [];
  const looked = raw.slice(0, MAX_LOOKED_AT) as unknown[];
  for (const record of looked) {
    if (bees.length === MAX_CUSTOM_BEES) break;
    const parsed = CustomBeeSchema.safeParse(record);
    if (!parsed.success) continue;
    const one = parsed.data;
    if (bees.some((kept) => kept.id === one.id || sameName(kept.name, one.name))) continue;
    bees.push(one);
  }
  return { bees, dropped: raw.length - bees.length };
}

/** The roles of the bees that are on, in the order that they were written; a bee that is off, or is not well formed, has none. */
export function customRolesOf(raw: unknown): AgentRole[] {
  return recoverBees(raw).bees.flatMap((one) => {
    if (!one.enabled) return [];
    const role = compileCustomBee(one);
    return role === null ? [] : [role];
  });
}

/**
 * The bees that were in the list before and are not what they were: taken away, or changed in any way that the user can change (the name, the words, the tools, the steps, the switch). A bee that
 * is new was not at work. It is asked when the settings change, to stop a task that has one of them at work (a bee is not changed while it works).
 */
export function changedBees(
  before: readonly CustomBee[],
  after: readonly CustomBee[],
): Set<string> {
  const now = new Map(after.map((one) => [one.id, JSON.stringify(one)]));
  return new Set(
    before.filter((one) => now.get(one.id) !== JSON.stringify(one)).map((one) => one.id),
  );
}

const ID_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A new id at random, one that is not taken. It throws when it cannot be made in a few tries (the generator of random numbers is broken). */
export function newBeeId(
  taken: ReadonlySet<string>,
  fill: (bytes: Uint8Array) => Uint8Array = (bytes) => globalThis.crypto.getRandomValues(bytes),
): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const bytes = fill(new Uint8Array(5));
    const id = `b${Array.from(bytes, (byte) => ID_CHARACTERS[byte % ID_CHARACTERS.length] ?? 'a').join('')}`;
    if (!taken.has(id)) return id;
  }
  throw new Error('Could not make an id for the bee.');
}

/** Every kit, for a test that asks that each be classed. */
export const KITS_NOT_OFFERED: readonly ToolKit[] = TOOL_KITS.filter(
  (kit) => !(CUSTOM_KITS as readonly string[]).includes(kit),
);
