import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '@shared/guardian/audit';
import { describeEntry, formatWhen } from '@renderer/settings/lib/audit';

const NOW = new Date(2026, 11, 18, 15, 0, 0);

function entry(overrides: Partial<AuditEntry>): AuditEntry {
  return {
    v: 1,
    seq: 1,
    ts: new Date(2026, 11, 18, 14, 5, 9).toISOString(),
    type: 'system',
    prev: '0'.repeat(64),
    hash: '1'.repeat(64),
    ...overrides,
  };
}

describe('formatWhen', () => {
  it('shows only the time for today and the date for another day', () => {
    const today = formatWhen(new Date(2026, 11, 18, 14, 5, 9).toISOString(), NOW);
    const before = formatWhen(new Date(2026, 11, 16, 9, 30, 0).toISOString(), NOW);
    expect(today).toMatch(/\d{1,2}[:.]\d{2}[:.]\d{2}/);
    expect(today).not.toMatch(/2026|12\/18|18\/12/);
    expect(before).toMatch(/16/);
    expect(before.length).toBeGreaterThan(today.length - 4);
  });

  it('gives back text that is not a date as it is', () => {
    expect(formatWhen('yesterday-ish', NOW)).toBe('yesterday-ish');
  });
});

describe('describeEntry', () => {
  it('tells a decision in words, with the reason Guardian gave', () => {
    const view = describeEntry(
      entry({
        type: 'decision',
        kind: 'input.click',
        verdict: 'deny',
        code: 'read-only',
        summary: 'Click "Save"',
      }),
      NOW,
    );
    expect(view.what).toBe('Guardian refused: click');
    expect(view.detail).toBe(
      'Click "Save" Read-only mode is on: Beekeeper answers but does not act.',
    );
    expect(view.tone).toBe('danger');
  });

  it.each([
    ['allow', 'Guardian allowed: click', 'success'],
    ['ask', 'Guardian asked you: click', 'warning'],
    ['deny', 'Guardian refused: click', 'danger'],
  ] as const)('marks a decision to %s', (verdict, what, tone) => {
    const view = describeEntry(entry({ type: 'decision', kind: 'input.click', verdict }), NOW);
    expect([view.what, view.tone]).toEqual([what, tone]);
  });

  it('names a kind of step it does not know, and a code it does not know', () => {
    const view = describeEntry(
      entry({ type: 'decision', kind: 'shell.run', verdict: 'deny', code: 'unknown-kind' }),
      NOW,
    );
    expect(view.what).toBe('Guardian refused: "shell.run"');
    expect(view.detail).toBe('That is not something Beekeeper can do.');
    expect(describeEntry(entry({ type: 'decision', code: 'from-the-future' }), NOW).detail).toBe(
      '',
    );
    expect(describeEntry(entry({ type: 'decision' }), NOW).what).toBe('Guardian refused: a step');
  });

  it.each([
    ['approved', 'You allowed: delete a file', 'success'],
    ['declined', 'You declined: delete a file', 'warning'],
    ['expired', 'No answer in time: delete a file', 'warning'],
    ['cancelled', 'Question withdrawn: delete a file', 'warning'],
  ] as const)('tells what you answered: %s', (outcome, what, tone) => {
    const view = describeEntry(entry({ type: 'approval', kind: 'file.delete', outcome }), NOW);
    expect([view.what, view.tone]).toEqual([what, tone]);
  });

  it('tells how a step ended and how long it took', () => {
    const ok = describeEntry(
      entry({ type: 'result', kind: 'input.click', outcome: 'ok', durationMs: 41 }),
      NOW,
    );
    expect([ok.what, ok.detail, ok.tone]).toEqual(['click: ok', '41 ms.', 'success']);
    const failed = describeEntry(
      entry({ type: 'result', kind: 'input.click', outcome: 'failed', note: 'The window closed' }),
      NOW,
    );
    expect([failed.what, failed.detail, failed.tone]).toEqual([
      'click: failed',
      'The window closed',
      'danger',
    ]);
    expect(
      describeEntry(entry({ type: 'result', kind: 'input.click', outcome: 'cancelled' }), NOW).tone,
    ).toBe('warning');
  });

  it('tells a stop with who pressed what and how fast it was', () => {
    const view = describeEntry(
      entry({ type: 'stop', actor: 'esc', note: 'cancelled confirmations 1', durationMs: 2 }),
      NOW,
    );
    expect(view.what).toBe('Emergency stop (esc)');
    expect(view.detail).toBe('cancelled confirmations 1 2 ms.');
    expect(view.tone).toBe('warning');
  });

  it('tells the start and the end of a task', () => {
    const started = describeEntry(
      entry({ type: 'task', actor: 'queen', note: 'started', summary: 'save my note' }),
      NOW,
    );
    expect([started.what, started.detail]).toEqual(['Task started', 'save my note by queen']);
    const ended = describeEntry(entry({ type: 'task', note: 'ended', outcome: 'failed' }), NOW);
    expect([ended.what, ended.tone]).toEqual(['Task ended (failed)', 'danger']);
    expect(describeEntry(entry({ type: 'task', note: 'ended' }), NOW).what).toBe('Task ended (ok)');
  });

  it('tells settings, private sessions, flagged content and system notes', () => {
    expect(describeEntry(entry({ type: 'settings', note: 'read-only on' }), NOW)).toMatchObject({
      what: 'Guardian settings changed',
      detail: 'read-only on',
    });
    expect(describeEntry(entry({ type: 'private', note: 'Private session on' }), NOW).what).toBe(
      'Private session on',
    );
    expect(describeEntry(entry({ type: 'private' }), NOW).what).toBe('Private session changed');
    expect(
      describeEntry(entry({ type: 'taint', note: 'web: 1 finding (high)' }), NOW),
    ).toMatchObject({
      what: 'Untrusted content was flagged',
      detail: 'web: 1 finding (high)',
      tone: 'warning',
    });
    expect(
      describeEntry(entry({ type: 'system', note: 'The audit log was cleared by the user.' }), NOW)
        .what,
    ).toBe('The audit log was cleared by the user.');
    expect(describeEntry(entry({ type: 'system' }), NOW).what).toBe('System');
  });
});
