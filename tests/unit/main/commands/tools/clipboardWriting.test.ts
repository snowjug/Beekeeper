/**
 * The words that ask for what was copied to be summarized, rewritten, proofread or translated (TO-05), and what the command answers.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { Card, ConversationTurn, TextCard } from '@shared/cards';
import { DEFAULT_SETTINGS } from '@shared/settings';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import { clipboardWritingCommand } from '@main/commands/tools/clipboardWriting';
import type { CommandServices, ConfirmRequest } from '@main/commands/types';
import type {
  ClipboardWriting,
  PreparedWriting,
  Written,
} from '@main/hive/tools/clipboard/writing';
import { createConfirmationService } from '@main/services/confirmation';
import {
  createFakeLogger,
  createFakeServices,
  matchOf,
  parseContext,
  runContext,
  turn,
} from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string, turns: readonly ConversationTurn[] = []): string | null =>
  engine.parse(text, parseContext(turns))?.command.id ?? null;
const slotsFor = (text: string, turns: readonly ConversationTurn[] = []) =>
  matchOf(clipboardWritingCommand, text, parseContext(turns))?.slots ?? null;
const LIST = [turn('clipboard-history', 'show my clipboard history')];

const MODEL: ProviderInfo = {
  id: 'pc',
  label: 'Ollama llama3',
  kind: 'openai-compatible',
  model: 'llama3',
  local: true,
  tier: 'fast',
  capabilities: [],
  price: null,
};

function world(options: { local?: boolean; duringPrepare?: () => void } = {}) {
  const model = options.local === false ? { ...MODEL, label: 'Azure', local: false } : MODEL;
  const ran: PreparedWriting[] = [];
  const written: Written = {
    ok: true,
    text: 'बैठक **शुक्रवार** को है।\nधन्यवाद',
    model,
    cutInput: false,
    cutAnswer: false,
    newAddress: false,
  };
  const writing: ClipboardWriting = {
    unavailable: () => null,
    prepare: (task, source) => {
      options.duringPrepare?.();
      return Promise.resolve({
        ok: true,
        prepared: {
          task,
          source,
          text: 'The meeting is moved to Friday.',
          sequence: 1,
          cut: false,
          model,
          private: false,
          session: 0,
        },
      });
    },
    run: (prepared) => {
      ran.push(prepared);
      return Promise.resolve(written);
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
      writing,
    },
  });
  const run = (text: string, signal?: AbortSignal) => {
    const match = matchOf(clipboardWritingCommand, text, parseContext());
    if (match === null) throw new Error(`not understood: ${text}`);
    return clipboardWritingCommand.run(
      match.slots,
      runContext({ services, ...(signal === undefined ? {} : { signal }) }),
    );
  };
  const asked = (): ConfirmRequest[] =>
    (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } }).mock.calls.map(
      ([request]) => request as ConfirmRequest,
    );
  return { ran, run, asked, services };
}

/** The assistant as `app.ts` makes it, over these services: what its commands answer is what "copy that" asks it for. */
function assistantOver(services: CommandServices): AssistantService {
  let id = 0;
  return new AssistantService({
    engine: createCommandEngine({ modules: allCommands }),
    getServices: () => services,
    getSettings: () => DEFAULT_SETTINGS,
    logger: createFakeLogger(),
    streamer: null,
    emitStream: () => undefined,
    newId: () => `id-${(id += 1)}`,
  });
}

/** A rewrite by a model in the cloud, with the confirmations wired to the assistant as `app.ts` wires them: `ask` asks for it and gives the yes of its card. */
function cloudAssistant() {
  const w = world({ local: false });
  let assistant: AssistantService | null = null;
  const confirmations = createConfirmationService({
    onSettled: (event) => {
      if (event.status === 'executed' && event.card !== undefined) {
        assistant?.noteSettled(event.confirmId, event.card);
      }
    },
  });
  const made = assistantOver({ ...w.services, confirm: confirmations });
  assistant = made;
  w.services.ui.getLastAnswerText.mockImplementation(() => made.getLastAnswerText());
  const ask = async () => {
    const [card] = (await made.submit('proofread my clipboard', 'text')).cards;
    if (card?.kind !== 'confirm') throw new Error('not asked');
    return () => confirmations.confirm(card.confirmId);
  };
  return { w, assistant: made, ask };
}

/** A rewrite by a model in the cloud that has been asked for and waits for the yes. */
async function cloudAsked() {
  const { ask, ...made } = cloudAssistant();
  return { ...made, yes: await ask() };
}

