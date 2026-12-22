import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  parseWorkflowFile,
  workflowDigest,
  workflowFileText,
  WORKFLOW_FORMAT,
  WORKFLOW_LIMITS,
  WORKFLOW_VERSION,
} from '@shared/hive/workflow';
import { reviewWorkflow, WORKFLOW_TOOLS } from '@shared/hive/workflowReview';
import { commandToolbox } from '@main/hive/tools/toolbox';
import { toolboxDescriber } from '@main/hive/workflows/describe';

// LE-12: docs/WORKFLOW-FORMAT.md says what the file of a workflow is, and what is said there is what the code reads and writes: the example is a workflow that is read and could be run, the tools are the tools that
// a workflow may use, the limits are the limits that it has, and the digest is made as the page says.

const text = readFileSync(join(process.cwd(), 'docs/WORKFLOW-FORMAT.md'), 'utf8');
/** The document as one line of text, so that where its lines break and how its tables are padded do not matter to what it says. */
const flat = text.replace(/\s+/g, ' ');
const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const example = /```json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '';

describe('docs/WORKFLOW-FORMAT.md: the example', () => {
  it('is a file that Beekeeper reads, as an imported workflow, and a workflow that it can say and would run', () => {
    expect(example).not.toBe('');
    const parsed = parseWorkflowFile(example, sha256);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.workflow).toMatchObject({
      format: WORKFLOW_FORMAT,
      version: WORKFLOW_VERSION,
      name: 'Start my day',
      source: 'imported',
    });
    expect(parsed.workflow.steps.map((step) => step.tool)).toEqual([
      'open_app',
      'set_volume',
      'add_note',
    ]);
    const review = reviewWorkflow(
      parsed.workflow,
      { volume: 30 },
      toolboxDescriber({ toolbox: commandToolbox(), now: () => new Date('2026-12-21T12:00:00Z') }),
    );
    expect(review.runnable).toBe(true);
    expect(review.steps).toHaveLength(3);
  });

  it('gets the digest that the page says, and is a file only with that digest: one character of it changed, and it is not read', () => {
    const parsed = parseWorkflowFile(example, sha256);
    if (!parsed.ok) throw new Error('the example is not read');
    const written = workflowFileText(parsed.workflow, sha256);
    const digest = workflowDigest(parsed.workflow, sha256);
    expect(JSON.parse(written)).toMatchObject({ digest });
    expect(JSON.parse(written)).not.toHaveProperty('source');
    // The text is one line of canonical JSON: the keys are in alphabetical order, so the digest is the second, and the text ends with the version.
    expect(written).toMatch(
      /^\{"description":.*,"digest":"[0-9a-f]{64}","format":"beekeeper-workflow",/,
    );
    expect(written).toMatch(/,"version":1\}$/);
    expect(written).not.toContain('\n');
    // The digest is the SHA-256 of the canonical text of what the workflow holds, with the fields that may be left out given their value, and of nothing else.
    const { digest: _digest, ...held } = JSON.parse(written) as Record<string, unknown>;
    void _digest;
    expect(sha256(canonicalJson(held))).toBe(digest);
    expect(Object.keys(held)).toEqual([
      'description',
      'format',
      'name',
      'params',
      'steps',
      'version',
    ]);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    const damaged = written.replace(
      digest,
      `${digest.slice(0, 63)}${digest.endsWith('0') ? '1' : '0'}`,
    );
    expect(parseWorkflowFile(written, sha256).ok).toBe(true);
    expect(parseWorkflowFile(damaged, sha256)).toMatchObject({
      ok: false,
      problems: [{ code: 'digest-mismatch' }],
    });
    const renamed = written.replace('Start my day', 'Start my night');
    expect(parseWorkflowFile(renamed, sha256).ok).toBe(false);
  });

  it('is refused when it says where it came from', () => {
    const withSource = JSON.stringify({ ...(JSON.parse(example) as object), source: 'saved-task' });
    expect(parseWorkflowFile(withSource, sha256)).toMatchObject({
      ok: false,
      problems: [{ code: 'unknown-field', at: 'source' }],
    });
  });
});

describe('docs/WORKFLOW-FORMAT.md: what it says of the tools and the limits', () => {
  it('names every tool that a workflow may use, and no other, each with the riskiest request that it allows', () => {
    const section = /### The tools of version 1\s+([\s\S]*?)\n\n/.exec(text)?.[1] ?? '';
    const namesIn = (part: string): string[] =>
      [...part.matchAll(/`([a-z_]+)`/g)].map((one) => one[1] ?? '').filter((one) => one !== 'low');
    const [low = '', observe = ''] = section.split(', and `observe` for ');
    const most = [
      ...namesIn(low).map((name) => [name, 'low'] as const),
      ...namesIn(observe).map((name) => [name, 'observe'] as const),
    ];
    expect(Object.fromEntries(most)).toEqual(WORKFLOW_TOOLS);
    expect(most).toHaveLength(Object.keys(WORKFLOW_TOOLS).length);
  });

  it.each([
    ['The file', '256 KB (UTF-8)', WORKFLOW_LIMITS.fileBytes === 256 * 1024],
    ['Steps', String(WORKFLOW_LIMITS.steps), true],
    ['Parameters', String(WORKFLOW_LIMITS.params), true],
    ['A text, or a default, or a value', `${WORKFLOW_LIMITS.textChars} characters`, true],
    ['The name, a label, a choice', `${WORKFLOW_LIMITS.nameChars} characters`, true],
    ['The description', `${WORKFLOW_LIMITS.descriptionChars} characters`, true],
    ['The intent of a step', `${WORKFLOW_LIMITS.intentChars} characters`, true],
    ['Choices of a parameter', String(WORKFLOW_LIMITS.choices), true],
    [
      'Levels, values, keys and items of args',
      `${WORKFLOW_LIMITS.argDepth}, ${WORKFLOW_LIMITS.argNodes}, ${WORKFLOW_LIMITS.argKeys} and ${WORKFLOW_LIMITS.argItems}`,
      true,
    ],
  ])('has the limit of %s: %s', (what, limit, holds) => {
    expect(holds).toBe(true);
    expect(flat).toContain(`| ${what} | ${limit} |`);
  });

  it('says the format and the version that the code has', () => {
    expect(flat).toContain(`The text \`${WORKFLOW_FORMAT}\`.`);
    expect(flat).toContain(`The number \`${WORKFLOW_VERSION}\`.`);
  });
});
