import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditEntry, AuditStatus } from '@shared/guardian/audit';
import { AuditGroup } from '@renderer/settings/sections/guardian/AuditGroup';
import { AuditLog } from '@main/guardian/audit';
import { MemoryAuditStorage } from '../../main/guardian/support';
import {
  clearToasts,
  renderWithController,
  startController,
  toastTitles,
  type Handlers,
} from './support';

afterEach(clearToasts);

function makeEntry(seq: number, overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    v: 1,
    seq,
    ts: new Date(2026, 11, 18, 14, 0, seq).toISOString(),
    type: 'system',
    prev: '0'.repeat(64),
    hash: String(seq).padStart(64, '1'),
    ...overrides,
  };
}

function makeStatus(overrides: Partial<AuditStatus> = {}): AuditStatus {
  return {
    entries: 3,
    files: 1,
    bytes: 1536,
    lastSeq: 3,
    lastAt: new Date(2026, 11, 18, 14, 0, 3).toISOString(),
    healthy: true,
    problem: null,
    ...overrides,
  };
}

const ENTRIES: AuditEntry[] = [
  makeEntry(3, { type: 'stop', actor: 'esc', note: 'cancelled confirmations 1', durationMs: 2 }),
  makeEntry(2, {
    type: 'decision',
    kind: 'file.delete',
    verdict: 'ask',
    code: 'always-ask',
    summary: 'Delete a.txt',
  }),
  makeEntry(1, { type: 'settings', actor: 'settings', note: 'read-only on' }),
];

function handlers(extra: Handlers = {}): Handlers {
  return {
    'guardian:audit': () => ({ entries: ENTRIES, status: makeStatus() }),
    ...extra,
  };
}

describe('Audit log group', () => {
  it('asks for the newest entries and lists them in words, newest first', async () => {
    const h = await startController({ section: 'guardian', handlers: handlers() });
    renderWithController(<AuditGroup />, h.controller);

    const list = await screen.findByRole('list', { name: 'Newest audit entries' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Emergency stop (esc)');
    expect(items[0]).toHaveTextContent('cancelled confirmations 1 2 ms.');
    expect(items[1]).toHaveTextContent('Guardian asked you: delete a file');
    expect(items[1]).toHaveTextContent('Delete a.txt This kind of step always needs your click.');
    expect(items[2]).toHaveTextContent('Guardian settings changed');
    expect(h.inputsOf('guardian:audit')).toEqual([{ limit: 30 }]);
    h.stop();
  });

  it('breaks the words of an entry that have no space to break at, so that a long file name does not widen the pane', async () => {
    const name = `${'Quarterly-report-final-'.repeat(8)}.docx`;
    const long = makeEntry(4, {
      type: 'decision',
      kind: 'file.delete',
      verdict: 'ask',
      code: 'always-ask',
      summary: `Delete ${name}`,
      detail: `C:\\Users\\priya\\Documents\\${name}`,
    });
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:audit': () => ({ entries: [long], status: makeStatus({ entries: 1 }) }),
      }),
    });
    renderWithController(<AuditGroup />, h.controller);
    const list = await screen.findByRole('list', { name: 'Newest audit entries' });
    const item = within(list).getByRole('listitem');
    const spans = [...item.querySelectorAll('span.block')];
    expect(spans.length).toBeGreaterThanOrEqual(2);
    for (const span of spans) expect(span).toHaveClass('[overflow-wrap:anywhere]');
    h.stop();
  });

  it('says how much is on record and that the chain was intact at start', async () => {
    const h = await startController({ section: 'guardian', handlers: handlers() });
    renderWithController(<AuditGroup />, h.controller);
    expect(await screen.findByText('Intact at start')).toBeInTheDocument();
    expect(screen.getByText(/3 entries in 1 file, 1\.50 KB\./)).toBeInTheDocument();
    h.stop();
  });

  it('shows an empty log as nothing recorded yet, with nothing to clear', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:audit': () => ({
          entries: [],
          status: makeStatus({ entries: 0, files: 0, bytes: 0, lastSeq: 0, lastAt: null }),
        }),
      },
    });
    renderWithController(<AuditGroup />, h.controller);
    expect(await screen.findByText('Nothing has been recorded yet.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Newest audit entries' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Clear log' })).toBeDisabled();
    h.stop();
  });

  it('warns when the log failed its check at start, and says where', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:audit': () => ({
          entries: ENTRIES,
          status: makeStatus({
            healthy: false,
            problem: 'An entry was changed after it was written. (audit-000001.jsonl, line 2)',
          }),
        }),
      },
    });
    renderWithController(<AuditGroup />, h.controller);
    expect(await screen.findByText('Failed its check')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'An entry was changed after it was written. (audit-000001.jsonl, line 2) Clearing the log starts a new one.',
    );
    h.stop();
  });

  it('offers to clear a log that failed its check though no entry is left in it: that is the way out', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:audit': () => ({
          entries: [],
          status: makeStatus({
            entries: 0,
            files: 0,
            bytes: 0,
            lastSeq: 0,
            lastAt: null,
            healthy: false,
            problem: 'An entry was changed after it was written. (audit-000002.jsonl, line 1)',
          }),
        }),
      },
    });
    renderWithController(<AuditGroup />, h.controller);
    expect(await screen.findByText('Failed its check')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear log' })).toBeEnabled();
    h.stop();
  });

  it('says so when the log cannot be read', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:audit': () => {
          throw new Error('locked');
        },
      },
    });
    renderWithController(<AuditGroup />, h.controller);
    expect(
      await screen.findByText('The audit log could not be read right now.'),
    ).toBeInTheDocument();
    h.stop();
  });

  it('reads the log again on Refresh', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian', handlers: handlers() });
    renderWithController(<AuditGroup />, h.controller);
    await screen.findByRole('list', { name: 'Newest audit entries' });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(h.inputsOf('guardian:audit')).toHaveLength(2));
    h.stop();
  });
});

