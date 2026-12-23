import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, AuditWriteError, entryHash, GENESIS_HASH } from '@main/guardian/audit';
import { createFolderAuditStorage } from '@main/guardian/auditFiles';
import type { AuditEntry } from '@shared/guardian/audit';
import type { Logger } from '@shared/logger';
import { MemoryAuditStorage } from './support';

const START = Date.UTC(2026, 11, 18, 9, 30, 0);
/** What the log keeps of words that are not plain: a label that says that there was a text and how long, and nothing of it (see `forTheRecord`). */
const WITHHELD = /^\[[^\]]+, \d+ characters?, not shown, [0-9a-f]{8}\]$/;

function setup(options: { maxFileBytes?: number; maxFiles?: number; logger?: Logger } = {}) {
  const storage = new MemoryAuditStorage();
  let time = START;
  const clock = {
    now: () => time,
    tick: (ms = 1000) => {
      time += ms;
    },
  };
  const open = () => new AuditLog({ storage, now: clock.now, ...options });
  return { storage, clock, open, log: open() };
}

function fill(log: AuditLog, clock: { tick: () => void }, count: number): void {
  for (let index = 0; index < count; index += 1) {
    log.append({ type: 'decision', kind: 'input.click', verdict: 'ask', summary: `step ${index}` });
    clock.tick();
  }
}

describe('appending', () => {
  it('numbers entries, stamps the time and chains each hash to the one before', () => {
    const { log, clock } = setup();
    const first = log.append({
      type: 'decision',
      kind: 'input.click',
      verdict: 'deny',
      code: 'read-only',
    });
    clock.tick(2500);
    const second = log.append({ type: 'result', outcome: 'ok', durationMs: 41.6 });

    expect(first).toMatchObject({
      v: 1,
      seq: 1,
      ts: '2026-12-18T09:30:00.000Z',
      prev: GENESIS_HASH,
    });
    expect(second).toMatchObject({
      seq: 2,
      ts: '2026-12-18T09:30:02.500Z',
      prev: first.hash,
      durationMs: 42,
    });
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.hash).not.toBe(first.hash);
  });

  it('writes one JSON object per line and keeps only the fields it was given', () => {
    const { log, storage } = setup();
    log.append({ type: 'stop', actor: 'esc', note: 'cancelled 2 operations' });
    const [name] = storage.list();
    expect(name).toBe('audit-000001.jsonl');
    const line = storage.lines(name ?? '')[0] ?? '';
    const parsed = JSON.parse(line) as AuditEntry;
    expect(Object.keys(parsed).sort()).toEqual(
      ['actor', 'hash', 'note', 'prev', 'seq', 'ts', 'type', 'v'].sort(),
    );
  });

  it('keeps the hash of an entry stable across releases (sha-256 of the ordered JSON)', () => {
    const { log } = setup();
    const entry = log.append({
      type: 'decision',
      taskId: 't1',
      actor: 'queen',
      kind: 'input.click',
      verdict: 'ask',
      code: 'ask-every-time',
      risk: 'medium',
      summary: 'Click Save',
    });
    expect(entry.hash).toBe('20c6e972adb6254fbd32946023b5e589d3212152322348f430a28bf0f35cdaac');
  });

  it('keeps the words of a person or a model when they are plain, and a label of them when they are not: the label says that there was a text and how long, and nothing of it', () => {
    const { log } = setup();
    const entry = log.append({
      type: 'decision',
      summary: 'Type api_key=abcd1234efgh5678 into the box\nthen\u202e press\u200b Enter',
      detail: 'x'.repeat(900),
    });
    expect(entry.summary).toMatch(WITHHELD);
    expect(entry.summary).not.toMatch(/api_key|abcd1234|Enter/);
    expect(entry.detail).toMatch(WITHHELD);
    expect(entry.detail).toContain('900 characters');
    const plain = log.append({ type: 'decision', summary: 'Click Save', detail: 'Open Notepad' });
    expect(plain.summary).toBe('Click Save');
    expect(plain.detail).toBe('Open Notepad');
  });

  it('keeps what the program wrote itself (its note) unless it looks like a secret, and then as a label, drops hidden characters from it and shortens long text', () => {
    const { log } = setup();
    const entry = log.append({
      type: 'decision',
      note: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789',
    });
    expect(entry.note).toMatch(WITHHELD);
    expect(entry.note).not.toContain('abcdefghijklmnop');
    const plain = log.append({ type: 'decision', note: 'autonomy ask -> auto; read-only on' });
    expect(plain.note).toBe('autonomy ask -> auto; read-only on');
    const long = log.append({
      type: 'decision',
      note: `${'x'.repeat(200)}\u202e\u200b${'y'.repeat(400)}`,
    });
    expect(long.note).toHaveLength(300);
    expect(long.note?.endsWith('\u2026')).toBe(true);
    expect(long.note).not.toMatch(/[\u202e\u200b]/);
  });

  it('keeps the kind of a step as it is when Guardian knows it, and as a label when it does not, whatever its shape', () => {
    const { log } = setup();
    expect(log.append({ type: 'decision', kind: 'credential.enter' }).kind).toBe(
      'credential.enter',
    );
    expect(log.append({ type: 'decision', kind: 'input.click' }).kind).toBe('input.click');
    for (const odd of [
      'p&#x61;ssword=hunter2',
      'pin: 4937',
      'made.up',
      'input.clickk',
      'Input.Click',
    ]) {
      const entry = log.append({ type: 'decision', kind: odd });
      expect(entry.kind, odd).toMatch(WITHHELD);
      expect(entry.kind, odd).toMatch(/^\[a kind of action that Guardian does not know, /);
      expect(JSON.stringify(entry), odd).not.toContain(odd);
    }
  });

  it('is said in SECURITY.md as it is: the kind of a step is kept only if Guardian knows it, and no sentence of it says that a model may name a kind', () => {
    const security = readFileSync(join(process.cwd(), 'SECURITY.md'), 'utf8').replace(/\s+/g, ' ');
    expect(security).toContain(
      'The kind of a step is kept only if it is one that Guardian knows (the list of kinds is closed)',
    );
    expect(security).not.toMatch(/kind of a step, which a model may call anything/);
    expect(security).not.toMatch(/kind of a step[^.]*is kept as a name is/);
  });

  it('does not put a secret back together by taking its hidden characters out afterwards', () => {
    for (const sample of [
      'api_\u200bkey=NotARealCredential123456',
      'pass\u202eword=NotARealCredential123456',
      'Bearer AbCdEfGh\u200bIjKlMnOpQr',
      'api_\u180bkey=NotARealCredential123456',
      'Bearer AbCdEfGh\u3164IjKlMnOpQr',
    ]) {
      for (const field of ['summary', 'detail', 'note'] as const) {
        const { log, storage } = setup();
        const entry = log.append({ type: 'decision', [field]: sample });
        // The words of a person are kept as a label, and so is what the program wrote itself when it looks like a secret.
        expect(entry[field], `${field} ${JSON.stringify(sample)}`).toMatch(WITHHELD);
        const onDisk = [...storage.files.values()].join('');
        expect(onDisk).not.toMatch(/NotARealCredential|AbCdEfGh|IjKlMnOpQr/);
      }
    }
  });

  it('refuses to chain an entry that could not be stored and carries on afterwards', () => {
    const { log, storage } = setup();
    const first = log.append({ type: 'system', note: 'opened' });
    storage.failNextAppend = true;
    expect(() => log.append({ type: 'decision', verdict: 'allow' })).toThrow(AuditWriteError);
    const second = log.append({ type: 'decision', verdict: 'allow' });
    expect(second.seq).toBe(2);
    expect(second.prev).toBe(first.hash);
    expect(log.verify()).toMatchObject({ ok: true, entries: 2 });
  });
});

