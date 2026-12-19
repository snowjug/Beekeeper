import { describe, expect, it } from 'vitest';
import { GuardianSchema } from '@shared/guardian/policy';
import { AuditLog } from '@main/guardian/audit';
import { Guardian, type GateRequest } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { FakeApprovals } from './fakeApprovals';
import { MemoryAuditStorage } from './support';

const START = Date.UTC(2026, 11, 18, 10, 0, 0);

const click: GateRequest = {
  kind: 'input.click',
  summary: 'Click "Save" in Notepad',
  target: { app: 'notepad', label: 'Save' },
};

function setup() {
  const audit = new AuditLog({ storage: new MemoryAuditStorage(), now: () => START });
  const guardian = new Guardian({
    settings: () =>
      GuardianSchema.parse({
        autonomy: 'allow-list',
        appRules: [{ app: 'notepad', access: 'allow' }],
      }),
    audit,
    stop: new EmergencyStop(),
    approvals: new FakeApprovals(),
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const results = (): string[] =>
    audit
      .recent(100)
      .reverse()
      .filter((entry) => entry.type === 'result')
      .map((entry) => `${entry.outcome}${entry.note === undefined ? '' : ` (${entry.note})`}`);
  return { guardian, results };
}

describe('how a step that returned is written down', () => {
  it('is ok when the work did what it was asked, and failed when what it returned says that it did not', async () => {
    const { guardian, results } = setup();
    const task = guardian.beginTask({ taskId: 't1', actor: 'queen' });
    const worked = await task.run(
      click,
      () => Promise.resolve({ failed: false }),
      (value) => value.failed,
    );
    const broke = await task.run(
      click,
      () => Promise.resolve({ failed: true }),
      (value) => value.failed,
    );
    // The work returned both times: what it returned is the caller's to use, and the audit says how it went.
    expect(worked).toMatchObject({ status: 'done', value: { failed: false } });
    expect(broke).toMatchObject({ status: 'done', value: { failed: true } });
    expect(results()).toEqual(['ok', 'failed (the step reported that it did not work)']);
  });

  it('is ok when nobody says otherwise, as it always was', async () => {
    const { guardian, results } = setup();
    const task = guardian.beginTask({ taskId: 't1', actor: 'queen' });
    await task.run(click, () => Promise.resolve({ failed: true }));
    expect(results()).toEqual(['ok']);
  });

  it('is failed, and not ok, when what says that it failed throws', async () => {
    const { guardian, results } = setup();
    const task = guardian.beginTask({ taskId: 't1', actor: 'queen' });
    const ran = await task.run(
      click,
      () => Promise.resolve(1),
      () => {
        throw new Error('the check broke');
      },
    );
    expect(ran).toMatchObject({ status: 'failed' });
    expect(results()).toEqual(['failed (the check broke)']);
  });
});