describe('Audit log group: checking the chain', () => {
  it('says the chain is intact, with the numbering', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:verifyAudit': () => ({
          ok: true as const,
          entries: 3,
          files: 1,
          firstSeq: 1,
          lastSeq: 3,
        }),
      }),
    });
    renderWithController(<AuditGroup />, h.controller);
    await screen.findByRole('list', { name: 'Newest audit entries' });

    await user.click(screen.getByRole('button', { name: 'Check' }));

    expect(
      await screen.findByText(/The chain is intact: 3 entries, numbered 1 to 3\./),
    ).toBeInTheDocument();
    h.stop();
  });

  it('says an empty chain is intact without inventing numbers', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:verifyAudit': () => ({
          ok: true as const,
          entries: 0,
          files: 0,
          firstSeq: null,
          lastSeq: null,
        }),
      }),
    });
    renderWithController(<AuditGroup />, h.controller);
    await user.click(await screen.findByRole('button', { name: 'Check' }));
    expect(await screen.findByText('The chain is intact: 0 entries.')).toBeInTheDocument();
    h.stop();
  });

  it('says where the chain breaks', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:verifyAudit': () => ({
          ok: false as const,
          problem: 'hash-mismatch' as const,
          file: 'audit-000001.jsonl',
          line: 2,
          message: 'An entry was changed after it was written.',
        }),
      }),
    });
    renderWithController(<AuditGroup />, h.controller);
    await user.click(await screen.findByRole('button', { name: 'Check' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An entry was changed after it was written. (audit-000001.jsonl, line 2)',
    );
    h.stop();
  });

  it('leaves the line out for entries missing at the end', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:verifyAudit': () => ({
          ok: false as const,
          problem: 'truncated' as const,
          file: 'audit-000001.jsonl',
          line: 0,
          message: 'The newest entries are missing from the end of the log.',
        }),
      }),
    });
    renderWithController(<AuditGroup />, h.controller);
    await user.click(await screen.findByRole('button', { name: 'Check' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The newest entries are missing from the end of the log. (audit-000001.jsonl)',
    );
    h.stop();
  });

  it('reports a check that could not run', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:verifyAudit': () => {
          throw new Error('busy');
        },
      }),
    });
    renderWithController(<AuditGroup />, h.controller);
    await user.click(await screen.findByRole('button', { name: 'Check' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Could not check the audit log']));
    h.stop();
  });
});