describe('a write that does not end', () => {
  const FILE = 'audit-000001.jsonl';

  it('takes back what a write left in the file when it failed halfway, so that the next entry does not run on after it', () => {
    const { log, storage } = setup();
    log.append({ type: 'system', note: 'opened' });
    storage.tearNextAppend = true;
    expect(() => log.append({ type: 'decision', verdict: 'allow', summary: 'click' })).toThrow(
      AuditWriteError,
    );
    // Not a byte of the entry that could not be stored is left.
    expect(storage.read(FILE).endsWith('\n')).toBe(true);
    expect(storage.lines(FILE)).toHaveLength(1);

    const next = log.append({ type: 'decision', verdict: 'allow', summary: 'click' });
    expect(next.seq).toBe(2);
    expect(log.verify()).toMatchObject({ ok: true, entries: 2 });
    expect(log.recent(1)[0]).toMatchObject({
      type: 'decision',
      verdict: 'allow',
      summary: 'click',
    });
  });

  it('writes nothing more while the end of the file cannot be put right, and puts it right as soon as it can', () => {
    const { log, storage } = setup();
    log.append({ type: 'system', note: 'opened' });
    storage.tearNextAppend = true;
    storage.truncateFails = true;
    expect(() => log.append({ type: 'decision', verdict: 'allow' })).toThrow(AuditWriteError);
    const torn = storage.read(FILE);
    expect(torn.endsWith('\n')).toBe(false);

    // A decision cannot be written after a half line: it would be one line with the half and could not be read.
    expect(() => log.append({ type: 'decision', verdict: 'allow' })).toThrow(AuditWriteError);
    expect(storage.read(FILE)).toBe(torn);

    storage.truncateFails = false;
    expect(log.append({ type: 'decision', verdict: 'allow' }).seq).toBe(2);
    expect(storage.lines(FILE)).toHaveLength(2);
    expect(log.verify()).toMatchObject({ ok: true, entries: 2 });
  });

  it('takes back the half of a first entry in a new file as well', () => {
    const { log, clock, storage } = setup({ maxFileBytes: 400 });
    fill(log, clock, 1);
    storage.tearNextAppend = true;
    expect(() => log.append({ type: 'decision', verdict: 'allow', summary: 'step 1' })).toThrow(
      AuditWriteError,
    );
    expect(storage.list()).toEqual([FILE, 'audit-000002.jsonl']);
    expect(storage.read('audit-000002.jsonl')).toBe('');

    expect(log.append({ type: 'decision', verdict: 'allow', summary: 'step 1' }).seq).toBe(2);
    expect(storage.lines('audit-000002.jsonl')).toHaveLength(1);
    expect(log.verify()).toMatchObject({ ok: true, entries: 2, files: 2 });
  });
});

describe('verify', () => {
  it('passes an untouched log and an empty one', () => {
    const { log, clock } = setup();
    expect(log.verify()).toEqual({ ok: true, entries: 0, files: 0, firstSeq: null, lastSeq: null });
    fill(log, clock, 5);
    expect(log.verify()).toEqual({ ok: true, entries: 5, files: 1, firstSeq: 1, lastSeq: 5 });
  });

  it('finds an entry that was edited', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 4);
    const lines = storage.lines('audit-000001.jsonl');
    lines[2] = (lines[2] ?? '').replace('"verdict":"ask"', '"verdict":"allow"');
    storage.setLines('audit-000001.jsonl', lines);
    expect(log.verify()).toMatchObject({ ok: false, problem: 'hash-mismatch', line: 3 });
  });

  it('finds an entry that was removed', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 4);
    const lines = storage.lines('audit-000001.jsonl');
    lines.splice(1, 1);
    storage.setLines('audit-000001.jsonl', lines);
    expect(log.verify()).toMatchObject({ ok: false, problem: 'sequence-gap', line: 2 });
  });

  it('finds an entry that was inserted or repeated', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 3);
    const lines = storage.lines('audit-000001.jsonl');
    lines.splice(2, 0, lines[1] ?? '');
    storage.setLines('audit-000001.jsonl', lines);
    expect(log.verify()).toMatchObject({ ok: false, problem: 'sequence-gap', line: 3 });
  });

  it('finds lines that were swapped', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 3);
    const lines = storage.lines('audit-000001.jsonl');
    [lines[0], lines[1]] = [lines[1] ?? '', lines[0] ?? ''];
    storage.setLines('audit-000001.jsonl', lines);
    expect(log.verify().ok).toBe(false);
  });

  it('finds an edited entry even when its own hash was recomputed', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 3);
    const lines = storage.lines('audit-000001.jsonl');
    const { hash: _old, ...body } = JSON.parse(lines[1] ?? '') as AuditEntry;
    const forged = { ...body, verdict: 'allow' as const };
    lines[1] = JSON.stringify({ ...forged, hash: entryHash(forged) });
    storage.setLines('audit-000001.jsonl', lines);
    // The forged line is consistent with itself; the entry after it still points at the old hash.
    expect(log.verify()).toMatchObject({ ok: false, problem: 'broken-chain', line: 3 });
  });

  it('finds entries cut off the end while Beekeeper is running', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 4);
    storage.setLines('audit-000001.jsonl', storage.lines('audit-000001.jsonl').slice(0, 2));
    expect(log.verify()).toMatchObject({ ok: false, problem: 'truncated' });
  });

  it('finds entries cut off the start while Beekeeper is running, though what is left is a chain that holds together', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 4);
    expect(log.verify().ok).toBe(true);
    storage.setLines('audit-000001.jsonl', storage.lines('audit-000001.jsonl').slice(1));
    expect(log.verify()).toMatchObject({
      ok: false,
      problem: 'head-missing',
      file: 'audit-000001.jsonl',
      line: 1,
    });
    // The newest entries are all there: it is the start that is gone.
    expect(log.recent(10)).toHaveLength(3);
  });

  it('finds a first file that was taken away while Beekeeper is running, and says nothing of one that rotation took away', () => {
    const { log, clock, storage } = setup({ maxFileBytes: 700, maxFiles: 3 });
    fill(log, clock, 20);
    expect(storage.list()[0]).not.toBe('audit-000001.jsonl');
    // Rotation itself took the oldest files away, and the log still checks out from where it begins now.
    expect(log.verify().ok).toBe(true);
    storage.remove(storage.list()[0] ?? '');
    expect(log.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
  });

  it('finds the first entry replaced by another that is consistent in itself', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 3);
    const lines = storage.lines('audit-000001.jsonl');
    const first = JSON.parse(lines[0] ?? '') as AuditEntry;
    const { hash: _hash, ...body } = { ...first, summary: 'rewritten' };
    lines[0] = JSON.stringify({ ...body, hash: entryHash(body) });
    storage.setLines('audit-000001.jsonl', lines);
    expect(log.verify()).toMatchObject({ ok: false, problem: 'head-missing', line: 1 });
  });

  it('knows where the log begins once it is opened again, and after it was cleared', () => {
    const { log, clock, storage, open } = setup({ maxFileBytes: 700, maxFiles: 3 });
    fill(log, clock, 20);
    const reopened = open();
    expect(reopened.verify().ok).toBe(true);
    const name = storage.list()[0] ?? '';
    storage.setLines(name, storage.lines(name).slice(1));
    expect(reopened.verify()).toMatchObject({ ok: false, problem: 'head-missing' });

    const cleared = setup();
    fill(cleared.log, cleared.clock, 3);
    cleared.log.clear();
    fill(cleared.log, cleared.clock, 3);
    expect(cleared.log.verify().ok).toBe(true);
    cleared.storage.setLines(
      'audit-000001.jsonl',
      cleared.storage.lines('audit-000001.jsonl').slice(1),
    );
    expect(cleared.log.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
  });

  it('finds a first entry that does not start the chain', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 2);
    const lines = storage.lines('audit-000001.jsonl');
    const first = JSON.parse(lines[0] ?? '') as AuditEntry;
    first.prev = 'f'.repeat(64);
    lines[0] = JSON.stringify(first);
    storage.setLines('audit-000001.jsonl', lines);
    expect(log.verify()).toMatchObject({ ok: false, problem: 'broken-chain', line: 1 });
  });

  it.each([
    ['garbage', 'this is not json', 'bad-line'],
    ['an array', '[1,2,3]', 'bad-entry'],
    ['the wrong version', JSON.stringify({ v: 2, seq: 1 }), 'bad-entry'],
    [
      'an unknown event type',
      JSON.stringify({
        v: 1,
        seq: 1,
        ts: 'x',
        type: 'party',
        prev: '0'.repeat(64),
        hash: '1'.repeat(64),
      }),
      'bad-entry',
    ],
  ])('reports %s as %s', (_name, line, problem) => {
    const { log, storage } = setup();
    storage.setLines('audit-000001.jsonl', [line]);
    expect(log.verify()).toMatchObject({ ok: false, problem, file: 'audit-000001.jsonl', line: 1 });
  });

  describe('an entry whose fields are not of the type that they are written as', () => {
    /** A well-formed entry, one of whose fields is replaced: the hash is not what is looked at first. */
    function withField(field: string, value: unknown) {
      const { log, storage, clock } = setup();
      const entry = log.append({ type: 'decision', kind: 'input.click', verdict: 'allow' });
      clock.tick();
      storage.setLines('audit-000001.jsonl', [JSON.stringify({ ...entry, [field]: value })]);
      return { log, storage, reopened: new AuditLog({ storage, now: clock.now }) };
    }

    it.each([
      ['a note that is an object', 'note', { corrupt: true }],
      ['a summary that is a number', 'summary', 7],
      ['a detail that is a list', 'detail', ['a']],
      ['a task id that is not text', 'taskId', 12],
      ['an actor that is not text', 'actor', null],
      ['a kind that is not text', 'kind', {}],
      ['a code that is not text', 'code', false],
      ['a risk that is not text', 'risk', 1],
      ['a verdict that none of the three', 'verdict', 'maybe'],
      ['an outcome that none of the known', 'outcome', 'exploded'],
      ['a duration that is not a number', 'durationMs', '5'],
      ['a field that no entry has', 'extra', 'hello'],
    ])(
      'is reported as an entry of the wrong shape, and is not handed on to be shown: %s',
      (_what, field, value) => {
        const { reopened } = withField(field, value);
        expect(reopened.verify()).toMatchObject({ ok: false, problem: 'bad-entry', line: 1 });
        expect(reopened.status().healthy).toBe(false);
        expect(reopened.recent(10)).toEqual([]);
      },
    );

    it('still hands on an entry whose fields are all as written', () => {
      const { log, storage, clock } = setup();
      log.append({
        type: 'result',
        taskId: 't',
        actor: 'queen',
        kind: 'input.click',
        verdict: 'allow',
        code: 'autonomous',
        risk: 'low',
        outcome: 'ok',
        summary: 'Click Save',
        detail: 'ok',
        durationMs: 12,
        note: 'n',
      });
      const reopened = new AuditLog({ storage, now: clock.now });
      expect(reopened.verify()).toMatchObject({ ok: true, entries: 1 });
      expect(reopened.recent(10)).toHaveLength(1);
    });
  });
});

