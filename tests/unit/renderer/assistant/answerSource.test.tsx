import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerCard, Card, StatusCard } from '@shared/cards';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { AnswerCardView } from '@renderer/assistant/cards/simple';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice } from './support';

const ANSWER: AnswerCard = {
  kind: 'answer',
  id: 'answer-1',
  createdAt: 1,
  markdown: '',
  streaming: true,
  model: 'gpt-4o',
};

const OTHER: StatusCard = {
  kind: 'status',
  id: 'status-1',
  createdAt: 1,
  tone: 'neutral',
  icon: 'info',
  title: 'Not an answer',
};

function answerOf(cards: readonly Card[]): AnswerCard {
  const card = cards.find((candidate) => candidate.kind === 'answer');
  if (card?.kind !== 'answer') throw new Error('No answer card in the store');
  return card;
}

beforeEach(() => {
  act(() => {
    useAssistantStore.getState().reset();
    useAssistantStore.getState().addCards([ANSWER, OTHER]);
    // The bar is open, with these cards: the answer streams to a bar that is there.
    useAssistantStore.getState().setVisible(true);
  });
});

describe('which model answers, in the store', () => {
  it('changes the model and adds the notice of the card it is about, and no other', () => {
    act(() =>
      useAssistantStore.getState().noteAnswerSource('answer-1', {
        model: 'llama3.2',
        notice: 'Switched from OpenAI to Ollama: it could not be reached.',
      }),
    );
    const { cards } = useAssistantStore.getState();
    expect(answerOf(cards)).toMatchObject({
      model: 'llama3.2',
      notice: 'Switched from OpenAI to Ollama: it could not be reached.',
    });
    expect(cards.find((card) => card.id === 'status-1')).toEqual(OTHER);
  });

  it('changes only what it is given, and keeps the notice when the next news is the model', () => {
    const store = useAssistantStore.getState();
    act(() => store.noteAnswerSource('answer-1', { notice: 'Switched.' }));
    act(() => store.noteAnswerSource('answer-1', { model: 'llama3.2' }));
    expect(answerOf(useAssistantStore.getState().cards)).toMatchObject({
      model: 'llama3.2',
      notice: 'Switched.',
    });
  });

  it('ignores a card that is not there, and one that is not an answer', () => {
    const before = useAssistantStore.getState().cards;
    act(() => useAssistantStore.getState().noteAnswerSource('ghost', { model: 'x' }));
    act(() => useAssistantStore.getState().noteAnswerSource('status-1', { model: 'x' }));
    expect(useAssistantStore.getState().cards).toEqual(before);
  });
});

describe('the stream of an answer in the bar', () => {
  async function start() {
    const fake = createBridge(baseHandlers());
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();
    return { ...fake, stop };
  }

  it('shows the model that answers and why another took over, then the text', async () => {
    const bar = await start();
    bar.emit('assistant:stream', { cardId: 'answer-1', model: 'gpt-4o' });
    bar.emit('assistant:stream', {
      cardId: 'answer-1',
      notice: 'Switched from OpenAI to Ollama llama3.2: it is rate limiting requests.',
    });
    bar.emit('assistant:stream', { cardId: 'answer-1', model: 'llama3.2' });
    bar.emit('assistant:stream', { cardId: 'answer-1', delta: 'Hello' });
    bar.emit('assistant:stream', { cardId: 'answer-1', done: true });

    expect(answerOf(useAssistantStore.getState().cards)).toMatchObject({
      model: 'llama3.2',
      notice: 'Switched from OpenAI to Ollama llama3.2: it is rate limiting requests.',
      markdown: 'Hello',
      streaming: false,
    });
    bar.stop();
  });

  it('shows an error on the card and plays the error sound', async () => {
    const playEarcon = vi.fn();
    const hooks = { ...voice(), playEarcon };
    const fake = createBridge(baseHandlers());
    const controller = new AssistantController(fake.bridge, hooks);
    const stop = await controller.start();
    fake.emit('assistant:stream', {
      cardId: 'answer-1',
      error: 'The monthly spending limit is reached.',
    });
    expect(answerOf(useAssistantStore.getState().cards)).toMatchObject({
      streaming: false,
      error: 'The monthly spending limit is reached.',
    });
    expect(playEarcon).toHaveBeenCalledWith('error');
    stop();
  });
});

describe('the answer card', () => {
  function show(card: AnswerCard) {
    const controller = { stopStream: vi.fn() };
    render(
      <ControllerContext.Provider value={controller as unknown as AssistantController}>
        <AnswerCardView card={card} index={0} />
      </ControllerContext.Provider>,
    );
    return controller;
  }

  it('names the model in its title', () => {
    show({ ...ANSWER, model: 'llama3.2', streaming: false, markdown: 'Done.' });
    expect(screen.getByRole('heading', { name: 'Answer - llama3.2' })).toBeInTheDocument();
  });

  it('shows the model to the eye too, not only to a screen reader (c-wire 112159 F2)', () => {
    show({ ...ANSWER, model: 'llama3.2', streaming: false, markdown: 'Done.' });
    expect(screen.getByText('llama3.2').closest('.sr-only')).toBeNull();
  });

  it('breaks a long model name under the answer, so that the card does not cut it off (c-cor 121314 F1)', () => {
    // As long as the settings take a model name to be, with nothing in it that a line may break at.
    const model = 'abcdefghij'.repeat(10);
    show({ ...ANSWER, model, streaming: false, markdown: 'Done.' });
    expect(screen.getByText(model)).toHaveClass('[overflow-wrap:anywhere]');
  });

  it('tells the user why another model answered, above the answer', () => {
    show({
      ...ANSWER,
      streaming: false,
      markdown: 'Hello from here.',
      notice: 'Switched from OpenAI to Ollama llama3.2: it could not be reached.',
    });
    const notice = screen.getByText(
      'Switched from OpenAI to Ollama llama3.2: it could not be reached.',
    );
    const answer = screen.getByText('Hello from here.');
    expect(notice.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says nothing about a switch when there was none', () => {
    show({ ...ANSWER, streaming: false, markdown: 'Plain answer.' });
    expect(screen.queryByText(/Switched/)).not.toBeInTheDocument();
  });

  it('breaks a document path that has no space to break at, and leaves a table that is too wide to scroll sideways', () => {
    const path = `C:\\Users\\priya\\Documents\\${'AnnualReportFinal2026'.repeat(6)}.docx`;
    show({
      ...ANSWER,
      streaming: false,
      markdown: [
        `I found it here: ${path}`,
        '',
        '| Name | Where |',
        '| --- | --- |',
        `| report | ${path} |`,
      ].join('\n'),
    });
    // The bar hides what runs over its side: the end of the path can only be read if the text wraps.
    const text = screen.getByText(`I found it here: ${path}`).closest('[data-selectable="true"]');
    expect(text).toHaveClass('[overflow-wrap:anywhere]');
    // A table is not squeezed into the card: it scrolls, as it always did.
    expect(screen.getByRole('table').parentElement).toHaveClass(
      'overflow-x-auto',
      '[overflow-wrap:normal]',
    );
  });
});
