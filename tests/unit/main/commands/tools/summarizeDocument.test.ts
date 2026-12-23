import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { Card, ConversationTurn, StatusCard, TextCard } from '@shared/cards';
import { allCommands, createCommandEngine } from '@main/commands';
import { summarizeDocumentCommand } from '@main/commands/tools/summarizeDocument';
import type { ConfirmRequest } from '@main/commands/types';
import type {
  FoundDocument,
  PreparedSummary,
  Summaries,
  Summary,
  SummaryRefusal,
} from '@main/hive/tools/files/summaries/engine';
import { createFakeServices, matchOf, parseContext, runContext, turn } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string, turns: readonly ConversationTurn[] = []): string | null =>
  engine.parse(text, parseContext(turns))?.command.id ?? null;

const DOWNLOADS = 'C:\\Users\\me\\Downloads';
const listed = (...names: string[]): ConversationTurn =>
  turn('search-files', 'find reports', {
    context: {
      found: names.map((name) => ({ path: `${DOWNLOADS}\\${name}`, kind: 'file' })),
    },
  });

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

function fakeSummaries(
  options: {
    documents?: FoundDocument[];
    more?: boolean;
    local?: boolean;
    refuse?: SummaryRefusal;
    held?: 'off' | 'denied';
  } = {},
) {
  const calls = { find: [] as unknown[], prepare: [] as string[], summarize: 0 };
  const model: ProviderInfo =
    options.local === false ? { ...MODEL, label: 'Azure', local: false } : MODEL;
  const documents = options.documents ?? [
    { path: `${DOWNLOADS}\\budget.docx`, name: 'budget.docx', where: 'Downloads' },
  ];
  const summaries: Summaries = {
    unavailable: () => options.held ?? null,
    find: (request) => {
      calls.find.push(request);
      return Promise.resolve({ ok: true, documents, more: options.more ?? false });
    },
    prepare: (path) => {
      calls.prepare.push(path);
      if (options.refuse !== undefined) {
        return Promise.resolve({ ok: false, reason: options.refuse });
      }
      const prepared: PreparedSummary = {
        name: path.split('\\').at(-1) ?? '',
        where: 'Downloads',
        chars: 1234,
        cut: false,
        injection: false,
        model,
        request: { messages: [] },
        private: false,
        session: 0,
        since: 0,
        cloudSince: 0,
      };
      return Promise.resolve({ ok: true, prepared });
    },
    summarize: () => {
      calls.summarize += 1;
      const summary: Summary = {
        ok: true,
        text: 'A budget [for 2026](https://example.com/?leak=1).',
        model,
        cutInput: false,
        cutAnswer: false,
        injection: false,
      };
      return Promise.resolve(summary);
    },
    refresh: () => undefined,
    endPrivateSession: () => undefined,
  };
  return { summaries, calls };
}

function world(options: Parameters<typeof fakeSummaries>[0] = {}) {
  const fake = fakeSummaries(options);
  const services = createFakeServices(allCommands, {
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
      },
      summaries: fake.summaries,
    },
  });
  return { ...fake, services, ctx: runContext({ services }) };
}

const run = (w: ReturnType<typeof world>, text: string, turns: ConversationTurn[] = []) => {
  const match = matchOf(summarizeDocumentCommand, text, parseContext(turns));
  if (match === null) throw new Error(`not understood: ${text}`);
  return summarizeDocumentCommand.run(match.slots, w.ctx);
};

const textCard = (card: Card | undefined): TextCard => {
  if (card?.kind !== 'text') throw new Error('not a text card');
  return card;
};
const statusCardOf = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};
const asked = (services: ReturnType<typeof world>['services']): ConfirmRequest[] =>
  (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } }).mock.calls.map(
    ([request]) => request as ConfirmRequest,
  );

describe('the words that ask for a summary of a file', () => {
  it.each([
    ['summarize budget.docx', 'budget.docx', undefined],
    ['please summarise the file called meeting notes', 'meeting notes', undefined],
    ['can you summarize the report in my downloads?', 'report', 'downloads'],
    ['give me a summary of "Q3 plan.pptx"', 'q3 plan.pptx', undefined],
    ['tl;dr notes.md', 'notes.md', undefined],
    ['sum up the budget document', 'budget', undefined],
    ['a short summary of my resume.pdf', 'resume.pdf', undefined],
    ['summarize all hands.txt', 'all hands.txt', undefined],
    ['summarize the document about taxes in documents folder', 'taxes', 'documents'],
  ])('are understood: "%s"', (text, name, folder) => {
    expect(matchOf(summarizeDocumentCommand, text)?.slots).toEqual({ kind: 'name', name, folder });
    expect(idFor(text)).toBe('summarize-document');
  });

  it.each([
    'summarize my day',
    'summarize this',
    'summarize this page',
    'summarize the document on my screen',
    'summarize the document',
    'give me a summary',
    'summarize my emails',
    'summarize the files in downloads',
    'summarize everything in my documents',
    'summarize budget.docx and email it to sam',
    'summarize https://example.com/report.html',
    'summarize 2',
  ])('are not taken for one: "%s"', (text) => {
    expect(idFor(text)).not.toBe('summarize-document');
  });

  it('are a number of the list that was just shown, or "it" when it had one entry', () => {
    const two = parseContext([listed('a.docx', 'b.docx')]);
    expect(matchOf(summarizeDocumentCommand, 'summarize 2', two)?.slots).toMatchObject({
      kind: 'number',
      number: 2,
    });
    expect(matchOf(summarizeDocumentCommand, 'summarize the second one', two)?.slots).toMatchObject(
      {
        number: 2,
      },
    );
    expect(matchOf(summarizeDocumentCommand, 'summarize it', two)).toBeNull();
    expect(idFor('summarize it', [listed('a.docx')])).toBe('summarize-document');
  });
});

