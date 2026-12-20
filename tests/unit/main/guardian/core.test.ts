import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGuardianCore } from '@main/guardian';
import { createFakeLogger, loggedText } from '../commands/helpers';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'beekeeper-guardian-'));
  folders.push(dir);
  return dir;
}

function logger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe('the guardian core', () => {
  it('keeps one audit log for the whole run and creates nothing until something is recorded', () => {
    const auditDir = join(scratch(), 'audit');
    const core = createGuardianCore({ auditDir, logger: logger() });
    core.stop.trigger('esc');
    expect(existsSync(auditDir)).toBe(false);
    expect(core.audit()).toBe(core.audit());
    expect(core.audit().status()).toMatchObject({ entries: 0, files: 0 });
  });

  it('puts a stop that reached something on record, with who pressed what and how fast', () => {
    const auditDir = join(scratch(), 'audit');
    let time = Date.UTC(2026, 11, 18, 12, 0, 0);
    const core = createGuardianCore({ auditDir, logger: logger(), now: () => time });
    core.stop.register({ id: 'confirmations', cancel: () => 2 });
    core.stop.register({ id: 'speech', cancel: () => undefined });
    time += 5_000;

    core.stop.trigger('esc');

    const [entry, ...rest] = core.audit().recent(10);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      type: 'stop',
      actor: 'esc',
      note: 'cancelled confirmations 2',
      ts: '2026-12-18T12:00:05.000Z',
    });
    expect(typeof entry?.durationMs).toBe('number');
    expect(core.audit().verify()).toMatchObject({ ok: true, entries: 1 });
  });

  it('leaves a stop that found nothing out of the log, so closing the bar adds no noise', () => {
    const auditDir = join(scratch(), 'audit');
    const core = createGuardianCore({ auditDir, logger: logger() });
    core.stop.register({ id: 'confirmations', cancel: () => 0 });
    core.stop.register({ id: 'speech', cancel: () => undefined });
    core.stop.trigger('esc');
    core.stop.trigger('voice');
    expect(core.audit().recent(10)).toEqual([]);
  });

  it('records a stop that an operation refused, and the stop still completes', () => {
    const auditDir = join(scratch(), 'audit');
    const core = createGuardianCore({ auditDir, logger: logger() });
    core.stop.register({
      id: 'stubborn',
      cancel: () => {
        throw new Error('no');
      },
    });
    const result = core.stop.trigger('ui');
    expect(result.failed).toEqual(['stubborn']);
    expect(core.audit().recent(1)[0]?.note).toBe('could not cancel stubborn');
  });

  it('never lets a broken audit folder get in the way of a stop', () => {
    const base = scratch();
    const blocker = join(base, 'not-a-folder');
    writeFileSync(blocker, 'a file where the audit folder should be');
    const log = createFakeLogger();
    const core = createGuardianCore({ auditDir: join(blocker, 'audit'), logger: log });
    core.stop.register({ id: 'task:1', cancel: () => 1 });

    const result = core.stop.trigger('voice');

    expect(result.cancelled).toEqual({ 'task:1': 1 });
    // Of the failure only its kind is written: its message holds the path of the folder.
    expect(log.error).toHaveBeenCalledWith(
      'The stop could not be written to the audit log',
      expect.stringMatching(/^AuditWriteError(?: \||$)/),
    );
    expect(loggedText(log)).not.toContain('not-a-folder');
  });
});
