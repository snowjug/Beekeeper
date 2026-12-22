/**
 * The rules for what the Developer Bee writes (AG-07b). An edit replaces whole lines, so that the lines that the question shows are all that changes: the lines that are removed must be in the file
 * exactly once, as they are, and the new lines take their place. What is written must be shown whole, so it is short, and holds only what a reader sees.
 */
import { hasUnseen } from '../../guardian/text';

export const EDIT_LIMITS = { lines: 40, chars: 2_000 } as const;
export const CREATE_LIMITS = { lines: 80, chars: 4_000 } as const;
export const MAX_EDIT_LINE_CHARS = 200;

/** A control character other than a tab, the breaks of lines being taken off before. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/u;

/** The lines of a text as it was written: a break at the very end ends the last line and starts no other. An empty text is no line. */
export function textLines(text: string): string[] {
  if (text === '') return [];
  return text.replace(/\r?\n$/, '').split(/\r?\n/);
}

/** Why the lines cannot be written, in words for the model, or null. */
export function linesProblem(
  lines: readonly string[],
  limits: { lines: number; chars: number },
): string | null {
  if (lines.length > limits.lines || lines.join('\n').length > limits.chars) {
    return `That is more than can be shown in one question (at most ${limits.lines} lines and ${limits.chars} characters): make the change in smaller steps.`;
  }
  if (lines.some((line) => line.length > MAX_EDIT_LINE_CHARS)) {
    return `A line is longer than ${MAX_EDIT_LINE_CHARS} characters, which cannot be shown whole: break it.`;
  }
  if (lines.some((line) => hasUnseen(line) || CONTROL.test(line))) {
    return 'The text has characters that are not seen (such as ones that turn its direction): write it in plain characters.';
  }
  return null;
}

/** The lines that the question shows: what is taken out after "- ", what is put in after "+ ". */
export function previewOf(removed: readonly string[], added: readonly string[]): string[] {
  return [...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)];
}

export type LineEdit = { ok: true; text: string } | { ok: false; found: number };

/** The text with the lines `removed` replaced by `added`, when they are in it exactly once, whole; how many times they are otherwise. The line breaks of the text are kept. */
export function replaceLines(
  text: string,
  removed: readonly string[],
  added: readonly string[],
): LineEdit {
  // Each line with the break that ends it ('' for a last line without one).
  const parts = text.split(/(?<=\n)/);
  const bare = parts.map((part) => part.replace(/\r?\n$/, ''));
  const places: number[] = [];
  for (let at = 0; at + removed.length <= bare.length; at += 1) {
    if (removed.every((line, offset) => bare[at + offset] === line)) places.push(at);
  }
  const [at, ...more] = places;
  if (removed.length === 0 || at === undefined || more.length > 0) {
    return { ok: false, found: removed.length === 0 ? 0 : places.length };
  }
  const breakOf = (part: string | undefined): string => /\r?\n$/.exec(part ?? '')?.[0] ?? '';
  const usual = breakOf(parts.find((part) => breakOf(part) !== '')) || '\n';
  const last = breakOf(parts[at + removed.length - 1]);
  const put = added.map((line, index) => line + (index === added.length - 1 ? last : usual));
  return {
    ok: true,
    text: [...parts.slice(0, at), ...put, ...parts.slice(at + removed.length)].join(''),
  };
}

/** Files that a build, a shell or an editor runs on its own or when asked: what is written in one can run as a program later, so the question says so. */
const RUNS: readonly RegExp[] = [
  /(?:^|\\)package\.json$/i,
  /\.(?:ps1|psm1|bat|cmd|vbs|wsf|sh|bash|py|js|mjs|cjs|reg)$/i,
  /(?:^|\\)(?:makefile|gnumakefile|rakefile|justfile|dockerfile)$/i,
  /(?:^|\\)\.(?:vscode|github|husky|devcontainer)(?:\\|$)/i,
  /\.(?:csproj|fsproj|vbproj|vcxproj|props|targets|gradle|gradle\.kts)$/i,
  /(?:^|\\)(?:setup\.py|conftest\.py|build\.rs|cmakelists\.txt)$/i,
];

export function canRunAsProgram(path: string): boolean {
  return RUNS.some((pattern) => pattern.test(path));
}
