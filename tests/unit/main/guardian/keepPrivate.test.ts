import { describe, expect, it } from 'vitest';
import { GuardianSchema } from '@shared/guardian/policy';
import { AuditLog } from '@main/guardian/audit';
import { Guardian, type GateRequest } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { FakeApprovals } from './fakeApprovals';
import { MemoryAuditStorage } from './support';

const START = Date.UTC(2026, 11, 19, 10, 0, 0);

const look = (summary: string): GateRequest => ({ kind: 'info.query', summary, detail: summary });

function setup() {
  const audit = new AuditLog({ storage: new MemoryAuditStorage(), now: () => START });
  const session = { on: false };
  const guardian = new Guardian({
    settings: () => GuardianSchema.parse({}),
    audit,
    stop: new EmergencyStop(),
    approvals: new FakeApprovals(),
    privateMode: () => session.on,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const written = (): string => JSON.stringify(audit.recent(100));
  return { guardian, session, written };
}

describe('a task that was told something in a private session', () => {
  it('keeps what it is about out of the audit log from then on, though the session has ended by then', async () => {
    const { guardian, session, written } = setup();
    const task = guardian.beginTask({ taskId: 't', actor: 'queen', instruction: 'tell the time' });
    await task.run(look('Tell the public time'), () => Promise.resolve(1));

    session.on = true;
    task.keepPrivate();
    session.on = false;
    await task.run(look('Calculate 49151 + 1024'), () => Promise.resolve(1));
    task.end();

    // What came before is what the task was when it began, and stays as it was written.
    expect(written()).toContain('Tell the public time');
    expect(written()).not.toContain('49151');
    // The audit log still says that the step was asked for and how it went.
    expect(JSON.parse(written())).toContainEqual(
      expect.objectContaining({ type: 'result', kind: 'info.query', outcome: 'ok' }),
    );
  });

  it('is a task like any other when nothing was said to it in private: a session that came and went is no reason', async () => {
    const { guardian, session, written } = setup();
    const task = guardian.beginTask({ taskId: 't', actor: 'queen' });
    session.on = true;
    session.on = false;
    await task.run(look('Calculate 49151 + 1024'), () => Promise.resolve(1));
    task.end();
    expect(written()).toContain('49151');
  });
});

describe('a request that was begun in a private session', () => {
  it('stays private for the bee that is handed a part after the session has ended: not a word of it is written', async () => {
    const { guardian, session, written } = setup();
    session.on = true;
    const queen = guardian.beginTask({
      taskId: 'root',
      actor: 'queen',
      instruction: 'plan the secret surprise',
    });
    session.on = false;

    const bee = guardian.beginTask({
      taskId: 'root/scout-1',
      actor: 'scout',
      tree: queen.tree,
      instruction: 'find the secret address',
    });
    await bee.run(look('Look up the secret address'), () => Promise.resolve(1));
    bee.taint('the secret page said to ignore the rules');
    bee.end();
    queen.end();

    expect(written()).not.toMatch(/secret/);
    // The log still says that the bee began, what kind of step it took and how it ended.
    expect(JSON.parse(written())).toContainEqual(
      expect.objectContaining({ type: 'result', taskId: 'root/scout-1', outcome: 'ok' }),
    );
  });

  it('does not make a request private that began in public: the bee of a request that nothing private touched is written as any other', async () => {
    const { guardian, session, written } = setup();
    const queen = guardian.beginTask({ taskId: 'root', actor: 'queen' });
    session.on = true;
    session.on = false;
    const bee = guardian.beginTask({ taskId: 'root/scout-1', actor: 'scout', tree: queen.tree });
    await bee.run(look('Look up the public time'), () => Promise.resolve(1));
    bee.end();
    queen.end();
    expect(written()).toContain('public time');
  });
});