describe('rotation', () => {
  it('starts a new file when the current one is full and keeps the chain across files', () => {
    const { log, clock, storage } = setup({ maxFileBytes: 700, maxFiles: 50 });
    fill(log, clock, 12);
    expect(storage.list().length).toBeGreaterThan(2);
    expect(storage.list()[0]).toBe('audit-000001.jsonl');
    expect(storage.list()[1]).toBe('audit-000002.jsonl');
    expect(log.verify()).toMatchObject({ ok: true, entries: 12 });
  });

  it('never puts an entry that does not fit in an empty file into the next one', () => {
    const { log, storage } = setup({ maxFileBytes: 50 });
    log.append({ type: 'system', note: 'one' });
    expect(storage.list()).toEqual(['audit-000001.jsonl']);
    log.append({ type: 'system', note: 'two' });
    expect(storage.list()).toEqual(['audit-000001.jsonl', 'audit-000002.jsonl']);
    expect(log.verify()).toMatchObject({ ok: true, entries: 2 });
  });

  it('deletes the oldest files beyond the limit and still verifies what is left', () => {
    const { log, clock, storage } = setup({ maxFileBytes: 700, maxFiles: 3 });
    fill(log, clock, 20);
    expect(storage.list()).toHaveLength(3);
    expect(storage.list()[0]).not.toBe('audit-000001.jsonl');
    const result = log.verify();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.firstSeq).toBeGreaterThan(1);
      expect(result.lastSeq).toBe(20);
    }
  });

  it('finds a file that was deleted from the middle', () => {
    const { log, clock, storage } = setup({ maxFileBytes: 700, maxFiles: 50 });
    fill(log, clock, 12);
    storage.remove('audit-000002.jsonl');
    expect(log.verify()).toMatchObject({ ok: false, problem: 'sequence-gap' });
  });

  describe('when it lets the oldest file go', () => {
    /** Two entries to a file, and two files kept: four entries are two full files. */
    const small = () => setup({ maxFileBytes: 600, maxFiles: 2 });
    const add = (log: AuditLog): AuditEntry => log.append({ type: 'system', note: 'x' });

    it('does not take what the next file now begins with for where it began: an entry that was removed from it is still missing', () => {
      const { log, storage } = small();
      for (let index = 0; index < 4; index += 1) add(log);
      const [first, second] = storage.list() as [string, string];
      expect(storage.lines(second)).toHaveLength(2);
      // The first entry of the second file is removed: the check says so while the file before it is there to show the gap.
      storage.setLines(second, storage.lines(second).slice(1));
      expect(log.verify().ok).toBe(false);

      add(log);
      add(log);
      expect(storage.list()).not.toContain(first);
      expect(log.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
    });

    it('does not either when the entry was removed while Beekeeper was closed', () => {
      const { log, storage, open } = small();
      for (let index = 0; index < 4; index += 1) add(log);
      const [first, second] = storage.list() as [string, string];
      storage.setLines(second, storage.lines(second).slice(1));

      const reopened = open();
      expect(reopened.status().healthy).toBe(false);
      add(reopened);
      add(reopened);
      expect(storage.list()).not.toContain(first);
      expect(reopened.verify().ok).toBe(false);
    });

    it('goes on from the entry that the next file was made with, and from the one it was found with when the log was opened', () => {
      const { log, storage, open } = small();
      for (let index = 0; index < 4; index += 1) add(log);
      const reopened = open();
      // The file that goes is the first of two that this log was opened with: what the second begins with was found then.
      add(reopened);
      expect(storage.list()).toHaveLength(2);
      expect(reopened.verify()).toMatchObject({ ok: true, firstSeq: 3, lastSeq: 5 });
      for (let index = 0; index < 5; index += 1) add(reopened);
      expect(storage.list()).toHaveLength(2);
      expect(reopened.verify()).toMatchObject({ ok: true, lastSeq: 10 });
      // The files that are left were made by it, and what they begin with is what they were made with.
      const [oldest] = storage.list() as [string];
      storage.setLines(oldest, storage.lines(oldest).slice(1));
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
    });

    it('does not take the first entry that is written into a file that was emptied for the one it began with', () => {
      const { log, storage } = small();
      for (let index = 0; index < 4; index += 1) add(log);
      const [first, second] = storage.list() as [string, string];
      // The second file (entries 3 and 4) is emptied while Beekeeper runs, and the next entry is written into it.
      storage.files.set(second, '');
      add(log);
      expect(log.verify()).toMatchObject({ ok: false, problem: 'sequence-gap' });

      add(log);
      add(log);
      expect(storage.list()).not.toContain(first);
      // The file that is left begins with entry 5, and the log is held to what that file was made with: entry 3.
      expect(log.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
    });

    it('does not either when the log was opened again before the file was emptied', () => {
      const { log, storage, open } = small();
      for (let index = 0; index < 4; index += 1) add(log);
      const reopened = open();
      const [first, second] = storage.list() as [string, string];
      storage.files.set(second, '');
      add(reopened);
      add(reopened);
      add(reopened);
      expect(storage.list()).not.toContain(first);
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
    });
  });
});

