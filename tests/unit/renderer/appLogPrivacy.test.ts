/**
 * What a window may tell the log of the main process (`app:log`). That log stays on the disk (PRIVACY.md), and what a person
 * typed, looked up or has on the screen is not in it: the message of an error that a page caught may carry it (a name, a
 * word, a path that Electron put in the message of a refused call), and so may its stack, which begins with the message. So a
 * window sends what kind of failure it was (`failureForLog`: its name, its code and where it came from) or a text that is
 * written in its code, and never a stack. The sink in src/main/ipc/handlers.ts writes what it is given as it comes, and this
 * is the test of why that is safe.
 *
 * The checker is tested on sample code first, so that a pass on the real tree means something.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  closing,
  codeOf,
  firstTopLevelColon,
  topLevelParts,
  withoutCalls,
} from '../support/sourceText';

const ROOT = resolve(__dirname, '..', '..', '..');
/** The folders whose calls of `app:log` are looked at. */
const LOOKED_AT = ['src/renderer'];
/**
 * What is not looked at, and why. A file is left out only while it still sends a message or a stack as it is: the test below
 * fails when it does not, so that a file that was mended is taken off this list.
 */
const LEFT_OUT: Readonly<Record<string, string>> = {
  'src/renderer/assistant/main.tsx':
    'the assistant window still sends the message and the stack of an error; its owner changes it with the rest of the window',
};

/** What names a failure, or its words: sent as it is, any of them is written to the disk. */
const FAILURE_WORDS =
  /\b(?:error|err|e|reason|cause|message|stack|detail|details|failure|caught|exception)\b/;
