/**
 * A plug-in of agent tools (AG-17): a manifest and nothing else, no code of it runs. Each tool is one https address of a host that the manifest names, with places for the values of its
 * parameters; Beekeeper fills them in, asks the user with the whole address, and reads the answer as data. See docs/PLUGINS.md.
 */
import { z } from 'zod';
import { hasUnseen } from '../../guardian/text';
import { checkPageUrl, MAX_PAGE_URL_CHARS } from '../web/url';

export const MAX_MANIFEST_BYTES = 16 * 1024;
/** How many plug-ins may be approved at once, and how many folders of plug-ins are looked at. */
export const MAX_APPROVED_PLUGINS = 8;
export const MAX_PLUGIN_FOLDERS = 32;
/** The longest value of a text parameter that a model may give. */
export const MAX_PARAM_CHARS = 100;

export const PLUGIN_ID = /^[a-z][a-z0-9-]{1,23}$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{1,23}$/;
const PARAM_NAME = /^[a-z][a-zA-Z0-9_]{0,23}$/;
const PLACEHOLDER = /\{([^{}]*)\}/g;

/** One line of text of a manifest: what a reader sees is all there is of it. */
const line = (most: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(most)
    .refine(
      // eslint-disable-next-line no-control-regex
      (text) => !hasUnseen(text) && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(text),
      'One line of plain text.',
    );

const ParamSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('string'),
    description: line(120),
    maxLength: z.number().int().min(1).max(MAX_PARAM_CHARS).default(MAX_PARAM_CHARS),
  }),
  z.strictObject({ type: z.literal('number'), description: line(120) }),
  z.strictObject({ type: z.literal('boolean'), description: line(120) }),
  z.strictObject({
    type: z.literal('enum'),
    description: line(120),
    values: z.array(line(40)).min(1).max(20),
  }),
]);
export type PluginParam = z.infer<typeof ParamSchema>;

const ToolSchema = z.strictObject({
  name: z.string().regex(TOOL_NAME),
  description: line(200),
  params: z
    .record(z.string().regex(PARAM_NAME), ParamSchema)
    .refine((params) => Object.keys(params).length <= 6, 'At most 6 parameters.')
    .default({}),
  url: z.string().max(MAX_PAGE_URL_CHARS),
});
export type PluginTool = z.infer<typeof ToolSchema>;

/** A host of a plug-in: a name of a site, written in lower case, as `checkPageUrl` takes it. */
const HostSchema = z
  .string()
  .max(100)
  .refine((host) => {
    const checked = checkPageUrl(`https://${host}/`);
    return checked.ok && checked.host === host;
  }, 'A host is the name of a site on the internet, such as api.example.org, in lower case.');

const placeholdersOf = (url: string): string[] =>
  [...url.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '');

/** What is wrong with the address of a tool, or null. */
function problemOfUrl(tool: PluginTool, hosts: readonly string[]): string | null {
  // The host ends where the address goes on with a path or a query: `example.com` is not the host of an address of `example.com.au`.
  const prefix = hosts
    .map((host) => `https://${host}`)
    .find((start) => tool.url.startsWith(start) && /^([/?]|$)/.test(tool.url.slice(start.length)));
  if (prefix === undefined) {
    return `"${tool.name}": the address begins with https:// and one of the hosts, followed by / or ?.`;
  }
  const rest = tool.url.slice(prefix.length);
  if (rest.includes('#')) return `"${tool.name}": the address has no "#".`;
  const names = placeholdersOf(rest);
  if (rest.replace(PLACEHOLDER, '').match(/[{}]/) !== null) {
    return `"${tool.name}": a "{" or "}" of the address is not a place for a parameter.`;
  }
  for (const name of names) {
    if (!Object.hasOwn(tool.params, name)) {
      return `"${tool.name}": the address has a place for "${name}", which is no parameter.`;
    }
  }
  for (const name of Object.keys(tool.params)) {
    if (!names.includes(name))
      return `"${tool.name}": the parameter "${name}" is not in the address.`;
  }
  const filled = checkPageUrl(tool.url.replace(PLACEHOLDER, 'x'));
  return filled.ok ? null : `"${tool.name}": ${filled.message}`;
}

export const ManifestSchema = z
  .strictObject({
    format: z.literal(1),
    id: z.string().regex(PLUGIN_ID),
    name: line(40),
    description: line(200),
    hosts: z.array(HostSchema).min(1).max(4),
    tools: z.array(ToolSchema).min(1).max(8),
  })
  .superRefine((manifest, ctx) => {
    const seen = new Set<string>();
    for (const tool of manifest.tools) {
      if (seen.has(tool.name)) {
        ctx.addIssue({ code: 'custom', message: `Two tools are called "${tool.name}".` });
      }
      seen.add(tool.name);
      const problem = problemOfUrl(tool, manifest.hosts);
      if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
    }
  });
export type PluginManifest = z.infer<typeof ManifestSchema>;

/** Every word of a manifest that a model or the user is shown, for the check of orders that are hidden in them. */
export function wordsOf(manifest: PluginManifest): string {
  return [
    manifest.name,
    manifest.description,
    ...manifest.tools.flatMap((tool) => [
      tool.description,
      ...Object.values(tool.params).flatMap((param) => [
        param.description,
        ...(param.type === 'enum' ? param.values : []),
      ]),
    ]),
  ].join('\n');
}

/** The manifest written the one way that two equal ones are written, for its digest. */
export function canonicalManifest(manifest: PluginManifest): string {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, inner]) => [key, sorted(inner)]),
    );
  };
  return JSON.stringify(sorted(manifest));
}

export type FilledUrl = { ok: true; url: string } | { ok: false; message: string };

/**
 * The address of a call: each value is checked against its parameter and put in percent-encoded, and the result is checked as any address that is read. A value of nothing but dots is
 * refused, since in the path of an address it would lead elsewhere.
 */
export function fillUrl(tool: PluginTool, args: Readonly<Record<string, unknown>>): FilledUrl {
  const refuse = (message: string): FilledUrl => ({ ok: false, message });
  for (const name of Object.keys(args)) {
    if (!Object.hasOwn(tool.params, name)) return refuse(`There is no parameter "${name}".`);
  }
  const values = new Map<string, string>();
  for (const [name, param] of Object.entries(tool.params)) {
    const value = args[name];
    if (value === undefined) return refuse(`Give the parameter "${name}".`);
    if (param.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return refuse(`"${name}" is a number.`);
      }
    } else if (param.type === 'boolean') {
      if (typeof value !== 'boolean') return refuse(`"${name}" is true or false.`);
    } else if (typeof value !== 'string') {
      return refuse(`"${name}" is a text.`);
    } else if (param.type === 'enum') {
      if (!param.values.includes(value)) {
        return refuse(`"${name}" is one of: ${param.values.join(', ')}.`);
      }
    } else if (value.length > param.maxLength || value === '' || hasUnseen(value)) {
      return refuse(`"${name}" is a text of 1 to ${param.maxLength} characters.`);
    }
    const text = String(value);
    // Half of a pair of a character is no text that an address can carry (encoding it would throw).
    if (/\p{Surrogate}/u.test(text)) return refuse(`"${name}" is not a text that can be sent.`);
    if (/^\.+$/.test(text)) return refuse(`"${name}" cannot be only dots.`);
    values.set(name, encodeURIComponent(text));
  }
  const url = tool.url.replace(PLACEHOLDER, (_all, name: string) => values.get(name) ?? '');
  const checked = checkPageUrl(url);
  return checked.ok ? { ok: true, url: checked.url } : refuse(checked.message);
}
