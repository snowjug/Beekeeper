import { describe, expect, it, vi } from 'vitest';
import type { ConfirmCard } from '@shared/cards';
import type { AssistantShowEvent } from '@shared/ipc/types';
import { createApprovalPresenter } from '@main/guardian/approvalPresenter';

const CARD: ConfirmCard = {
  kind: 'confirm',
  id: 'card-1',
  createdAt: 1,
  confirmId: 'confirm-1',
  action: 'agent-action',
  title: 'Click "Send" in Mail',
  confirmLabel: 'Allow',
  danger: true,
};

function setup(visible: boolean) {
  const order: string[] = [];
  const shown: AssistantShowEvent[] = [];
  const pinned: boolean[] = [];
  const sent: ConfirmCard[] = [];
  const assistant = {
    isVisible: () => visible,
    show: vi.fn((event: AssistantShowEvent) => {
      order.push('show');
      shown.push(event);
    }),
    setPinned: vi.fn((value: boolean) => {
      order.push('pin');
      pinned.push(value);
    }),
  };
  const present = createApprovalPresenter({
    assistant,
    send: (card) => {
      order.push('send');
      sent.push(card);
    },
  });
  return { present, assistant, order, shown, pinned, sent };
}

describe('presenting a question of Guardian', () => {
  it('shows a hidden bar without listening, pins it and only then sends the card', () => {
    const { present, order, shown, pinned, sent } = setup(false);
    present(CARD);
    expect(order).toEqual(['show', 'pin', 'send']);
    expect(shown).toEqual([{ listen: false, source: 'api' }]);
    expect(pinned).toEqual([true]);
    expect(sent).toEqual([CARD]);
  });

  it('leaves a bar that is already open where it is, pins it and sends the card', () => {
    const { present, assistant, order, sent } = setup(true);
    present(CARD);
    expect(assistant.show).not.toHaveBeenCalled();
    expect(order).toEqual(['pin', 'send']);
    expect(sent).toEqual([CARD]);
  });

  it('presents each question as it comes', () => {
    const { present, sent } = setup(true);
    present(CARD);
    present({ ...CARD, id: 'card-2', confirmId: 'confirm-2' });
    expect(sent.map((card) => card.confirmId)).toEqual(['confirm-1', 'confirm-2']);
  });
});