/** Makes "open notepad" a request that stays under way: its look for the app waits until it is let go. */
function slowRequest(w: ReturnType<typeof world>) {
  let release = (): void => undefined;
  const entered = new Promise<void>((began) => {
    vi.spyOn(w.services.system, 'findApps').mockImplementation(() => {
      began();
      return new Promise((found) => {
        release = () => found([]);
      });
    });
  });
  return { entered, release: () => release() };
}

const textCard = (card: Card | undefined): TextCard => {
  if (card?.kind !== 'text') throw new Error('not a text card');
  return card;
};

describe('the words that ask for what was copied', () => {
  it.each([
    ['summarize my clipboard', { kind: 'summarize' }],
    ['Give me a summary of the copied text', { kind: 'summarize' }],
    ['can you summarize what I just copied?', { kind: 'summarize' }],
    ['rewrite my clipboard', { kind: 'rewrite', tone: null }],
    ['rewrite what I copied to be more polite', { kind: 'rewrite', tone: 'polite' }],
    ['reword my clipboard more formally', { kind: 'rewrite', tone: 'formal' }],
    ['make my clipboard sound friendlier', { kind: 'rewrite', tone: 'friendly' }],
    ['shorten my clipboard', { kind: 'rewrite', tone: 'shorter' }],
    ['fix the grammar of my clipboard', { kind: 'proofread' }],
    ['proofread what I copied', { kind: 'proofread' }],
    ['translate my clipboard into Hindi', { kind: 'translate', to: 'hi' }],
    ['translate what I copied to French', { kind: 'translate', to: 'fr' }],
    ['translate the copied text in spanish', { kind: 'translate', to: 'es' }],
  ] as const)('reads "%s"', (text, task) => {
    expect(idFor(text)).toBe('clipboard-writing');
    expect(slotsFor(text)).toEqual({ kind: 'task', task, source: { kind: 'current' } });
  });

  it('takes an item of the list by its number, a bare one only right after the list', () => {
    expect(slotsFor('translate clipboard item 2 into Tamil')).toMatchObject({
      source: { kind: 'item', number: 2 },
    });
    expect(slotsFor('summarize item 3', LIST)).toMatchObject({
      source: { kind: 'item', number: 3 },
    });
    expect(idFor('summarize item 3')).not.toBe('clipboard-writing');
  });

  it.each([
    'summarize this',
    'translate this into hindi',
    'translate hello into french',
    'summarize my clipboard history',
    'show my clipboard history',
    'rewrite my resume',
    'summarize budget.docx',
    'make my screen brighter',
  ])('leaves "%s" to the others', (text) => {
    expect(idFor(text)).not.toBe('clipboard-writing');
  });

  it('asks which language, or says that one cannot be translated into', async () => {
    const [missing] = (await world().run('translate my clipboard')).cards;
    expect(missing).toMatchObject({ kind: 'status', title: 'Which language?' });
    const [unknown] = (await world().run('translate my clipboard into klingon')).cards;
    expect(unknown).toMatchObject({ kind: 'status', title: 'I cannot translate into klingon' });
  });
});