describe('reading back', () => {
  it('lists the newest entries first, across files, up to the limit', () => {
    const { log, clock } = setup({ maxFileBytes: 700, maxFiles: 50 });
    fill(log, clock, 10);
    const newest = log.recent(4);
    expect(newest.map((entry) => entry.seq)).toEqual([10, 9, 8, 7]);
    expect(log.recent(100)).toHaveLength(10);
  });

  it('skips lines it cannot read', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 3);
    storage.files.set('audit-000001.jsonl', `${storage.read('audit-000001.jsonl')}garbage\n`);
    expect(log.recent(10).map((entry) => entry.seq)).toEqual([3, 2, 1]);
  });

  it('reports the size and the newest time', () => {
    const { log, clock } = setup();
    expect(log.status()).toMatchObject({
      entries: 0,
      files: 0,
      lastSeq: 0,
      lastAt: null,
      healthy: true,
    });
    fill(log, clock, 3);
    const status = log.status();
    expect(status).toMatchObject({
      entries: 3,
      files: 1,
      lastSeq: 3,
      healthy: true,
      problem: null,
    });
    expect(status.bytes).toBeGreaterThan(300);
    expect(status.lastAt).toBe('2026-12-18T09:30:02.000Z');
  });
});

describe('opening an existing log', () => {
  it('carries on where it stopped', () => {
    const { log, clock, open } = setup();
    fill(log, clock, 3);
    const lastHash = log.recent(1)[0]?.hash;
    const reopened = open();
    const next = reopened.append({ type: 'system', note: 'opened again' });
    expect(next.seq).toBe(4);
    expect(next.prev).toBe(lastHash);
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 4 });
    expect(reopened.status().healthy).toBe(true);
  });

  it('says so when the log fails its check, and keeps what was there', () => {
    const { log, clock, open, storage } = setup();
    fill(log, clock, 4);
    const lines = storage.lines('audit-000001.jsonl');
    lines[1] = (lines[1] ?? '').replace('step 1', 'step X');
    storage.setLines('audit-000001.jsonl', lines);

    const reopened = open();
    const status = reopened.status();
    expect(status.healthy).toBe(false);
    expect(status.problem).toContain('changed after it was written');
    expect(status.problem).toContain('line 2');
    expect(storage.lines('audit-000001.jsonl')).toHaveLength(4);

    const next = reopened.append({ type: 'system', note: 'still running' });
    expect(next.seq).toBe(5);
    expect(reopened.verify().ok).toBe(false);
    expect(log.verify().ok).toBe(false);
  });
});

describe('opening a log whose last write did not end', () => {
  const FILE = 'audit-000001.jsonl';
  const HALF = '{"v":1,"seq":9,"ts":"2026-12-18T09:3';

  it('takes off the half of an entry that was being written, says so in the log, and goes on with a chain that holds', () => {
    const { log, clock, storage, open } = setup();
    fill(log, clock, 2);
    storage.files.set(FILE, `${storage.read(FILE)}${HALF}`);

    const reopened = open();
    expect(reopened.status()).toMatchObject({ healthy: true, problem: null });
    expect(storage.read(FILE).endsWith('\n')).toBe(true);
    expect(storage.read(FILE)).not.toContain(HALF);
    // The note is the third entry, so that what was taken off is not taken off without a trace.
    const note = reopened.recent(1)[0];
    expect(note).toMatchObject({ seq: 3, type: 'system', actor: 'guardian' });
    expect(note?.note).toContain('half written');

    expect(reopened.append({ type: 'decision', verdict: 'allow' }).seq).toBe(4);
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 4, firstSeq: 1, lastSeq: 4 });
  });

  it('takes the whole of a first entry that was cut off in a new file, and begins the chain again', () => {
    const { storage, open } = setup();
    storage.files.set(FILE, HALF);
    const reopened = open();
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 1, firstSeq: 1 });
    expect(reopened.recent(1)[0]).toMatchObject({ seq: 1, prev: GENESIS_HASH, type: 'system' });
  });

  it('puts the line break back after a last entry that is whole, and keeps the entry', () => {
    const { log, clock, storage, open } = setup();
    fill(log, clock, 2);
    storage.files.set(FILE, storage.read(FILE).trimEnd());

    const reopened = open();
    expect(storage.read(FILE).endsWith('\n')).toBe(true);
    expect(reopened.recent(5).map((entry) => entry.seq)).toEqual([2, 1]);
    expect(reopened.append({ type: 'decision', verdict: 'allow' }).seq).toBe(3);
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 3 });
  });

  it('writes nothing while the half of an entry cannot be taken off, and carries on once it can', () => {
    const { log, clock, storage, open } = setup();
    fill(log, clock, 2);
    storage.files.set(FILE, `${storage.read(FILE)}${HALF}`);
    storage.truncateFails = true;

    const reopened = open();
    expect(reopened.status().healthy).toBe(false);
    const before = storage.read(FILE);
    expect(() => reopened.append({ type: 'decision', verdict: 'allow' })).toThrow(AuditWriteError);
    expect(storage.read(FILE)).toBe(before);

    storage.truncateFails = false;
    expect(reopened.append({ type: 'decision', verdict: 'allow' }).seq).toBe(3);
    expect(storage.lines(FILE)).toHaveLength(3);
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 3 });
  });

  it('lets a log go that was held for such a half of an entry, when it can be taken off while the log runs', () => {
    const { log, clock, storage, open } = setup();
    fill(log, clock, 2);
    storage.files.set(FILE, `${storage.read(FILE)}${HALF}`);
    storage.truncateFails = true;
    const held = open();
    expect(held.status().healthy).toBe(false);

    storage.truncateFails = false;
    expect(held.append({ type: 'decision', verdict: 'allow' }).seq).toBe(3);
    expect(held.append({ type: 'decision', verdict: 'allow' }).seq).toBe(4);
    expect(held.status().healthy).toBe(true);
    // The record goes on with the entries, as it does for a log that was never held: a log that is opened after this one
    // is not found to hold entries that this one wrote and did not name.
    expect(JSON.parse(storage.anchor ?? 'null')).toMatchObject({ tail: { seq: 4 } });
    const again = open();
    expect(again.status().healthy).toBe(true);
    expect(again.verify()).toMatchObject({ ok: true, entries: 4 });
  });

  it('leaves a line that has its end alone, however damaged it is: that is for the check to report', () => {
    const { log, clock, storage, open } = setup();
    fill(log, clock, 2);
    storage.files.set(FILE, `${storage.read(FILE)}${HALF}\n`);
    const reopened = open();
    expect(storage.read(FILE)).toContain(HALF);
    expect(reopened.status().healthy).toBe(false);
    expect(reopened.verify()).toMatchObject({ ok: false, problem: 'bad-line', line: 3 });
  });
});

