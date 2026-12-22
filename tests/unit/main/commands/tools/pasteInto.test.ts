/** The words that ask for what was copied to be pasted into an app (TO-18), and what the command answers. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ConversationTurn } from '@shared/cards';
import { allCommands, createCommandEngine } from '@main/commands';
import { pasteIntoCommand } from '@main/commands/tools/pasteInto';
import type { ConfirmRequest } from '@main/commands/types';
import type { ClipboardTransfer, PreparedTransfer } from '@main/hive/tools/clipboard/transfer';
import { createFakeServices, matchOf, parseContext, runContext, turn } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string, turns: readonly ConversationTurn[] = []): string | null =>
  engine.parse(text, parseContext(turns))?.command.id ?? null;
const slotsFor = (text: string, turns: readonly ConversationTurn[] = []) =>
  matchOf(pasteIntoCommand, text, parseContext(turns))?.slots ?? null;
const LIST = [turn('clipboard-history', 'show my clipboard history')];

const PREPARED: PreparedTransfer = {
  source: { kind: 'current' },
  original: 'line one\r\nline two',
  shown: 'line one\r\nline two',
  sequence: 7,
  window: {
    id: '2',
    pid: 20,
    app: 'notepad.exe',
    title: 'Untitled - Notepad',
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    own: false,
  },
  warnings: ['Look first.'],
  private: false,
  session: 0,
};

function world(options: { off?: boolean; duringPrepare?: () => void } = {}) {
  const ran: PreparedTransfer[] = [];
  const transfer: ClipboardTransfer = {
    unavailable: () => (options.off === true ? 'off' : null),
    noteForeground: () => undefined,
    prepare: () => {
      options.duringPrepare?.();
      return Promise.resolve({ ok: true, prepared: PREPARED });
    },
    run: (prepared) => {
      ran.push(prepared);
      return Promise.resolve({ ok: true, app: 'notepad', chars: 18, source: prepared.source });
    },
    endPrivateSession: () => undefined,
  };
  const services = createFakeServices(allCommands, {
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
      },
      transfer,
    },
  });
  const run = (text: string, signal?: AbortSignal) => {
    const match = matchOf(pasteIntoCommand, text, parseContext());
    if (match === null) throw new Error(`not understood: ${text}`);
    return pasteIntoCommand.run(
      match.slots,
      runContext({ services, ...(signal === undefined ? {} : { signal }) }),
    );
  };
  const asked = (): ConfirmRequest[] =>
    (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } }).mock.calls.map(
      ([request]) => request as ConfirmRequest,
    );
  return { ran, run, asked };
}

describe('the words that ask for what was copied to be pasted into an app', () => {
  it.each([
    ['paste what I copied into Notepad', 'notepad', { kind: 'current' }],
    ['put my clipboard into Microsoft Word', 'microsoft word', { kind: 'current' }],
    ['send the copied text to the Chrome window', 'chrome', { kind: 'current' }],
    ['type what I just copied into Slack', 'slack', { kind: 'current' }],
    ['send clipboard item 2 to Notepad', 'notepad', { kind: 'item', number: 2 }],
  ] as const)('reads "%s"', (text, app, source) => {
    expect(idFor(text)).toBe('paste-into');
    expect(slotsFor(text)).toEqual({ app, source });
  });

  it.each([
    ['copy the selected text into Notepad', null],
    ['send the selection to Notepad', null],
    ['put the highlighted text in Notepad', null],
    ['copy what I selected in this window into Notepad', null],
    ['copy the selected text from Chrome into Notepad', 'chrome'],
    ['send the selection in the Chrome window to Notepad', 'chrome'],
  ] as const)('reads "%s" as what is selected', (text, from) => {
    expect(idFor(text)).toBe('paste-into');
    expect(slotsFor(text)).toEqual({ app: 'notepad', source: { kind: 'selection', from } });
  });

  it('takes a bare item only right after the list', () => {
    expect(slotsFor('paste item 3 into notepad', LIST)).toEqual({
      app: 'notepad',
      source: { kind: 'item', number: 3 },
    });
    expect(idFor('paste item 3 into notepad')).not.toBe('paste-into');
  });

  it.each([
    'paste this into notepad',
    'copy the selected text to the clipboard',
    'translate the selection into hindi',
    'put my clipboard into Hindi',
    'put what I copied in my notes',
    'paste my clipboard into notepad and then close it',
    'translate my clipboard into Hindi',
    'put my windows back',
  ])('leaves "%s" to the others', (text) => {
    expect(idFor(text)).not.toBe('paste-into');
  });
});

describe('the words that the checklist of TO-18 says to type', () => {
  const doc = readFileSync(join(process.cwd(), 'docs', 'WINDOWS-VERIFICATION.md'), 'utf8');
  const start = doc.indexOf('### TO-18:');
  const section = doc.slice(start, doc.indexOf('\n### ', start + 5));
  const spans = [...section.matchAll(/`([^`\n]+)`/g)]
    .map((match) => match[1] ?? '')
    .filter((span) => /^(?:paste|put|send)\b/.test(span));

  it('are all this command, a bare item number after the list', () => {
    expect(spans.length).toBeGreaterThan(3);
    for (const span of spans) {
      const bareItem = /\bitem\b/.test(span) && !span.includes('clipboard');
      expect(idFor(span, bareItem ? LIST : []), span).toBe('paste-into');
    }
  });
});

describe('what the command answers', () => {
  it('asks first, with what would go where, and says what was done after the yes', async () => {
    const w = world();
    const result = await w.run('paste what I copied into Notepad');
    const [request] = w.asked();
    expect(request).toMatchObject({
      action: 'content-transfer',
      title: 'Paste into notepad?',
      confirmLabel: 'Paste',
    });
    expect(request?.detail).toBe(
      '“Untitled - Notepad” gets 18 characters on 2 lines: “line one ⏎ line two”. Your clipboard is not changed. Look first.',
    );
    expect(result.cards[0]).toMatchObject({ kind: 'confirm', sensitive: true });
    expect(w.ran).toEqual([]);
    await request?.run(new AbortController().signal);
    expect(w.ran).toEqual([PREPARED]);
    expect(request?.outcome?.()).toMatchObject({ kind: 'status', title: 'Sent to notepad' });
  });

  it('says that it is off, and asks nothing', async () => {
    const w = world({ off: true });
    const result = await w.run('paste what I copied into Notepad');
    expect(result.cards[0]).toMatchObject({ title: 'Pasting into other apps is off' });
    expect(w.asked()).toEqual([]);
  });

  // A question that is asked after the stop is never shown, and keeps the words until it expires.
  it('asks nothing of a request that was stopped while the window was looked for (c-adv 184342 F3)', async () => {
    const stop = new AbortController();
    const w = world({ duringPrepare: () => stop.abort() });
    await w.run('paste what I copied into Notepad', stop.signal);
    expect(w.asked()).toEqual([]);
  });
});
