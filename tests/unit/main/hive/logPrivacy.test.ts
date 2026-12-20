/**
 * What the agent layer may write to the log. The log stays on the disk, also for a task of a private session, and what a
 * task is about is not in it (PRIVACY.md): the message of an error may carry it (a file name, a text that was typed, what a
 * program of the screen said), and so may its cause. So a call of a logger in `src/main/hive` hands it text that is written
 * in the code, and a failure only through `failureForLog`, which says what kind of failure it was and nothing else (or
 * `describeFailure`, whose words are Beekeeper's own).
 *
 * The checker is tested on sample code first, so that a pass on the real tree means something.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..', '..', '..');
const FOLDER = 'src/main/hive';

/** What names a failure, or its words: handed to a logger as it is, any of them is written to the disk. */
const FAILURE_WORDS = /\b(?:error|err|e|reason|cause|message|stack)\b/;
const SAFE_CALLS = ['failureForLog', 'describeFailure'];
const LOGGER_CALL = /\b(?:logger|log)\.(?:debug|info|warn|error)\(/g;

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

function sourcesIn(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sourcesIn(path);
    return path.endsWith('.ts') ? [path] : [];
  });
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

describe('the log of the agent layer', () => {
  it('is given text that is written in the code, and failures only as what kind they were', () => {
    const found = sourcesIn(join(ROOT, FOLDER)).flatMap((file) =>
      leaks(readFileSync(file, 'utf8')).map(
        (leak) => `${relative(ROOT, file).replaceAll('\\', '/')}:${leak}`,
      ),
    );
    expect(found).toEqual([]);
  });
});