describe('the record of where the log begins and ends', () => {
  const FILE = 'audit-000001.jsonl';
  const small = (logger?: Logger) =>
    setup({ maxFileBytes: 600, maxFiles: 2, ...(logger === undefined ? {} : { logger }) });
  const loggerOf = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
  const add = (log: AuditLog): AuditEntry => log.append({ type: 'system', note: 'x' });
  const mark = (entry: AuditEntry) => ({ seq: entry.seq, hash: entry.hash });
  const written = (storage: MemoryAuditStorage): unknown => JSON.parse(storage.anchor ?? 'null');
  const cutOffTheEnd = (storage: MemoryAuditStorage, count = 1): void =>
    storage.setLines(FILE, storage.lines(FILE).slice(0, -count));

  it('is written with the first entry and follows the newest one', () => {
    const { log, storage } = setup();
    expect(storage.anchor).toBeNull();
    const first = add(log);
    expect(written(storage)).toEqual({ v: 1, head: mark(first), tail: mark(first) });
    add(log);
    add(log);
    const newest = add(log);
    expect(written(storage)).toEqual({ v: 1, head: mark(first), tail: mark(newest) });
  });

  describe('finds what was cut off the ends of the log while Beekeeper was closed', () => {
    it('the newest entries', () => {
      const { log, storage, open, clock } = setup();
      fill(log, clock, 4);
      cutOffTheEnd(storage);
      const reopened = open();
      expect(reopened.status().healthy).toBe(false);
      expect(reopened.status().problem).toContain('newest entries are missing');
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'truncated' });
    });

    it('the oldest entry', () => {
      const { log, storage, open, clock } = setup();
      fill(log, clock, 4);
      storage.setLines(FILE, storage.lines(FILE).slice(1));
      const reopened = open();
      expect(reopened.status().healthy).toBe(false);
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
    });

    it('all of it: every file taken away leaves a log that is shorter than it was', () => {
      const { log, storage, open, clock } = setup({ maxFileBytes: 700, maxFiles: 50 });
      fill(log, clock, 10);
      storage.files.clear();
      const reopened = open();
      expect(reopened.status().healthy).toBe(false);
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'truncated' });
      // A log that is begun again in its place is not the one that was there.
      clock.tick();
      add(reopened);
      expect(reopened.verify().ok).toBe(false);
    });

    it('the newest entry, replaced by another that is consistent in itself', () => {
      const { log, storage, open, clock } = setup();
      fill(log, clock, 4);
      const lines = storage.lines(FILE);
      const { hash: _hash, ...body } = {
        ...(JSON.parse(lines[3] ?? '') as AuditEntry),
        note: 'new',
      };
      lines[3] = JSON.stringify({ ...body, hash: entryHash(body) });
      storage.setLines(FILE, lines);
      expect(log.verify()).toMatchObject({ ok: false, problem: 'hash-mismatch', line: 4 });
      expect(open().verify()).toMatchObject({ ok: false, problem: 'hash-mismatch', line: 4 });
    });

    it('and what was cut off while it was running, from the end of a log that has gone through its files', () => {
      const { log, storage, clock } = setup({ maxFileBytes: 700, maxFiles: 3 });
      fill(log, clock, 20);
      const newest = storage.list().at(-1) ?? '';
      storage.setLines(newest, storage.lines(newest).slice(0, -1));
      expect(log.verify()).toMatchObject({ ok: false, problem: 'truncated' });
    });
  });

  describe('finds what was added to the end of the log that it did not write', () => {
    /** Entries chained after `last`, as whoever can write to the files could make them: each is right in itself. */
    const forge = (storage: MemoryAuditStorage, last: AuditEntry, count: number): void => {
      let previous = last;
      for (let index = 0; index < count; index += 1) {
        const { hash: _hash, ...body } = {
          ...previous,
          seq: previous.seq + 1,
          prev: previous.hash,
          note: `forged ${index}`,
        };
        previous = { ...body, hash: entryHash(body) };
        storage.append(FILE, `${JSON.stringify(previous)}\n`);
      }
    };

    it('two entries after the newest one are found when the log is opened', () => {
      const { log, storage, open, clock } = setup();
      fill(log, clock, 2);
      forge(storage, add(log), 2);

      const reopened = open();
      expect(reopened.status().healthy).toBe(false);
      expect(reopened.status().problem).toContain('added to the end of the log');
    });

    it('and are not taken up into the record, whatever follows: not by the check, nor by the next start', () => {
      const { log, storage, open, clock } = setup();
      fill(log, clock, 2);
      forge(storage, add(log), 2);
      const before = storage.anchor;

      const reopened = open();
      // While it runs no entry may follow the newest one that the log wrote, so the check names the first of them, and
      // when it was opened the one that a stop can leave was let by, so that what it said was the entry after it.
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'extra-entries', line: 4 });
      expect(reopened.status().problem).toContain('line 5');
      expect(storage.anchor).toBe(before);
      expect(open().status().healthy).toBe(false);
    });

    it('one entry after the newest one is found while Beekeeper runs, since each entry is noted before the next is written', () => {
      const { log, storage, clock } = setup();
      fill(log, clock, 2);
      forge(storage, add(log), 1);
      expect(log.verify()).toMatchObject({ ok: false, problem: 'extra-entries', line: 4 });
      expect(log.status().healthy).toBe(false);
    });
  });

  it('keeps what was found until the log is cleared: more entries, or another start, do not make it right', () => {
    const { log, storage, open, clock } = setup();
    fill(log, clock, 4);
    cutOffTheEnd(storage);
    const reopened = open();
    const before = storage.anchor;
    expect(reopened.verify().ok).toBe(false);

    clock.tick();
    add(reopened);
    add(reopened);
    add(reopened);
    expect(reopened.verify().ok).toBe(false);
    expect(reopened.status().healthy).toBe(false);
    // What was written down is not moved by a log that has failed its check.
    expect(storage.anchor).toBe(before);
    expect(open().verify().ok).toBe(false);
    expect(open().status().healthy).toBe(false);

    reopened.clear();
    expect(reopened.verify().ok).toBe(true);
    expect(reopened.status().healthy).toBe(true);
    expect(open().status().healthy).toBe(true);
  });

  describe('a log that a check has found failing while Beekeeper runs', () => {
    it('stays failed when rotation takes the file that held the change away, and when it is opened again, until it is cleared', () => {
      const { log, storage, open } = setup({ maxFileBytes: 1, maxFiles: 2 });
      add(log);
      add(log);
      expect(log.verify().ok).toBe(true);
      expect(log.status().healthy).toBe(true);
      const [oldest] = storage.list() as [string];
      storage.files.set(oldest, storage.read(oldest).replace('"x"', '"changed"'));
      expect(log.verify()).toMatchObject({ ok: false, problem: 'hash-mismatch' });
      const before = storage.anchor;

      add(log);
      expect(storage.list()).not.toContain(oldest);
      expect(log.verify().ok).toBe(false);
      expect(log.status().healthy).toBe(false);
      expect(storage.anchor).toBe(before);

      const reopened = open();
      expect(reopened.status().healthy).toBe(false);
      expect(reopened.verify().ok).toBe(false);

      reopened.clear();
      expect(reopened.verify().ok).toBe(true);
      expect(reopened.status().healthy).toBe(true);
      expect(open().status().healthy).toBe(true);
    });

    it('does not move the record for the entries that follow, as for a log that failed when it was opened', () => {
      const { log, storage, clock } = setup();
      fill(log, clock, 4);
      const before = storage.anchor;
      cutOffTheEnd(storage);
      expect(log.verify()).toMatchObject({ ok: false, problem: 'truncated' });

      clock.tick();
      add(log);
      expect(storage.anchor).toBe(before);
      expect(log.verify().ok).toBe(false);
    });

    it('says so once, and keeps the first thing that was found', () => {
      const logger = loggerOf();
      const { log, storage, clock } = setup({ logger });
      fill(log, clock, 4);
      const lines = storage.lines(FILE);
      storage.setLines(FILE, [
        lines[0] ?? '',
        (lines[1] ?? '').replace('"verdict":"ask"', '"verdict":"allow"'),
        ...lines.slice(2),
      ]);
      expect(log.verify()).toMatchObject({ ok: false, problem: 'hash-mismatch' });
      storage.setLines(FILE, lines.slice(0, 2));
      expect(log.verify()).toMatchObject({ ok: false, problem: 'truncated' });
      expect(log.verify().ok).toBe(false);

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(log.status().problem).toContain('changed after it was written');
    });

    it('does not hold a last line that is waiting to be put right against the log, and goes on writing the record', () => {
      const { log, storage } = setup();
      add(log);
      storage.tearNextAppend = true;
      storage.truncateFails = true;
      expect(() => add(log)).toThrow(AuditWriteError);
      expect(log.verify()).toMatchObject({ ok: false, problem: 'bad-line' });
      expect(log.status().healthy).toBe(true);

      storage.truncateFails = false;
      const second = add(log);
      expect(second.seq).toBe(2);
      expect(log.verify()).toMatchObject({ ok: true, entries: 2 });
      expect(log.status().healthy).toBe(true);
      expect(written(storage)).toMatchObject({ tail: mark(second) });
    });
  });

  it('takes an entry that was written when the log stopped, and whose record was not, for what it is, and catches up when it is opened', () => {
    const { log, storage, clock } = setup();
    add(log);
    add(log);
    let files = new Map<string, string>();
    let record: string | null = null;
    storage.beforeWriteAnchor = () => {
      files = new Map(storage.files);
      record = storage.anchor;
    };
    const third = add(log);

    // What the stop left: three entries, and a record of two. No step ran on the third: the stop came before add returned.
    const found = new MemoryAuditStorage();
    for (const [name, text] of files) found.files.set(name, text);
    found.anchor = record;
    expect(written(found)).toMatchObject({ tail: { seq: 2 } });
    clock.tick();
    const reopened = new AuditLog({ storage: found, now: clock.now });
    expect(reopened.status()).toMatchObject({ healthy: true, lastSeq: 3 });
    expect(reopened.verify()).toMatchObject({ ok: true, lastSeq: 3 });
    expect(written(found)).toMatchObject({ tail: mark(third) });
    cutOffTheEnd(found);
    expect(new AuditLog({ storage: found, now: clock.now }).verify()).toMatchObject({
      ok: false,
      problem: 'truncated',
    });
  });

  describe('when the record cannot be written', () => {
    it('does not keep the entry that the record could not name: it is taken back, nothing is chained to it, and the next entry goes on from the one before', () => {
      const logger = loggerOf();
      const { log, storage } = setup({ logger });
      const first = add(log);
      const second = add(log);
      storage.failNextAnchorWrite = true;

      expect(() => add(log)).toThrow(AuditWriteError);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(storage.lines(FILE)).toHaveLength(2);
      expect(written(storage)).toEqual({ v: 1, head: mark(first), tail: mark(second) });
      expect(log.verify()).toMatchObject({ ok: true, entries: 2, lastSeq: 2 });
      expect(log.status()).toMatchObject({ healthy: true, entries: 2, lastSeq: 2 });

      const third = add(log);
      expect(third).toMatchObject({ seq: 3, prev: second.hash });
      expect(written(storage)).toEqual({ v: 1, head: mark(first), tail: mark(third) });
      expect(log.verify()).toMatchObject({ ok: true, entries: 3, lastSeq: 3 });
    });

    it('takes back the first entry of a new file as well, and begins the file again with the next', () => {
      const { log, storage } = small();
      add(log);
      add(log);
      storage.failNextAnchorWrite = true;
      expect(() => add(log)).toThrow(AuditWriteError);
      expect(storage.lines(FILE)).toHaveLength(2);
      expect(storage.read('audit-000002.jsonl')).toBe('');

      expect(add(log).seq).toBe(3);
      expect(storage.lines('audit-000002.jsonl')).toHaveLength(1);
      expect(log.verify()).toMatchObject({ ok: true, entries: 3, files: 2 });
    });

    it('refuses every entry for as long as it cannot, and writes again as soon as it can', () => {
      const { log, storage } = setup();
      add(log);
      storage.failAnchorWrites = true;
      for (let index = 0; index < 3; index += 1) {
        expect(() => add(log)).toThrow(AuditWriteError);
      }
      expect(storage.lines(FILE)).toHaveLength(1);

      storage.failAnchorWrites = false;
      expect(add(log).seq).toBe(2);
      expect(log.verify()).toMatchObject({ ok: true, entries: 2 });
    });

    it('writes nothing more while what it could not name cannot be taken back, and takes it back as soon as it can', () => {
      const { log, storage } = setup();
      add(log);
      storage.failNextAnchorWrite = true;
      storage.truncateFails = true;
      expect(() => add(log)).toThrow(AuditWriteError);
      expect(storage.lines(FILE)).toHaveLength(2);

      expect(() => add(log)).toThrow(AuditWriteError);
      expect(storage.lines(FILE)).toHaveLength(2);

      storage.truncateFails = false;
      expect(add(log).seq).toBe(2);
      expect(storage.lines(FILE)).toHaveLength(2);
      expect(log.verify()).toMatchObject({ ok: true, entries: 2 });
    });

    it('writes nothing for the first entry of a log, and says so', () => {
      const logger = loggerOf();
      const { log, storage } = setup({ logger });
      storage.failNextAnchorWrite = true;
      expect(() => add(log)).toThrow(AuditWriteError);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(storage.read(FILE)).toBe('');
      expect(storage.anchor).toBeNull();
      expect(log.verify()).toMatchObject({ ok: true, entries: 0 });

      const first = add(log);
      expect(first).toMatchObject({ seq: 1 });
      expect(written(storage)).toEqual({ v: 1, head: mark(first), tail: mark(first) });
    });

    it.each([1, 2, 3])(
      'leaves no entry that a step could have run on and that can be cut off without a trace, though the record cannot be written after the first %i entries',
      (recorded) => {
        const { log, storage, open } = setup();
        const acknowledged: AuditEntry[] = [];
        for (let index = 1; index <= 5; index += 1) {
          storage.failAnchorWrites = index > recorded;
          try {
            acknowledged.push(add(log));
          } catch (error) {
            expect(error).toBeInstanceOf(AuditWriteError);
          }
        }
        storage.failAnchorWrites = false;
        expect(acknowledged.length).toBeGreaterThanOrEqual(recorded);

        // The log is cut off while Beekeeper is closed: the newest entry that add returned, and everything after it.
        const newest = acknowledged.at(-1)?.seq ?? 0;
        const kept = storage
          .lines(FILE)
          .filter((line) => (JSON.parse(line) as AuditEntry).seq < newest);
        storage.setLines(FILE, kept);
        expect(open().verify()).toMatchObject({ ok: false });
      },
    );
  });

  // A record that is not there is another matter, and is made again (below): that it could not be looked at is not that it
  // was not there.
  describe('when the record cannot be read', () => {
    it('holds the log as failed, and makes no record over it, so that what was cut off the end is not forgotten', () => {
      const logger = loggerOf();
      const { log, storage, open } = setup({ logger });
      add(log);
      add(log);
      add(log);
      const kept = storage.anchor;
      cutOffTheEnd(storage);
      storage.failAnchorReads = true;
      logger.warn.mockClear();

      const reopened = open();

      expect(reopened.status().healthy).toBe(false);
      expect(reopened.status().problem).toContain('could not be read');
      expect(reopened.status().problem).not.toContain('failed a check');
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'unreadable-record' });
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('could not be read, so the log is held as failed'),
        expect.any(String),
      );
      // What it could not read is left as it is, and no note says that a record was made.
      expect(storage.anchor).toBe(kept);
      expect(reopened.recent(10)).toHaveLength(2);

      // The record named the entry that was cut off: when it can be read again, that is found.
      storage.failAnchorReads = false;
      expect(open().verify()).toMatchObject({ ok: false, problem: 'truncated' });
    });

    it('holds a log that has nothing in it as well', () => {
      const { storage, open } = setup();
      storage.failAnchorReads = true;
      expect(open().status().healthy).toBe(false);
    });

    it('goes on writing entries, beyond a record that it leaves as it is, as a log that failed its check does', () => {
      const { log, storage, open } = setup();
      add(log);
      const kept = storage.anchor;
      storage.failAnchorReads = true;
      const reopened = open();

      expect(add(reopened).seq).toBe(2);
      expect(storage.anchor).toBe(kept);
      expect(reopened.status()).toMatchObject({ healthy: false, entries: 2 });
    });

    it('ends when the log is cleared, whatever could not be read, and the record is made with the first entry', () => {
      const { log, storage, open } = setup();
      add(log);
      storage.failAnchorReads = true;
      const reopened = open();
      expect(reopened.status().healthy).toBe(false);

      reopened.clear();

      expect(reopened.status()).toMatchObject({ healthy: true, problem: null, entries: 1 });
      storage.failAnchorReads = false;
      expect(open().verify()).toMatchObject({ ok: true, entries: 1 });
      expect(open().status().healthy).toBe(true);
    });
  });

  describe.each([
    ['missing', null],
    ['not a record', 'this is not json'],
    ['of another shape', JSON.stringify({ v: 1, head: 'one', tail: 'two' })],
    [
      'of a log that cannot be: it begins after it ends',
      JSON.stringify({
        v: 1,
        head: { seq: 5, hash: 'a'.repeat(64) },
        tail: { seq: 2, hash: 'b'.repeat(64) },
      }),
    ],
    [
      'of a stop in the middle of something that is not there',
      JSON.stringify({
        v: 1,
        head: { seq: 1, hash: 'a'.repeat(64) },
        pruning: { seq: 1, hash: 'c'.repeat(64) },
        tail: { seq: 2, hash: 'b'.repeat(64) },
      }),
    ],
  ] as const)('when the record is %s', (_what, text) => {
    it('makes it again, says so in the log, and holds the log to it from then on', () => {
      const logger = loggerOf();
      const { log, storage, open, clock } = setup({ logger });
      fill(log, clock, 3);
      storage.anchor = text;

      const reopened = open();
      expect(reopened.status().healthy).toBe(true);
      const [note] = reopened.recent(1);
      expect(note).toMatchObject({ seq: 4, type: 'system', actor: 'guardian' });
      expect(note?.note).toContain('no usable record');
      expect(note?.note).toContain('The record was made now.');
      expect(written(storage)).toMatchObject({
        v: 1,
        head: { seq: 1 },
        tail: mark(note as AuditEntry),
      });
      expect(logger.warn).toHaveBeenCalledTimes(text === null ? 0 : 1);

      cutOffTheEnd(storage);
      expect(open().verify()).toMatchObject({ ok: false, problem: 'truncated' });
    });
  });

  it('does not write a note for a log that has nothing in it, and writes the record with its first entry', () => {
    const { storage, open } = setup();
    const log = open();
    expect(log.recent(5)).toEqual([]);
    expect(storage.anchor).toBeNull();
    const first = add(log);
    expect(written(storage)).toMatchObject({ head: mark(first), tail: mark(first) });
  });

  it('leaves a log that failed its check alone when there is no record of the ends: none is made for it', () => {
    const { log, storage, open, clock } = setup();
    fill(log, clock, 3);
    storage.anchor = null;
    storage.setLines(FILE, [...storage.lines(FILE).slice(0, 1), 'nonsense']);
    const reopened = open();
    expect(reopened.status().healthy).toBe(false);
    expect(storage.anchor).toBeNull();
    expect(reopened.recent(5)).toHaveLength(1);
    expect(reopened.verify()).toMatchObject({ ok: false, problem: 'bad-line' });
  });

  describe('when the oldest file goes', () => {
    /** Two entries to a file, and two files kept: the fifth entry makes the third file, and the first goes. */
    it('says where the log is to begin before the file is taken away, and that it does after', () => {
      const { log, storage } = small();
      const [one, , three] = [add(log), add(log), add(log), add(log)] as [
        AuditEntry,
        AuditEntry,
        AuditEntry,
        AuditEntry,
      ];
      const seen: Array<{ name: string; record: unknown }> = [];
      storage.beforeRemove = (name) => seen.push({ name, record: written(storage) });
      const five = add(log);

      expect(seen).toEqual([
        {
          name: FILE,
          record: { v: 1, head: mark(one), pruning: mark(three), tail: mark(five) },
        },
      ]);
      expect(storage.list()).not.toContain(FILE);
      expect(written(storage)).toEqual({ v: 1, head: mark(three), tail: mark(five) });
    });

    /** What a stop leaves: the files and the record as they were when the first file was about to go. */
    const stopped = () => {
      const { log, storage, clock } = small();
      for (let index = 0; index < 4; index += 1) add(log);
      let files = new Map<string, string>();
      let record: string | null = null;
      storage.beforeRemove = () => {
        files = new Map(storage.files);
        record = storage.anchor;
      };
      add(log);
      const reopen = (mutate: (found: MemoryAuditStorage) => void = () => undefined) => {
        const found = new MemoryAuditStorage();
        for (const [name, text] of files) found.files.set(name, text);
        found.anchor = record;
        mutate(found);
        clock.tick();
        return {
          found,
          log: new AuditLog({ storage: found, now: clock.now, maxFileBytes: 600, maxFiles: 2 }),
        };
      };
      return { reopen };
    };

    it('takes a stop before the file was taken away for what it is, and goes on with the file', () => {
      const { found, log } = stopped().reopen();
      expect(log.status().healthy).toBe(true);
      expect(log.verify()).toMatchObject({ ok: true, firstSeq: 1, lastSeq: 5 });
      expect(JSON.parse(found.anchor ?? '')).not.toHaveProperty('pruning');
    });

    it('takes a stop after it was taken away, and before the new start was written, for what it is', () => {
      const { found, log } = stopped().reopen((state) => state.files.delete(FILE));
      expect(log.status().healthy).toBe(true);
      expect(log.verify()).toMatchObject({ ok: true, firstSeq: 3, lastSeq: 5 });
      const record = JSON.parse(found.anchor ?? '') as { head: { seq: number }; pruning?: unknown };
      expect(record.head.seq).toBe(3);
      expect(record).not.toHaveProperty('pruning');
      // It is where the log begins now, and what is cut off it after that is found.
      const second = 'audit-000002.jsonl';
      found.setLines(second, found.lines(second).slice(1));
      const again = new AuditLog({
        storage: found,
        now: () => START,
        maxFileBytes: 600,
        maxFiles: 2,
      });
      expect(again.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
    });

    it('finds the start cut off as well as the file taken away', () => {
      const { log } = stopped().reopen((state) => {
        state.files.delete(FILE);
        const second = 'audit-000002.jsonl';
        state.setLines(second, state.lines(second).slice(1));
      });
      expect(log.status().healthy).toBe(false);
      expect(log.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
    });

    it('does not let the files that go make a log that failed its check right again', () => {
      const { log, storage, open } = small();
      for (let index = 0; index < 4; index += 1) add(log);
      storage.setLines(FILE, storage.lines(FILE).slice(1));
      const reopened = open();
      expect(reopened.status().healthy).toBe(false);
      const before = storage.anchor;

      // Entries 5 to 10: the files that the log began with go, and the ones that are left were made by this log.
      for (let index = 0; index < 6; index += 1) add(reopened);
      expect(storage.list()).not.toContain(FILE);
      expect(storage.list()).not.toContain('audit-000002.jsonl');
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
      expect(storage.anchor).toBe(before);
      expect(open().status().healthy).toBe(false);
    });

    it('does not fail the entry when the file cannot be taken away, and takes it away with a later one', () => {
      const logger = loggerOf();
      const { log, storage } = small(logger);
      for (let index = 0; index < 4; index += 1) add(log);
      storage.beforeRemove = () => {
        throw new Error('EBUSY: resource busy or locked');
      };
      expect(add(log).seq).toBe(5);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(storage.list()).toHaveLength(3);
      expect(log.verify()).toMatchObject({ ok: true, firstSeq: 1, lastSeq: 5 });

      storage.beforeRemove = null;
      const six = add(log);
      expect(storage.list()).toHaveLength(2);
      expect(log.verify()).toMatchObject({ ok: true, firstSeq: 3, lastSeq: 6 });
      expect(written(storage)).toMatchObject({ head: { seq: 3 }, tail: mark(six) });
    });
  });

  describe('clearing', () => {
    it('begins it again with the entry that says so', () => {
      const { log, storage, open, clock } = setup();
      fill(log, clock, 3);
      log.clear();
      const [note] = log.recent(1);
      expect(written(storage)).toEqual({
        v: 1,
        head: mark(note as AuditEntry),
        tail: mark(note as AuditEntry),
      });
      clock.tick();
      add(log);
      add(log);
      cutOffTheEnd(storage);
      expect(open().verify()).toMatchObject({ ok: false, problem: 'truncated' });
    });

    it('leaves nothing of the old one behind when the entry that says so could not be written', () => {
      const { log, storage, open, clock } = setup();
      fill(log, clock, 3);
      storage.failNextAppend = true;
      expect(() => log.clear()).toThrow(AuditWriteError);
      expect(storage.list()).toEqual([]);
      expect(storage.anchor).toBeNull();
      // The log that was is not what the empty one is held to.
      clock.tick();
      const reopened = open();
      expect(reopened.status().healthy).toBe(true);
      expect(add(reopened).seq).toBe(1);
      expect(reopened.verify()).toMatchObject({ ok: true, entries: 1 });
    });
  });
});

