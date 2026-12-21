import { describe, expect, it } from 'vitest';
import { AuditLog } from '@main/guardian/audit';
import { EmergencyStop } from '@main/guardian/stop';
import { Guardian } from '@main/guardian/gate';
import { GuardianSchema } from '@shared/guardian/policy';
import { forTheLog, forTheRecord } from '@main/guardian/record';
import { FakeApprovals } from './fakeApprovals';
import { MemoryAuditStorage } from './support';

/**
 * c-adv 120851 F1 (P0): a credential that a YAML plain scalar continues on the next line (`api_key: abc` and, indented, the rest) was written to the audit log in plain text by the scanner that looked for the
 * values of names (`redactString`), whose rule on the first fragment of a value was applied before the continuation was read. That scanner is gone (the operator note of 08:00Z: the audit log and the logs fail
 * closed, and keep a text only when everything about it is plain), and what is kept does not depend on a syntax: these are the forms of the report, and the same on one line, with every break and every
 * indent, under each name of it, through the audit log and through the real Guardian, and through the logs.
 */
const SECRET = 'ContinuationSecretForTest987';
const NAMES = ['api_key', 'access_token', 'client_secret'] as const;

const FORMS: ReadonlyArray<readonly [string, (name: string, value: string) => string]> = [
  ['a continuation of two spaces', (n, v) => `${n}: abc\n  ${v}\nuser: bob`],
  ['a continuation of one space', (n, v) => `${n}: abc\n ${v}\nuser: bob`],
  ['a continuation of a tab', (n, v) => `${n}: abc\n\t${v}\nuser: bob`],
  ['a continuation after a break of Windows', (n, v) => `${n}: abc\r\n  ${v}\r\nuser: bob`],
  ['a continuation of a short first fragment', (n, v) => `${n}: a\n  ${v}`],
  ['a continuation of two lines', (n, v) => `${n}: abc\n  def\n  ${v}\nuser: bob`],
  ['the same on one line', (n, v) => `${n}: abc ${v} user: bob`],
  ['the same on one line without the rest', (n, v) => `${n}: abc ${v}`],
  ['a quoted name', (n, v) => `"${n}": abc\n  ${v}\nuser: bob`],
  ['a name in capitals', (n, v) => `${n.toUpperCase()}: abc\n  ${v}\nuser: bob`],
  ['a name in a list', (n, v) => `- ${n}: abc\n  ${v}\n- user: bob`],
];

const LABEL = /^\[[^\]]+, \d+ characters?, not shown, [0-9a-f]{8}\]$/;

describe('a credential that is continued on another line, or written on one, in the audit log and the logs', () => {
  const cases = NAMES.flatMap((name) =>
    FORMS.map(([what, make]) => [`${name}: ${what}`, make(name, SECRET)] as const),
  );

  it.each(cases)('keeps none of it, and keeps a label of it: %s', (_what, text) => {
    const kept = forTheRecord(text);
    expect(kept).not.toContain(SECRET);
    expect(kept).toMatch(LABEL);
  });

  it.each(cases)(
    'keeps none of it in the audit log, in any field of an entry: %s',
    (_what, text) => {
      const storage = new MemoryAuditStorage();
      const log = new AuditLog({ storage, now: () => 0 });
      for (const field of ['summary', 'detail'] as const) {
        const entry = log.append({ type: 'task', [field]: text });
        expect(entry[field]).toMatch(LABEL);
      }
      expect([...storage.files.values()].join('')).not.toContain(SECRET);
    },
  );

  it.each(cases)(
    'keeps none of it when the instruction of a task of the real Guardian is it: %s',
    (_what, text) => {
      const storage = new MemoryAuditStorage();
      const audit = new AuditLog({ storage, now: () => 0 });
      const guardian = new Guardian({
        settings: () => GuardianSchema.parse({}),
        audit,
        stop: new EmergencyStop(),
        approvals: new FakeApprovals(),
        privateMode: () => false,
        protectedPaths: () => [],
      });
      const task = guardian.beginTask({ taskId: 'task-1', actor: 'queen', instruction: text });
      task.end('ok');
      expect(JSON.stringify(audit.recent(100))).not.toContain(SECRET);
      expect([...storage.files.values()].join('')).not.toContain(SECRET);
    },
  );

  it.each(cases)(
    'keeps none of it in the logs, as a text, in a field, or as the message of an error: %s',
    (_what, text) => {
      for (const shape of [
        text,
        [text],
        { note: text },
        { a: [{ value: text }] },
        new Error(text),
      ]) {
        expect(JSON.stringify(forTheLog(shape))).not.toContain(SECRET);
      }
    },
  );
});