describe('the words that the checklist of TO-05 says to type', () => {
  const doc = readFileSync(join(process.cwd(), 'docs', 'WINDOWS-VERIFICATION.md'), 'utf8');
  const start = doc.indexOf('### TO-05:');
  const section = doc.slice(start, doc.indexOf('\n### ', start + 5));

  // Said one after another, as the checklist says them: a bare item number counts only right after the list was shown (c-docs 174500 F4).
  it('are all this command, said in the order of the checklist', () => {
    const turns: ConversationTurn[] = [];
    let asked = 0;
    for (const [, span = ''] of section.matchAll(/`([^`\n]+)`/g)) {
      const id = idFor(span, turns);
      if (/^(?:summari[sz]e|make|translate|fix)\b/.test(span)) {
        expect(id, span).toBe('clipboard-writing');
        asked += 1;
      }
      if (id !== null) turns.push(turn(id, span));
    }
    expect(asked).toBeGreaterThan(5);
  });
});

describe('the answer of a rewrite once its card is gone', () => {
  it('is what "copy that" copies until its request is deleted or the conversation is forgotten, as PRIVACY says', async () => {
    const assistant = assistantOver(world().services);
    await assistant.submit('translate my clipboard into Hindi', 'text');
    expect(assistant.getLastAnswerText()).toContain('बैठक');
    // The fake history gives the row of a request this id.
    expect(assistant.forgetHistory(['history-1'])).toBe(1);
    expect(assistant.getLastAnswerText()).toBeNull();

    await assistant.submit('translate my clipboard into Hindi', 'text');
    assistant.forgetConversation();
    expect(assistant.getLastAnswerText()).toBeNull();
  });
});

describe('"copy that" after a model in the cloud answered (c-wire 165355 F1)', () => {
  it('copies the answer that came after the yes', async () => {
    const { w, assistant, yes } = await cloudAsked();
    expect(assistant.getLastAnswerText()).toBeNull();
    await yes();
    await assistant.submit('copy that', 'voice');
    expect(w.services.ui.copyToClipboard).toHaveBeenCalledWith('बैठक **शुक्रवार** को है।\nधन्यवाद');
  });

  it('keeps no word of the answer in the history when it is copied (c-sec 183544 F1)', async () => {
    const { w, assistant, ask } = cloudAssistant();
    const saved = vi.spyOn(w.services.history, 'add');
    const yes = await ask();
    await yes();
    await assistant.submit('copy that', 'voice');
    expect(saved.mock.calls.map(([entry]) => entry.summary).join(' | ')).not.toMatch(
      /बैठक|धन्यवाद/u,
    );
  });

  it('takes no answer once another request has begun, also one that is not over yet (c-adv 184342 F2)', async () => {
    const { w, assistant, yes } = await cloudAsked();
    const slow = slowRequest(w);
    const newer = assistant.submit('open notepad', 'text');
    await slow.entered;
    await yes();
    slow.release();
    await newer;
    expect(assistant.getLastAnswerText()).toBeNull();
  });

  it('keeps to the newest request when an older one that it replaced returns after it (c-adv 184342 F2)', async () => {
    const { w, assistant, ask } = cloudAssistant();
    const slow = slowRequest(w);
    const older = assistant.submit('open notepad', 'text');
    await slow.entered;
    const yes = await ask();
    slow.release();
    await older;
    await yes();
    expect(assistant.getLastAnswerText()).toContain('बैठक');
  });

  it('does not take an answer of a request after which another was said, or that was deleted or forgotten since', async () => {
    const later = await cloudAsked();
    await later.assistant.submit('calculate 6 * 7', 'text');
    await later.yes();
    expect(later.assistant.getLastAnswerText()).toContain('42');

    const deleted = await cloudAsked();
    deleted.assistant.forgetHistory(['history-1']);
    await deleted.yes();
    expect(deleted.assistant.getLastAnswerText()).toBeNull();

    const forgotten = await cloudAsked();
    forgotten.assistant.forgetConversation();
    await forgotten.yes();
    expect(forgotten.assistant.getLastAnswerText()).toBeNull();
  });
});

describe('what the command answers', () => {
  it('shows the answer of a model on this PC as plain text that can be copied', async () => {
    const w = world();
    const result = await w.run('translate my clipboard into Hindi');
    const card = textCard(result.cards[0]);
    expect(card).toMatchObject({
      title: 'Translated into Hindi',
      plain: true,
      inertLinks: true,
      copyText: card.markdown,
      summary: 'Translated what you copied',
    });
    expect(card.sensitive).toBeUndefined();
    expect(card.footnote).toBe('By Ollama llama3, on this PC. Your clipboard is unchanged.');
    expect(result.speech).toBe('Here is the translation.');
    expect(w.asked()).toEqual([]);
  });

  // A question that is asked after the stop is never shown, and keeps the words until it expires.
  it('asks nothing of a request that was stopped while the copy was read (c-adv 184342 F3)', async () => {
    const stop = new AbortController();
    const w = world({ local: false, duringPrepare: () => stop.abort() });
    await w.run('proofread my clipboard', stop.signal);
    expect(w.asked()).toEqual([]);
  });

  it('asks before the text goes to a model in the cloud, shows what would be sent, and answers when it was said yes', async () => {
    const w = world({ local: false });
    const result = await w.run('proofread my clipboard');
    const [request] = w.asked();
    expect(request).toMatchObject({ action: 'send-to-cloud', confirmLabel: 'Send and proofread' });
    expect(request?.detail).toContain('31 characters');
    expect(request?.detail).toContain('“The meeting is moved to Friday.”');
    expect(result.cards[0]).toMatchObject({ kind: 'confirm', sensitive: true });
    expect(w.ran).toEqual([]);
    await request?.run(new AbortController().signal);
    expect(w.ran).toHaveLength(1);
    expect(textCard(request?.outcome?.()).footnote).toContain('in the cloud');
  });
});
