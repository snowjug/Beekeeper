import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Card, ConfirmCard, StatusCard } from '@shared/cards';
import { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice, type Handler } from './support';

const ASK: ConfirmCard = {
  kind: 'confirm',
  id: 'card-1',
  createdAt: 1,
  confirmId: 'confirm-1',
  action: 'agent-action',
  title: 'Click "Send" in Mail',
  detail: 'This kind of step always needs your click.',
  confirmLabel: 'Allow',
  danger: true,
};

const SHUTDOWN: ConfirmCard = {
  ...ASK,
  id: 'card-2',
  confirmId: 'confirm-2',
  action: 'shutdown',
  title: 'Shut down your PC?',
  confirmLabel: 'Shut down',
};

const TIME: StatusCard = {
  kind: 'status',
  id: 'card-3',
  createdAt: 1,
  tone: 'neutral',
  icon: 'info',
  title: 'It is 10:00',
};

function titles(cards: readonly Card[]): string[] {
  return cards.map((card) => (card.kind === 'status' ? card.title : card.kind));
}

async function startBar(extra: Record<string, Handler> = {}) {
  const fake = createBridge(baseHandlers(extra));
  const controller = new AssistantController(fake.bridge, voice());
  const stop = await controller.start();
  return { ...fake, controller, stop };
}

beforeEach(() => {
  act(() => useAssistantStore.getState().reset());
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a question of an agent in the bar', () => {
  it('adds the card and pins the bar, which then shows the cards, not the history', async () => {
    const bar = await startBar();
    act(() => useAssistantStore.getState().setView('history'));

    bar.emit('guardian:approval', { card: ASK });

    const state = useAssistantStore.getState();
    expect(state.cards).toEqual([ASK]);
    expect(state.pinned).toBe(true);
    expect(state.view).toBe('home');
    bar.stop();
  });

  it('keeps the bar open when a close was already scheduled', async () => {
    vi.useFakeTimers();
    const bar = await startBar({
      'assistant:submit': () => ({ cards: [TIME], autoCloseMs: 1000 }),
      'assistant:close': () => undefined,
    });
    await bar.controller.submit('what time is it', 'text');
    bar.emit('guardian:approval', { card: ASK });

    await vi.advanceTimersByTimeAsync(5000);

    expect(bar.inputsOf('assistant:close')).toEqual([]);
    expect(useAssistantStore.getState().cards).toContainEqual(ASK);
    bar.stop();
  });

  it('keeps the bar open when a live conversation began after a close was scheduled', async () => {
    vi.useFakeTimers();
    const bar = await startBar({
      'assistant:submit': () => ({ cards: [TIME], autoCloseMs: 1000 }),
      'assistant:close': () => undefined,
    });
    await bar.controller.submit('what time is it', 'text');
    act(() =>
      useAssistantStore.getState().setLive({ state: 'on', host: 'api.example.com', words: '' }),
    );

    await vi.advanceTimersByTimeAsync(5000);

    expect(bar.inputsOf('assistant:close')).toEqual([]);
    act(() => useAssistantStore.getState().setLive(null));
    bar.stop();
  });

  it('would have closed on its own without the question, so the test above means something', async () => {
    vi.useFakeTimers();
    const bar = await startBar({
      'assistant:submit': () => ({ cards: [TIME], autoCloseMs: 1000 }),
      'assistant:close': () => undefined,
    });
    await bar.controller.submit('what time is it', 'text');

    await vi.advanceTimersByTimeAsync(5000);

    expect(bar.inputsOf('assistant:close')).toEqual([{ reason: 'auto' }]);
    bar.stop();
  });

  it('stops listening for questions when the bar is torn down', async () => {
    const bar = await startBar();
    bar.stop();
    bar.emit('guardian:approval', { card: ASK });
    expect(useAssistantStore.getState().cards).toEqual([]);
  });
});

