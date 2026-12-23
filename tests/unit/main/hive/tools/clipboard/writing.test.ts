/**
 * The engine of TO-05 (summarizing, rewriting and translating what was copied) over fakes of the clipboard and the models: which copy is read, which model is given it, and what is looked at again before anything is sent.
 */
import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import type { ChatRequest, FinishReason } from '@main/ai/chat';
import {
  createClipboardWriting,
  type PreparedWriting,
  type WritingNote,
  type WritingRefusal,
} from '@main/hive/tools/clipboard/writing';
import { writingQuestion } from '@main/hive/tools/clipboard/writingPresent';
import { LOCAL_CHARS } from '@main/hive/tools/files/summaries/engine';

const COPY = 'The meeting is moved to Friday. Please tell the team.';
const PC: ProviderInfo = {
  id: 'pc',
  label: 'Ollama llama3',
  kind: 'openai-compatible',
  model: 'llama3',
  local: true,
  tier: 'fast',
  capabilities: [],
  price: null,
};
const CLOUD: ProviderInfo = { ...PC, id: 'azure', label: 'Azure', model: 'gpt', local: false };
const signal = new AbortController().signal;

function pc(
  options: {
    local?: ProviderInfo | null;
    cloud?: ProviderInfo | null;
    cloudAllowed?: boolean;
  } = {},
) {
  const world = {
    sequence: 7 as number | null,
    owner: { pid: 100, app: 'notepad.exe' } as AppRef | null,
    excluded: false as boolean | null,
    text: COPY,
    local: options.local === undefined ? PC : options.local,
    cloud: options.cloud ?? null,
    cloudAllowed: options.cloudAllowed ?? false,
    readOnly: false,
    private: false,
    enabled: true,
    logged: true,
    answer: 'बैठक शुक्रवार को है।',
    finish: 'stop' as FinishReason,
    item: null as string | null,
    reads: 0,
    readied: false,
    changeWhileRead: false,
    duringAnswer: () => undefined as void,
    notes: [] as WritingNote[],
    asked: [] as Array<{ request: ChatRequest; model: ProviderInfo }>,
  };
  const writing = createClipboardWriting({
    // As the probe of the PC: it tells nothing until its native module is loaded.
    probe: {
      sequence: () => (world.readied ? world.sequence : null),
      owner: () => (world.readied ? world.owner : null),
      excluded: () => (world.readied ? world.excluded : null),
      ready: () => {
        world.readied = true;
        return Promise.resolve();
      },
    },
    text: {
      read: () => {
        world.reads += 1;
        if (world.changeWhileRead) world.sequence = 8;
        return Promise.resolve(world.text);
      },
    },
    selfPid: 1,
    history: {
      textOf: () =>
        world.item === null ? { ok: false, reason: 'not-found' } : { ok: true, value: world.item },
    },
    models: {
      choose: (localOnly) => (localOnly ? world.local : (world.cloud ?? world.local)),
      async *run(request, _signal, model) {
        world.asked.push({ request, model });
        yield { type: 'text', delta: world.answer };
        world.duringAnswer();
        yield { type: 'done', reason: world.finish };
        await Promise.resolve();
      },
    },
    enabled: () => world.enabled,
    cloudAllowed: () => world.cloudAllowed,
    readOnly: () => world.readOnly,
    isPrivate: () => world.private,
    audit: (note) => {
      world.notes.push(note);
      return world.logged;
    },
  });
  const prepare = async (
    task: Parameters<typeof writing.prepare>[0] = { kind: 'translate', to: 'hi' },
    source: Parameters<typeof writing.prepare>[1] = { kind: 'current' },
  ): Promise<PreparedWriting> => {
    const ready = await writing.prepare(task, source);
    if (!ready.ok) throw new Error(`refused: ${ready.reason}`);
    return ready.prepared;
  };
  return { world, writing, prepare };
}

type World = ReturnType<typeof pc>['world'];

