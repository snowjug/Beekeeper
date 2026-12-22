import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allCommands, createCommandEngine } from '@main/commands';
import { parseContext } from '../helpers';

/**
 * The checklist of docs/WINDOWS-VERIFICATION.md for focus mode (TO-16) tells a person what to type in the bar. A phrase that the bar does not take for focus mode makes the checklist impossible to follow, and what
 * it expects can never be seen: so every phrase of it that is about focus is tried here, through the engine of the commands, as the words that it says to type.
 */
const DOC = readFileSync(join(process.cwd(), 'docs', 'WINDOWS-VERIFICATION.md'), 'utf8');
const engine = createCommandEngine({ modules: allCommands });

function section(id: string): string {
  const start = DOC.indexOf(`### ${id}:`);
  if (start === -1) throw new Error(`no section ${id}`);
  const next = DOC.indexOf('\n### ', start + 5);
  const end = DOC.indexOf('\n## ', start + 5);
  return DOC.slice(start, Math.min(...[next, end].filter((at) => at !== -1), DOC.length));
}

const ABOUT_FOCUS =
  /^(?:focus for|end focus|extend focus|how long is left in focus mode|do not disturb)\b/;

const spans = [
  ...new Set([...section('TO-16').matchAll(/`([^`\n]+)`/g)].map((match) => match[1] ?? '')),
].filter((span) => ABOUT_FOCUS.test(span));

describe('the words that the checklist of TO-16 says to type', () => {
  it('has some, for each thing that focus mode is asked', () => {
    expect(spans.length).toBeGreaterThanOrEqual(6);
    expect(spans.some((span) => span.startsWith('focus for'))).toBe(true);
    expect(spans.some((span) => span.startsWith('end focus'))).toBe(true);
    expect(spans.some((span) => span.startsWith('extend focus'))).toBe(true);
    expect(spans.some((span) => span.startsWith('how long is left'))).toBe(true);
    expect(spans.some((span) => span.startsWith('do not disturb'))).toBe(true);
  });

  it.each(spans)('"%s" is taken by the focus command', (span) => {
    expect(engine.parse(span, parseContext())?.command.id, span).toBe('focus');
  });
});