describe('answering a question of an agent', () => {
  it('says only "Allowed" once it is allowed: the step has not been done yet', async () => {
    const bar = await startBar({ 'assistant:confirm': () => ({ status: 'executed' }) });
    bar.emit('guardian:approval', { card: ASK });

    await bar.controller.confirm('confirm-1');

    expect(bar.inputsOf('assistant:confirm')).toEqual([{ confirmId: 'confirm-1' }]);
    expect(titles(useAssistantStore.getState().cards)).toEqual(['Allowed']);
    expect(useAssistantStore.getState().cards[0]).toMatchObject({ tone: 'neutral', icon: 'check' });
    bar.stop();
  });

  it('still says "Done" for a power action that ran', async () => {
    const bar = await startBar({ 'assistant:confirm': () => ({ status: 'executed' }) });
    bar.emit('guardian:approval', { card: SHUTDOWN });

    await bar.controller.confirm('confirm-2');

    expect(titles(useAssistantStore.getState().cards)).toEqual(['Done']);
    bar.stop();
  });

  it('shows what the action said of itself, in place of "Done", with the button that it carries', async () => {
    const said: StatusCard = {
      kind: 'status',
      id: 'card-9',
      createdAt: 2,
      tone: 'success',
      icon: 'check',
      title: 'Moved 3 files into 2 folders',
      actions: [{ type: 'command', label: 'Undo', text: 'undo' }],
    };
    const bar = await startBar({ 'assistant:confirm': () => ({ status: 'executed', card: said }) });
    bar.emit('guardian:approval', { card: { ...SHUTDOWN, action: 'file-changes' } });

    await bar.controller.confirm('confirm-2');

    expect(useAssistantStore.getState().cards).toEqual([said]);
    bar.stop();
  });

  it('says that it was stopped, with the stop icon and the stop message, when Esc ended the action: not that it did not work', async () => {
    const bar = await startBar({
      'assistant:confirm': () => ({
        status: 'stopped',
        message: 'It was stopped before it was done.',
      }),
    });
    bar.emit('guardian:approval', { card: SHUTDOWN });

    await bar.controller.confirm('confirm-2');

    const cards = useAssistantStore.getState().cards;
    expect(cards).toMatchObject([
      {
        kind: 'status',
        tone: 'neutral',
        icon: 'stop',
        title: 'Stopped',
        detail: 'It was stopped before it was done.',
      },
    ]);
    expect(titles(cards)).not.toContain('That did not work');
    bar.stop();
  });

  it('says nothing was done when the question had already gone, and tells the others to ask again', async () => {
    const bar = await startBar({ 'assistant:confirm': () => ({ status: 'unknown' }) });
    bar.emit('guardian:approval', { card: ASK });
    bar.emit('guardian:approval', { card: SHUTDOWN });

    await bar.controller.confirm('confirm-1');
    await bar.controller.confirm('confirm-2');

    expect(useAssistantStore.getState().cards).toMatchObject([
      { title: 'That request expired', detail: 'Nothing was done.' },
      { title: 'That request expired', detail: 'Ask me again if you still want it.' },
    ]);
    bar.stop();
  });

  it('keeps the other questions where they are, each answered on its own card', async () => {
    const bar = await startBar({ 'assistant:confirm': () => ({ status: 'executed' }) });
    bar.emit('guardian:approval', { card: ASK });
    bar.emit('guardian:approval', { card: { ...ASK, id: 'card-4', confirmId: 'confirm-4' } });

    await bar.controller.confirm('confirm-4');

    const cards = useAssistantStore.getState().cards;
    expect(cards).toHaveLength(2);
    expect(cards[0]).toEqual(ASK);
    expect(cards[1]).toMatchObject({ kind: 'status', title: 'Allowed' });
    bar.stop();
  });

  it('replaces the question with what the main process says happened to it, a stop for one', async () => {
    const bar = await startBar();
    bar.emit('guardian:approval', { card: ASK });

    bar.emit('assistant:cardUpdate', {
      confirmId: 'confirm-1',
      replacement: {
        kind: 'status',
        id: 'card-9',
        createdAt: 2,
        tone: 'neutral',
        icon: 'stop',
        title: 'Cancelled',
      },
    });

    expect(titles(useAssistantStore.getState().cards)).toEqual(['Cancelled']);
    bar.stop();
  });
});