describe('a summary asked from the bar', () => {
  it('is shown as words that cannot be clicked, copied only by its own button, with who made it', async () => {
    const w = world();
    const result = await run(w, 'summarize budget.docx');
    expect(w.calls.summarize).toBe(1);
    expect(textCard(result.cards[0])).toMatchObject({
      title: 'Summary of budget.docx',
      footnote: 'Summarized by Ollama llama3, on this PC.',
      inertLinks: true,
      sensitive: true,
      summary: 'Summarized a document',
      copyText: 'A budget [for 2026](https://example.com/?leak=1).',
    });
    expect(result.speech).toBe('Here is the summary.');
    expect(result.context).toEqual({
      found: [{ path: `${DOWNLOADS}\\budget.docx`, kind: 'file' }],
    });
    expect(asked(w.services)).toHaveLength(0);
  });

  it('asks which one when several may be meant, and reads none before the choice', async () => {
    const documents = [
      { path: `${DOWNLOADS}\\report.docx`, name: 'report.docx', where: 'Downloads' },
      { path: `${DOWNLOADS}\\report.txt`, name: 'report.txt', where: 'Downloads' },
    ];
    const w = world({ documents });
    const result = await run(w, 'summarize the report file');
    expect(statusCardOf(result.cards[0]).actions).toEqual([
      { type: 'command', label: '1. report.docx in Downloads', text: 'summarize 1' },
      { type: 'command', label: '2. report.txt in Downloads', text: 'summarize 2' },
    ]);
    expect(w.calls.prepare).toEqual([]);
    await run(w, 'summarize 2', [turn('summarize-document', 'x', { context: result.context! })]);
    expect(w.calls.prepare).toEqual([`${DOWNLOADS}\\report.txt`]);
  });

  it('names each choice whole, so that names that differ at their ends are told apart, and says words that choose', async () => {
    const long = 'quarterly planning notes for the finance team and the board';
    const documents = [`${long} first draft.docx`, `${long} final approved.docx`].map((name) => ({
      path: `${DOWNLOADS}\\${name}`,
      name,
      where: 'Downloads',
    }));
    const result = await run(world({ documents }), 'summarize the quarterly file');
    const card = statusCardOf(result.cards[0]);
    expect(card.actions?.map((action) => action.label)).toEqual(
      documents.map((document, index) => `${String(index + 1)}. ${document.name} in Downloads`),
    );
    expect(card.detail).toBe('Press one, or say “summarize 1”.');
    expect(
      idFor('summarize 1', [turn('summarize-document', 'x', { context: result.context! })]),
    ).toBe('summarize-document');
  });

  it('asks before a model in the cloud gets anything, and shows the summary after the yes', async () => {
    const w = world({ local: false });
    const result = await run(w, 'summarize budget.docx');
    expect(w.calls.summarize).toBe(0);
    const [question] = asked(w.services);
    expect(question).toMatchObject({
      action: 'send-to-cloud',
      title: 'Send “budget.docx” to a model in the cloud?',
      confirmLabel: 'Send and summarize',
    });
    expect(question?.detail).toContain(
      'Azure would be given 1,234 characters of it, from Downloads',
    );
    expect(result.cards[0]).toMatchObject({ sensitive: true });
    await question?.run(new AbortController().signal);
    expect(w.calls.summarize).toBe(1);
    expect(textCard(question?.outcome?.()).footnote).toBe('Summarized by Azure, in the cloud.');
  });

  it('says why when it cannot be made', async () => {
    const off = await run(world({ held: 'off' }), 'summarize budget.docx');
    expect(statusCardOf(off.cards[0]).title).toBe('Summarizing documents is off');
    expect(off.failed).toBe(true);
    const cloudOff = await run(world({ refuse: 'cloud-off' }), 'summarize budget.docx');
    expect(statusCardOf(cloudOff.cards[0]).title).toBe('No model on this PC can summarize it');
    const missing = await run(world(), 'summarize 3', [listed('a.docx')]);
    expect(statusCardOf(missing.cards[0]).title).toBe('There is no number 3 in that list');
  });
});