describe('Audit log group: clearing', () => {
  it('asks twice, then clears, forgets the check and reads the log again', async () => {
    const user = userEvent.setup();
    let cleared = false;
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:audit': () =>
          cleared
            ? {
                entries: [makeEntry(1, { note: 'The audit log was cleared by the user.' })],
                status: makeStatus({ entries: 1, lastSeq: 1 }),
              }
            : { entries: ENTRIES, status: makeStatus() },
        'guardian:verifyAudit': () => ({
          ok: true as const,
          entries: 3,
          files: 1,
          firstSeq: 1,
          lastSeq: 3,
        }),
        'guardian:clearAudit': () => {
          cleared = true;
          return { removed: 1 };
        },
      },
    });
    renderWithController(<AuditGroup />, h.controller);
    await user.click(await screen.findByRole('button', { name: 'Check' }));
    await screen.findByText(/The chain is intact/);

    await user.click(screen.getByRole('button', { name: 'Clear log' }));
    expect(h.inputsOf('guardian:clearAudit')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));

    await waitFor(() => expect(h.inputsOf('guardian:clearAudit')).toHaveLength(1));
    await waitFor(() => expect(toastTitles()).toEqual(['Audit log cleared']));
    expect(await screen.findByText('The audit log was cleared by the user.')).toBeInTheDocument();
    expect(screen.queryByText(/The chain is intact/)).toBeNull();
    h.stop();
  });

  it('reports a clear that failed and keeps what was shown', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:clearAudit': () => {
          throw new Error('in use');
        },
      }),
    });
    renderWithController(<AuditGroup />, h.controller);
    await screen.findByRole('list', { name: 'Newest audit entries' });
    await user.click(screen.getByRole('button', { name: 'Clear log' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Could not clear the audit log']));
    expect(screen.getByRole('list', { name: 'Newest audit entries' })).toBeInTheDocument();
    h.stop();
  });

  it('reads the log again after a clear that failed and forgets the check that went before it: a clear that stopped may have taken part of the log', async () => {
    const user = userEvent.setup();
    let stopped = false;
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:audit': () => ({
          entries: ENTRIES,
          status: stopped
            ? makeStatus({
                healthy: false,
                problem:
                  'The log does not begin where it did: its oldest entries were removed or replaced. (audit-000002.jsonl, line 1)',
              })
            : makeStatus(),
        }),
        'guardian:verifyAudit': () => ({
          ok: true as const,
          entries: 3,
          files: 1,
          firstSeq: 1,
          lastSeq: 3,
        }),
        'guardian:clearAudit': () => {
          stopped = true;
          throw new Error('in use');
        },
      },
    });
    renderWithController(<AuditGroup />, h.controller);
    await user.click(await screen.findByRole('button', { name: 'Check' }));
    await screen.findByText(/The chain is intact/);

    await user.click(screen.getByRole('button', { name: 'Clear log' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));

    await waitFor(() => expect(toastTitles()).toEqual(['Could not clear the audit log']));
    expect(await screen.findByText('Failed its check')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The log does not begin where it did');
    expect(screen.queryByText(/The chain is intact/)).toBeNull();
    h.stop();
  });

  it('is offered again, and succeeds, when the log that a clear left has no entry and has failed: the files went and what was found could not be taken away', async () => {
    const user = userEvent.setup();
    const storage = new MemoryAuditStorage();
    const log = new AuditLog({ storage, now: () => Date.UTC(2026, 11, 18, 14) });
    for (const note of ['one', 'two', 'three']) log.append({ type: 'system', note });
    const file = storage.list()[0] ?? '';
    storage.files.set(file, storage.read(file).replace('"two"', '"changed"'));
    expect(log.verify().ok).toBe(false);
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:audit': () => ({ entries: log.recent(100), status: log.status() }),
        'guardian:clearAudit': () => ({ removed: log.clear() }),
      },
    });
    renderWithController(<AuditGroup />, h.controller);
    expect(await screen.findByText('Failed its check')).toBeInTheDocument();

    storage.failFailureRemoval = true;
    await user.click(screen.getByRole('button', { name: 'Clear log' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Could not clear the audit log']));
    expect(await screen.findByText('Nothing has been recorded yet.')).toBeInTheDocument();
    expect(screen.getByText('Failed its check')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Clear log' })).toBeEnabled();

    clearToasts();
    storage.failFailureRemoval = false;
    await user.click(screen.getByRole('button', { name: 'Clear log' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Audit log cleared']));
    expect(await screen.findByText('The audit log was cleared by the user.')).toBeInTheDocument();
    expect(screen.getByText('Intact at start')).toBeInTheDocument();
    expect(screen.queryByText('Failed its check')).toBeNull();
    h.stop();
  });
});