const SAFE_CALLS = ['failureForLog'];
const APP_LOG = /\.invoke\(\s*(['"])app:log\1\s*,/g;
/** A private helper of a controller: `log(level, message)`. What it sends is the text that its callers give it. */
const HELPER = /\bprivate\s+(?:async\s+)?log\(/;
/** What the helper sends of its parameter: the text itself, or its first characters. */
const HELPER_TEXT = /^message(?:\.slice\(\s*0\s*,\s*\d+\s*\))?$/;

/** Whether `text` is code that hands over a failure, or the words of one, as they are. */
function hasFailureWords(text: string): boolean {
  return FAILURE_WORDS.test(withoutCalls(codeOf(text), SAFE_CALLS));
}

/** The calls of `this.log(` in `source` that are given a failure, or the words of one: what the helper sends is theirs. */
function helperCallsThatLeak(source: string): string[] {
  const found: string[] = [];
  for (const call of source.matchAll(/\bthis\.log\(/g)) {
    const open = (call.index ?? 0) + call[0].length - 1;
    const args = topLevelParts(source.slice(open + 1, closing(source, open) - 1));
    // The first is the level; what follows is what the helper sends.
    if (args.slice(1).some(hasFailureWords)) {
      found.push(`this.log(${args.join(', ').replace(/\s+/g, ' ').slice(0, 80)})`);
    }
  }
  return found;
}

/** Why a property of what is sent is not fit to be written, or null when it is. */
function problemOf(property: string, source: string): string | null {
  if (property.startsWith('...')) {
    return hasFailureWords(property) ? 'a spread that carries a message or a stack' : null;
  }
  const colon = firstTopLevelColon(property);
  const key = (colon === -1 ? property : property.slice(0, colon))
    .trim()
    .replace(/^['"]|['"]$/g, '');
  const value = colon === -1 ? key : property.slice(colon + 1).trim();
  if (key === 'stack') return 'a stack';
  if (key === 'message' && HELPER_TEXT.test(value)) {
    if (!HELPER.test(source)) return 'a message that no helper of the file is seen to give';
    return helperCallsThatLeak(source).length > 0
      ? 'a helper that is given the words of a failure'
      : null;
  }
  return hasFailureWords(value) ? `a ${key} made of a failure or its words` : null;
}

/** The calls of `app:log` in `source` that send a stack, or a message that is a failure or its words: "line: why". */
function sends(source: string): string[] {
  const found: string[] = [];
  for (const call of source.matchAll(APP_LOG)) {
    const open = source.indexOf('(', call.index ?? 0);
    const args = topLevelParts(source.slice(open + 1, closing(source, open) - 1));
    const payload = args[1] ?? '';
    const inside = payload.startsWith('{') ? payload.slice(1, closing(payload, 0) - 1) : payload;
    const problems = (payload.startsWith('{') ? topLevelParts(inside) : [payload])
      .map((property) => problemOf(property, source))
      .filter((why): why is string => why !== null);
    if (problems.length > 0) {
      const line = source.slice(0, call.index ?? 0).split('\n').length;
      found.push(`${String(line)}: ${[...new Set(problems)].join('; ')}`);
    }
  }
  return found;
}

/** How many calls of `app:log` are in `source`. */
function sendersIn(source: string): number {
  return [...source.matchAll(APP_LOG)].length;
}

/** The `.ts` and `.tsx` files at a path: the file itself, or those in the folder, however deep. */
function sourcesIn(path: string): string[] {
  if (!statSync(path).isDirectory()) return /\.tsx?$/.test(path) ? [path] : [];
  return readdirSync(path).flatMap((name) => sourcesIn(join(path, name)));
}

/** The files that are looked at, as paths from the root of the repository. */
function filesLookedAt(): string[] {
  return LOOKED_AT.flatMap((path) => sourcesIn(join(ROOT, path)))
    .map((file) => relative(ROOT, file).replaceAll('\\', '/'))
    .filter((file) => !Object.hasOwn(LEFT_OUT, file));
}

const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

describe('the checker of what a window sends to the log', () => {
  it.each([
    ["bridge.invoke('app:log', { level: 'error', scope, message: error.message });"],
    [
      "bridge.invoke('app:log', { level: 'error', scope, message: error.message.slice(0, 3900), ...(error.stack ? { stack: error.stack.slice(0, 7900) } : {}) });",
    ],
    ["bridge.invoke('app:log', { level: 'warn', scope, message: failureForLog(error), stack });"],
    [
      "bridge.invoke('app:log', { level: 'warn', scope, message: failureForLog(error), stack: 'x' });",
    ],
    ['bridge.invoke("app:log", { level: "warn", scope, message: String(reason) });'],
    [
      "bridge.invoke('app:log', { level: 'warn', scope: 'onboarding', message: `${action}: ${messageOf(error)}` });",
    ],
    ["bridge.invoke('app:log', { level, scope: failure.message, message: 'fixed' });"],
    ["bridge.invoke('app:log', { level, scope, message });"],
    [
      [
        'class Pin {',
        '  async a(): Promise<void> {',
        "    await this.log('warn', `Pin action failed: ${error.message}`);",
        '  }',
        '  private async log(level: string, message: string): Promise<void> {',
        "    await this.bridge.invoke('app:log', { level, scope: 'pin', message: message.slice(0, 3900) });",
        '  }',
        '}',
      ].join('\n'),
    ],
  ])('finds what sends a message or a stack as it is in %s', (code) => {
    expect(sends(code)).toHaveLength(1);
  });

  it.each([
    ["bridge.invoke('app:log', { level: 'error', scope, message: failureForLog(error) });"],
    [
      "bridge.invoke('app:log', { level: 'warn', scope: 'onboarding', message: `${action}: ${failureForLog(error)}` });",
    ],
    [
      "bridge.invoke('app:log', { level: 'error', scope: `settings:${scope}`.slice(0, 40), message: failureForLog(e) });",
    ],
    [
      "bridge.invoke('app:log', { level: 'error', scope: 'studio', message: 'The screenshot could not be decoded' });",
    ],
    ["bridge.invoke('app:openExternal', { url });"],
    ["bridge.invoke('other:channel', { message: error.message, stack: error.stack });"],
    [
      [
        'class Studio {',
        '  async a(): Promise<void> {',
        "    await this.log('error', 'The screenshot could not be decoded');",
        '    await this.log(\'warn\', `Pin action "${action.type}" failed: ${failureForLog(error)}`);',
        '  }',
        '  private async log(level: string, message: string): Promise<void> {',
        "    await this.bridge.invoke('app:log', { level, scope: 'studio', message }).catch(() => undefined);",
        '  }',
        '}',
      ].join('\n'),
    ],
  ])('lets through %s', (code) => {
    expect(sends(code)).toEqual([]);
  });

  it('says where it found one, and finds one among several calls', () => {
    const code = [
      "bridge.invoke('app:log', { level: 'error', scope, message: failureForLog(error) });",
      '',
      "bridge.invoke('app:log', {",
      "  level: 'error',",
      '  scope,',
      '  message: error.message,',
      '});',
      "bridge.invoke('app:log', { level: 'error', scope, message: failureForLog(error) });",
    ].join('\n');
    expect(sends(code)).toEqual([
      expect.stringMatching(/^3: a message made of a failure or its words$/),
    ]);
  });

  it('counts the calls of app:log that a file has', () => {
    const code =
      "a.invoke('app:log', { level, scope, message: failureForLog(e) }); b.invoke('app:log', { level, scope, message: failureForLog(e) });";
    expect(sendersIn(code)).toBe(2);
  });
});

describe('what a window sends to the log', () => {
  it('is what kind of failure it was, or a text that is written in its code, and never a stack', () => {
    const found = filesLookedAt().flatMap((file) =>
      sends(read(file)).map((problem) => `${file}:${problem}`),
    );
    expect(found).toEqual([]);
  });

  it('looks at every window that sends, and at nothing that is left out', () => {
    const named: Readonly<Record<string, number>> = {
      'src/renderer/circle/controller.ts': 1,
      'src/renderer/circle/main.tsx': 1,
      'src/renderer/dictation/main.tsx': 1,
      'src/renderer/onboarding/bridge.ts': 2,
      'src/renderer/pin/controller.ts': 1,
      'src/renderer/pin/main.tsx': 1,
      'src/renderer/settings/controller.ts': 1,
      'src/renderer/studio/controller.ts': 1,
      'src/renderer/studio/main.tsx': 1,
      'src/renderer/worker/main.ts': 1,
    };
    const files = filesLookedAt();
    const sending = Object.fromEntries(
      files.map((file) => [file, sendersIn(read(file))] as const).filter(([, count]) => count > 0),
    );
    expect(sending).toEqual(named);
    for (const left of Object.keys(LEFT_OUT)) expect(files).not.toContain(left);
  });

  it('leaves out only files that exist and that still send a message or a stack as it is, each with its reason', () => {
    for (const [file, reason] of Object.entries(LEFT_OUT)) {
      expect(statSync(join(ROOT, file)).isFile(), file).toBe(true);
      expect(reason.length, file).toBeGreaterThan(40);
      expect(sends(read(file)), file).not.toEqual([]);
    }
  });
});
