/**
 * What the main process may write to the log. The log stays on the disk, also for a task of a private session, and what a
 * person asked, typed, dictated, looked up or has on the screen is not in it (PRIVACY.md): the message of an error may
 * carry it (a file name, a text that was typed, a word that was looked up, what a program of the screen said, a path with a
 * user name), and so may its cause. So a call of a logger anywhere in src/main hands it text that is written in the code,
 * and a failure only through `failureForLog`, which says what kind of failure it was and nothing else (or
 * `describeFailure`, whose words are Beekeeper's own), and a word that came from outside only through `listed`.
 *
 * The checker is tested on sample code first, so that a pass on the real tree means something.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..', '..', '..');
/** The folders and files whose calls of a logger are looked at. */
const LOOKED_AT = ['src/main'];
/**
 * What is not looked at, and why. A file is left out only while it still has a call that hands over a failure as it is:
 * the test below fails when it has none, so that a file that was mended is taken off this list.
 */
const LEFT_OUT: Readonly<Record<string, string>> = {
  'src/main/app.ts':
    'the composition root: five of its calls still hand over an error or a reason; its owner changes them',
  'src/main/ipc/handlers.ts':
    'app:log writes the message and the stack that a window sends as they come: the senders in src/renderer give kinds first',
};

/** What names a failure, or its words: handed to a logger as it is, any of them is written to the disk. */
const FAILURE_WORDS =
  /\b(?:error|err|e|reason|cause|message|stack|detail|details|failure|caught|exception)\b/;
const SAFE_CALLS = ['failureForLog', 'describeFailure', 'listed'];
const LOGGER_CALL =
  /\b(?:logger|log|scoped|console)(?:\??\.(?:debug|info|warn|error|log)|\[\w+\])\(/g;

/** The index after the bracket that ends what begins at `open`, or the end of the text. */
function closing(text: string, open: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const stack: string[] = [];
  let at = open;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === "'" || char === '"') {
      at = endOfString(text, at, char);
      continue;
    }
    if (char === '`') {
      at = endOfTemplate(text, at);
      continue;
    }
    const wanted = pairs[char];
    if (wanted !== undefined) stack.push(wanted);
    else if (stack.length > 0 && char === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return at + 1;
    }
    at += 1;
  }
  return text.length;
}

function endOfString(text: string, start: number, quote: string): number {
  let at = start + 1;
  while (at < text.length && text.charAt(at) !== quote) at += text.charAt(at) === '\\' ? 2 : 1;
  return at + 1;
}

/** Past the template literal that begins at `start`: its substitutions may hold strings and templates of their own. */
function endOfTemplate(text: string, start: number): number {
  let at = start + 1;
  while (at < text.length && text.charAt(at) !== '`') {
    if (text.charAt(at) === '\\') at += 2;
    else if (text.startsWith('${', at)) at = closing(text, at + 1);
    else at += 1;
  }
  return at + 1;
}

/** The code of a call, without the text of its string literals: what stays is what is computed. */
function codeOf(text: string): string {
  let out = '';
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === "'" || char === '"') {
      at = endOfString(text, at, char);
      out += '""';
    } else if (char === '`') {
      const end = endOfTemplate(text, at);
      const literal = text.slice(at, end);
      // The substitutions of a template are code, and are looked at as such.
      for (let inside = 1; inside < literal.length; inside += 1) {
        if (literal.startsWith('${', inside)) {
          const stop = closing(literal, inside + 1);
          out += ` ${codeOf(literal.slice(inside + 2, stop - 1))} `;
          inside = stop - 1;
        } else if (literal.charAt(inside) === '\\') {
          inside += 1;
        }
      }
      out += '""';
      at = end;
    } else {
      out += char;
      at += 1;
    }
  }
  return out;
}

/** The code without the calls that are safe to give a failure to: what they say of it is kind and no words. */
function withoutSafeCalls(code: string): string {
  let rest = code;
  for (const name of SAFE_CALLS) {
    for (;;) {
      const found = new RegExp(`\\b${name}\\(`).exec(rest);
      if (found === null) break;
      const end = closing(rest, found.index + name.length);
      rest = `${rest.slice(0, found.index)} ${rest.slice(end)}`;
    }
  }
  return rest;
}

/** The calls of a logger in `source` that are given a failure, or the words of one, as they are: "line: text". */
function leaks(source: string): string[] {
  const found: string[] = [];
  for (const call of source.matchAll(LOGGER_CALL)) {
    const start = call.index ?? 0;
    const open = start + call[0].length - 1;
    const end = closing(source, open);
    const args = source.slice(open + 1, end - 1);
    if (FAILURE_WORDS.test(withoutSafeCalls(codeOf(args)))) {
      const line = source.slice(0, start).split('\n').length;
      found.push(`${String(line)}: ${call[0]}${args.replace(/\s+/g, ' ').slice(0, 90)})`);
    }
  }
  return found;
}

/** The `.ts` files at a path: the file itself, or those in the folder, however deep. */
function sourcesIn(path: string): string[] {
  if (!statSync(path).isDirectory()) return path.endsWith('.ts') ? [path] : [];
  return readdirSync(path).flatMap((name) => sourcesIn(join(path, name)));
}