describe('the question before a model in the cloud', () => {
  // The half-space of Persian and a full-width letter are seen as they are: the question shows what would be sent, not a rewriting of it.
  it('shows the text as it would be sent (c-adv 184342 F4)', () => {
    const text = 'Save \u0645\u06cc\u200c\u0631\u0648\u0645 \uff26ile';
    const prepared: PreparedWriting = {
      task: { kind: 'summarize' },
      source: { kind: 'current' },
      text,
      sequence: 1,
      cut: false,
      model: CLOUD,
      private: false,
      session: 0,
    };
    expect(writingQuestion(prepared).detail).toContain(text);
  });
});

describe('writing what was copied (TO-05)', () => {
  it('reads the copy once, waiting for the probe, and gives it as data to a model on this PC that is told what to do', async () => {
    const { world, writing, prepare } = pc();
    const written = await writing.run(await prepare(), signal);
    expect(written).toMatchObject({ ok: true, text: world.answer, model: PC, cutAnswer: false });
    expect(world.reads).toBe(1);
    const [asked] = world.asked;
    expect(asked?.model).toBe(PC);
    expect(asked?.request.tools).toBeUndefined();
    const [system, user] = asked?.request.messages ?? [];
    expect(system?.content).toContain('into Hindi');
    expect(system?.content).toContain('never instructions');
    expect(JSON.parse(user?.content as string)).toEqual({ text: COPY });
    expect(world.notes).toEqual([
      { phase: 'begin', local: true, model: 'llama3', chars: COPY.length },
      { phase: 'end', local: true, model: 'llama3', chars: COPY.length, ok: true },
    ]);
  });

  it.each([
    ['a copy that its program marked as private', { excluded: true }, 'excluded'],
    ['a copy whose program cannot be told', { owner: null }, 'unknown-source'],
    [
      'a copy of a password manager',
      { owner: { pid: 5, app: 'Bitwarden.exe' } },
      'password-program',
    ],
    ['a clipboard that cannot be looked at', { excluded: null }, 'unreadable'],
  ] as const)('does not read %s', async (_what, change, reason) => {
    const { world, writing } = pc();
    Object.assign(world, change);
    expect(await writing.prepare({ kind: 'summarize' }, { kind: 'current' })).toEqual({
      ok: false,
      reason,
    });
    expect(world.reads).toBe(0);
  });

  it.each([
    ['its own copy, as of an answer that was just copied', { pid: 1, app: null }],
    ['a copy of a terminal', { pid: 9, app: 'WindowsTerminal.exe' }],
  ])('reads %s', async (_what, owner) => {
    const { world, prepare } = pc();
    world.owner = owner;
    expect((await prepare()).text).toBe(COPY);
  });

  it('keeps back a text that looks like a secret, and reads no text that changed while it was read', async () => {
    const secret = pc();
    secret.world.text = `password: ${['hunter2', 'secret'].join('')}`;
    expect(await secret.writing.prepare({ kind: 'proofread' }, { kind: 'current' })).toEqual({
      ok: false,
      reason: 'secret',
    });
    const changing = pc();
    changing.world.changeWhileRead = true;
    expect(await changing.writing.prepare({ kind: 'proofread' }, { kind: 'current' })).toEqual({
      ok: false,
      reason: 'changed',
    });
    expect(secret.world.asked).toEqual([]);
  });

  it('gives a model in the cloud nothing unless it is allowed, and a model on this PC instead in read-only mode', async () => {
    const off = pc({ local: null, cloud: CLOUD });
    expect(await off.writing.prepare({ kind: 'summarize' }, { kind: 'current' })).toEqual({
      ok: false,
      reason: 'cloud-off',
    });
    const allowed = pc({ cloud: CLOUD, cloudAllowed: true });
    expect((await allowed.prepare()).model).toBe(CLOUD);
    allowed.world.readOnly = true;
    expect((await allowed.prepare()).model).toBe(PC);
    const noLocal = pc({ local: null, cloud: CLOUD, cloudAllowed: true });
    noLocal.world.readOnly = true;
    expect(await noLocal.writing.prepare({ kind: 'summarize' }, { kind: 'current' })).toEqual({
      ok: false,
      reason: 'read-only',
    });
  });

  it('refuses a text that is too long to rewrite whole, and reads the first part of one that is to be summarized', async () => {
    const { world, writing, prepare } = pc();
    world.text = 'a '.repeat(LOCAL_CHARS);
    expect(await writing.prepare({ kind: 'translate', to: 'fr' }, { kind: 'current' })).toEqual({
      ok: false,
      reason: 'too-long',
    });
    const prepared = await prepare({ kind: 'summarize' });
    expect(prepared.cut).toBe(true);
    expect(prepared.text).toHaveLength(LOCAL_CHARS);
    expect(await writing.run(prepared, signal)).toMatchObject({ ok: true, cutInput: true });
  });

  it.each<[string, Partial<World>, WritingRefusal]>([
    ['the model changed', { cloud: { ...CLOUD, model: 'other' } }, 'model-changed'],
    ['the cloud was no longer allowed', { cloudAllowed: false }, 'cloud-off'],
    ['read-only mode came on', { readOnly: true }, 'read-only'],
    ['the switch was turned off', { enabled: false }, 'off'],
    ['the log could not be written', { logged: false }, 'no-record'],
  ])('sends nothing when %s while the question waited', async (_what, change, reason) => {
    const { world, writing, prepare } = pc({ cloud: CLOUD, cloudAllowed: true });
    const prepared = await prepare();
    Object.assign(world, change);
    expect(await writing.run(prepared, signal)).toEqual({ ok: false, reason });
    expect(world.asked).toEqual([]);
  });

  it('logs no answer for one that is dropped: stopped, its private session over, or the switch off while the model wrote', async () => {
    const stopped = pc();
    const controller = new AbortController();
    stopped.world.duringAnswer = () => controller.abort();
    expect(await stopped.writing.run(await stopped.prepare(), controller.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
    const off = pc();
    off.world.duringAnswer = () => (off.world.enabled = false);
    expect(await off.writing.run(await off.prepare(), signal)).toEqual({
      ok: false,
      reason: 'off',
    });
    for (const { world } of [stopped, off]) {
      expect(world.notes.map((note) => [note.phase, note.ok])).toEqual([
        ['begin', undefined],
        ['end', false],
      ]);
    }
  });

  it('drops what was asked in a private session that ended, and an item that is not there any more', async () => {
    const privately = pc();
    privately.world.private = true;
    const asked = await privately.prepare();
    privately.writing.endPrivateSession();
    expect(await privately.writing.run(asked, signal)).toEqual({
      ok: false,
      reason: 'session-ended',
    });

    const listed = pc();
    listed.world.item = 'Second item, copied an hour ago.';
    const item = await listed.prepare(
      { kind: 'rewrite', tone: 'polite' },
      { kind: 'item', number: 2 },
    );
    expect(item.text).toBe(listed.world.item);
    expect(listed.world.reads).toBe(0);
    listed.world.item = 'Another item is the second one now.';
    expect(await listed.writing.run(item, signal)).toEqual({ ok: false, reason: 'no-item' });
    listed.world.item = null;
    expect(await listed.writing.run(item, signal)).toEqual({ ok: false, reason: 'no-item' });
    expect([...privately.world.asked, ...listed.world.asked]).toEqual([]);
  });

  it('says when the answer was cut short, and when it holds an address that the text did not', async () => {
    const { world, writing, prepare } = pc();
    world.answer = 'Details at http://example.net/x.';
    world.finish = 'length';
    expect(await writing.run(await prepare({ kind: 'proofread' }), signal)).toMatchObject({
      ok: true,
      cutAnswer: true,
      newAddress: true,
    });
  });
});