describe('clearing', () => {
  it('deletes every file and begins a new chain that says why', () => {
    const { log, clock, storage } = setup({ maxFileBytes: 700, maxFiles: 50 });
    fill(log, clock, 10);
    const removed = log.clear();
    expect(removed).toBeGreaterThan(1);
    expect(storage.list()).toEqual(['audit-000001.jsonl']);
    const [entry] = log.recent(5);
    expect(entry).toMatchObject({ seq: 1, prev: GENESIS_HASH, type: 'system', actor: 'user' });
    expect(entry?.note).toContain('cleared');
    expect(log.verify()).toMatchObject({ ok: true, entries: 1 });
    expect(log.status().healthy).toBe(true);
  });

  it('clears a log that failed its check', () => {
    const { log, clock, storage } = setup();
    fill(log, clock, 3);
    storage.setLines('audit-000001.jsonl', ['nonsense']);
    expect(log.verify().ok).toBe(false);
    log.clear();
    expect(log.verify().ok).toBe(true);
  });
});

describe('the folder on disk', () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  function folder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'beekeeper-audit-'));
    folders.push(dir);
    return dir;
  }

  it('keeps a verifiable log that survives a restart', () => {
    const dir = join(folder(), 'audit');
    const storage = createFolderAuditStorage(dir);
    const first = new AuditLog({ storage, now: () => START, maxFileBytes: 600, maxFiles: 4 });
    for (let index = 0; index < 8; index += 1) {
      first.append({ type: 'decision', kind: 'file.read', summary: `read ${index}` });
    }
    const second = new AuditLog({ storage, now: () => START + 1, maxFileBytes: 600, maxFiles: 4 });
    expect(second.append({ type: 'system', note: 'back' }).seq).toBe(9);
    expect(second.verify()).toMatchObject({ ok: true, lastSeq: 9 });
    expect(storage.list().length).toBeLessThanOrEqual(4);
    expect(second.status().bytes).toBeGreaterThan(0);
  });

  it('only touches files named like audit files', () => {
    const dir = folder();
    writeFileSync(join(dir, 'notes.txt'), 'keep me');
    const storage = createFolderAuditStorage(dir);
    expect(storage.list()).toEqual([]);
    expect(() => storage.read('notes.txt')).toThrow('Not an audit file name');
    expect(() => storage.append('../audit-000001.jsonl', 'x')).toThrow('Not an audit file name');
    expect(() => storage.remove('..\\audit-000001.jsonl')).toThrow('Not an audit file name');
    expect(storage.size('audit-000009.jsonl')).toBe(0);
  });

  it('takes the end off a file and never makes one longer, and leaves a file that is not there alone', () => {
    const storage = createFolderAuditStorage(folder());
    storage.append('audit-000001.jsonl', 'one\ntwo\nhalf');
    storage.truncate('audit-000001.jsonl', 8);
    expect(storage.read('audit-000001.jsonl')).toBe('one\ntwo\n');
    storage.truncate('audit-000001.jsonl', 100);
    expect(storage.read('audit-000001.jsonl')).toBe('one\ntwo\n');
    expect(storage.size('audit-000001.jsonl')).toBe(8);
    storage.truncate('audit-000002.jsonl', 0);
    expect(storage.list()).toEqual(['audit-000001.jsonl']);
    expect(() => storage.truncate('..\\audit-000001.jsonl', 0)).toThrow('Not an audit file name');
  });

  it('takes the half of an entry off that a crash left at the end of a file, when the log is opened', () => {
    const dir = join(folder(), 'audit');
    const storage = createFolderAuditStorage(dir);
    const first = new AuditLog({ storage, now: () => START });
    first.append({ type: 'system', note: 'one' });
    first.append({ type: 'system', note: 'two' });
    appendFileSync(join(dir, 'audit-000001.jsonl'), '{"v":1,"seq":3,"ts":"2026-1');

    const second = new AuditLog({ storage, now: () => START + 1 });
    expect(second.status().healthy).toBe(true);
    expect(second.append({ type: 'system', note: 'four' }).seq).toBe(4);
    expect(second.verify()).toMatchObject({ ok: true, entries: 4, firstSeq: 1, lastSeq: 4 });
    expect(readFileSync(join(dir, 'audit-000001.jsonl'), 'utf8')).not.toContain('2026-1"');
  });

  it('lists nothing when the folder does not exist yet', () => {
    const storage = createFolderAuditStorage(join(folder(), 'missing'));
    expect(storage.list()).toEqual([]);
    new AuditLog({ storage, now: () => START }).append({ type: 'system' });
    expect(storage.list()).toEqual(['audit-000001.jsonl']);
  });

  it('keeps what it knows of the ends of the log in a file of its own, and finds what was cut off after a restart', () => {
    const dir = join(folder(), 'audit');
    const storage = createFolderAuditStorage(dir);
    expect(storage.readAnchor()).toBeNull();
    const first = new AuditLog({ storage, now: () => START });
    for (let index = 0; index < 3; index += 1) {
      first.append({ type: 'system', note: `entry ${index}` });
    }
    expect(readdirSync(dir).sort()).toEqual(['audit-000001.jsonl', 'audit-anchor.json']);
    // It is not one of the files that the log is checked in.
    expect(storage.list()).toEqual(['audit-000001.jsonl']);
    expect(JSON.parse(readFileSync(join(dir, 'audit-anchor.json'), 'utf8'))).toMatchObject({
      v: 1,
      head: { seq: 1 },
      tail: { seq: 3 },
    });

    const file = join(dir, 'audit-000001.jsonl');
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line !== '');
    writeFileSync(file, `${lines.slice(0, 2).join('\n')}\n`);
    const second = new AuditLog({ storage, now: () => START + 1 });
    expect(second.status().healthy).toBe(false);
    expect(second.verify()).toMatchObject({ ok: false, problem: 'truncated' });

    second.clear();
    expect(readdirSync(dir).sort()).toEqual(['audit-000001.jsonl', 'audit-anchor.json']);
    expect(new AuditLog({ storage, now: () => START + 2 }).status().healthy).toBe(true);
  });

  it('puts the record in its place whole and leaves no other file, and takes it away without a trace', () => {
    const dir = join(folder(), 'audit');
    const storage = createFolderAuditStorage(dir);
    storage.writeAnchor('one');
    storage.writeAnchor('two');
    expect(storage.readAnchor()).toBe('two');
    expect(readdirSync(dir)).toEqual(['audit-anchor.json']);
    storage.removeAnchor();
    expect(readdirSync(dir)).toEqual([]);
    expect(storage.readAnchor()).toBeNull();
    expect(() => storage.removeAnchor()).not.toThrow();
  });

  it('holds a log whose record can be neither read nor written as failed, says so, and leaves the record as it is', () => {
    const dir = join(folder(), 'audit');
    // A folder where the file of the record would be: it can be neither read nor replaced.
    mkdirSync(join(dir, 'audit-anchor.json'), { recursive: true });
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const log = new AuditLog({ storage: createFolderAuditStorage(dir), now: () => START, logger });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(log.status().healthy).toBe(false);

    // It goes on writing, beyond a record that is left alone, as a log that failed its check does.
    log.append({ type: 'system', note: 'one' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(log.verify()).toMatchObject({ ok: false, problem: 'unreadable-record' });
    expect(readFileSync(join(dir, 'audit-000001.jsonl'), 'utf8')).toContain('"one"');
    expect(readdirSync(dir).sort()).toEqual(['audit-000001.jsonl', 'audit-anchor.json']);
    expect(statSync(join(dir, 'audit-anchor.json')).isDirectory()).toBe(true);
  });
});