/** The files whose calls of a logger are looked at, as paths from the root of the repository. */
function filesLookedAt(): string[] {
  return LOOKED_AT.flatMap((path) => sourcesIn(join(ROOT, path)))
    .map((file) => relative(ROOT, file).replaceAll('\\', '/'))
    .filter((file) => !Object.hasOwn(LEFT_OUT, file));
}

describe('the checker of the calls of a logger', () => {
  it.each([
    ["logger.warn('The screen engine could not be stopped', error);"],
    ["this.deps.logger.warn('DeskDive sent something', error.message);"],
    ["deps.logger.error('x', err);"],
    ["this.options.logger.warn('x', failure.cause);"],
    ['logger.warn(`The task failed: ${String(error)}`);'],
    ["logger.warn('x', describe(error));"],
    ["log.error('x', e.stack);"],
    ["logger.warn('x', result.message);"],
    ["logger.warn('x (', error, ')');"],
    ["logger.warn('x )', error);"],
    ['logger.warn("x )", error);'],
    ['logger.warn(`x ) ${error.name}`);'],
    ["logger?.warn('x', error);"],
    ["this.options.logger?.warn('x', failure.message);"],
    ['scoped[level](message, stack);'],
    ["console.warn('log rotation failed', error);"],
    ['logger.info(`The pill gave up (${reason})${detail ? `: ${detail}` : ""}`);'],
    ["logger.warn('x', details);"],
    ["logger.error('Speech model download failed', failure);"],
    ["logger.warn('x', caught);"],
    ["logger.warn('x', exception.name);"],
  ])('finds the words of a failure in %s', (code) => {
    expect(leaks(code)).toHaveLength(1);
  });

  it.each([
    ["logger.warn('The screen engine could not be stopped', failureForLog(error));"],
    ["deps.logger.warn('The planner could not get an answer', describeFailure(error));"],
    ["logger.warn('DeskDive keeps stopping, so it is not started again for now');"],
    ['logger.warn(`The planner got a turn that the model did not finish (${turn.finish})`);'],
    ['logger.error(`Tool "${name}" has no gate step`);'],
    ["logger.warn('A failure (not shown, the reason is not told)', failureForLog(e));"],
    ["logger.warn('x ' + 'an error', failureForLog(new Error('x (')));"],
    ["logger?.warn('x', failureForLog(error));"],
    ["logger.warn('x', failureForLog(failure));"],
    ['logger.error(`Renderer for ${role} gone (${listed(details.reason, GONE)})`);'],
    ["console.warn('log rotation failed', failureForLog(error));"],
  ])('lets through %s', (code) => {
    expect(leaks(code)).toEqual([]);
  });

  it('says where it found one, and finds one among several calls', () => {
    const code = [
      "logger.info('fine');",
      '',
      "logger.warn('not fine', error);",
      "logger.warn('fine', failureForLog(error));",
    ].join('\n');
    expect(leaks(code)).toEqual([expect.stringMatching(/^3: logger\.warn\('not fine', error\)$/)]);
  });
});

describe('the log of the main process', () => {
  it('is given text that is written in the code, and failures only as what kind they were', () => {
    const found = filesLookedAt().flatMap((file) =>
      leaks(readFileSync(join(ROOT, file), 'utf8')).map((leak) => `${file}:${leak}`),
    );
    expect(found).toEqual([]);
  });

  it('looks at every folder and file that it names', () => {
    const files = filesLookedAt();
    for (const named of [
      'src/main/hive/queen/queen.ts',
      'src/main/guardian/audit.ts',
      'src/main/guardian/gate.ts',
      'src/main/guardian/stop.ts',
      'src/main/assistant/assistantService.ts',
      'src/main/services/confirmation.ts',
      'src/main/services/jsonStore.ts',
      'src/main/services/modelManager.ts',
      'src/main/services/secureKeys.ts',
      'src/main/services/weather.ts',
      'src/main/ipc/router.ts',
      'src/main/commands/info/battery.ts',
      'src/main/commands/productivity/copyThat.ts',
      'src/main/commands/system-control/screenshot.ts',
      'src/main/capture/ocr.ts',
      'src/main/capture/screen.ts',
      'src/main/dictation/controller.ts',
      'src/main/wake/controller.ts',
      'src/main/speech/engine.ts',
      'src/main/studio/controller.ts',
      'src/main/system/wallpaper.ts',
      'src/main/windows/manager.ts',
      'src/main/circle/service.ts',
      'src/main/drive/engineManager.ts',
      'src/main/ai/aiService.ts',
      'src/main/ai/realtime/session.ts',
      'src/main/hotkeys.ts',
      'src/main/logging.ts',
      'src/main/protocol.ts',
      'src/main/security.ts',
      'src/main/updater.ts',
    ]) {
      expect(files).toContain(named);
    }
    for (const left of Object.keys(LEFT_OUT)) expect(files).not.toContain(left);
  });

  it('leaves out only files that exist and that still have a call that hands over a failure, each with its reason', () => {
    for (const [file, reason] of Object.entries(LEFT_OUT)) {
      expect(statSync(join(ROOT, file)).isFile(), file).toBe(true);
      expect(reason.length, file).toBeGreaterThan(40);
      expect(leaks(readFileSync(join(ROOT, file), 'utf8')), file).not.toEqual([]);
    }
  });
});
