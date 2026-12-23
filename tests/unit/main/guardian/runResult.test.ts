import { describe, expect, it } from 'vitest';
import { GuardianSchema } from '@shared/guardian/policy';
import { AuditLog } from '@main/guardian/audit';
import { Guardian, type GateRequest } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { parseScriptReply } from '@main/system/powershell';
import { FakeApprovals } from './fakeApprovals';
import { MemoryAuditStorage } from './support';

const START = Date.UTC(2026, 11, 18, 10, 0, 0);

const click: GateRequest = {
  kind: 'input.click',
  summary: 'Click "Save" in Notepad',
  target: { app: 'notepad', label: 'Save' },
};

function setup() {
  const storage = new MemoryAuditStorage();
  const audit = new AuditLog({ storage, now: () => START });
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
  /** Everything that the log holds, as the entries say it and as the storage has it on its disk. */
  const everything = (): string =>
    `${JSON.stringify(audit.recent(1000))}${[...storage.files.values()].join('')}`;
  return { guardian, results, everything };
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
    expect(ran).toMatchObject({ status: 'failed', message: 'the check broke' });
    // The caller is told what was thrown; the log is told that the step failed, and nothing of the words.
    expect(results()).toEqual(['failed (the step failed)']);
  });
});

// c-adv 171335 F1 [P0]: a step that threw had the message of what it threw written into the note of its result, and a note is what the program wrote, so it was only read for what looks like a secret: a
// helper of Windows that says `api_key: abc` and then the key on the next line left the key in the log. What the log says of a step that threw is a note that the program wrote.
describe('how a step that threw is written down', () => {
  /** What the step threw, and the part of it that must not be in the log. */
  const THROWN = [
    ['api_key: abc\n  ContinuationSecretForTest987', 'ContinuationSecretForTest987'],
    ['password: orchid', 'orchid'],
    ['pin: 4937', 'pin: 4937'],
    ['token=Zq7xK9m2LpWv4NbRfG', 'Zq7xK9m2LpWv4NbRfG'],
    ['Cannot open C:\\Users\\Priya\\Documents\\taxes-2026.pdf', 'Priya'],
    ['a plain sentence that says what went wrong, in the words of the one who threw it', 'plain'],
  ] as const;

  it.each(THROWN)(
    'says that the step failed, and writes no word of what it threw: %j',
    async (message, part) => {
      const { guardian, results, everything } = setup();
      const task = guardian.beginTask({ taskId: 't1', actor: 'queen' });

      const ran = await task.run(click, () => Promise.reject(new Error(message)));

      expect(ran).toMatchObject({ status: 'failed' });
      expect(results()).toEqual(['failed (the step failed)']);
      expect(everything()).not.toContain(part);
    },
  );

  it('still tells the caller what was thrown, in one line, and a step that threw something that is not an error is failed all the same', async () => {
    const { guardian, results } = setup();
    const task = guardian.beginTask({ taskId: 't1', actor: 'queen' });
    const ran = await task.run(click, () => Promise.reject(new Error('first\nsecond')));
    expect(ran).toMatchObject({ status: 'failed', message: 'first second' });
    const odd = await task.run(
      click,
      // The point of the test: a step that rejects with something that is not an Error.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      () => Promise.reject('not an error'),
    );
    expect(odd).toMatchObject({ status: 'failed', message: 'The step failed.' });
    expect(results()).toEqual(['failed (the step failed)', 'failed (the step failed)']);
  });

  it('writes no word of what a helper of Windows said when it failed: the reply of the script is parsed into the error that the step throws', async () => {
    const { guardian, results, everything } = setup();
    const task = guardian.beginTask({ taskId: 't1', actor: 'queen' });
    const secret = 'ContinuationSecretForTest987';
    const reply = JSON.stringify({
      ok: false,
      code: 'failed',
      message: `api_key: abc\n  ${secret}`,
    });

    const ran = await task.run(click, () => {
      parseScriptReply('recycle-bin', reply);
      return Promise.resolve(1);
    });

    expect(ran).toMatchObject({ status: 'failed' });
    expect(results()).toEqual(['failed (the step failed)']);
    expect(everything()).not.toContain(secret);
    expect(everything()).not.toContain('api_key');
  });
});
