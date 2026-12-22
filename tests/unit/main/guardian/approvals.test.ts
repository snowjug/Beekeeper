import { describe, expect, it, vi } from 'vitest';
import type { ConfirmCard } from '@shared/cards';
import { createConfirmationApprovals } from '@main/guardian/approvals';
import type { ApprovalAnswer, ApprovalPrompt } from '@main/guardian/gate';
import { CONFIRM_TTL_MS, createConfirmationService } from '@main/services/confirmation';
import { FakeClock } from '../commands/productivity/fakes';

function setup() {
  const clock = new FakeClock(Date.UTC(2026, 11, 18, 10, 0, 0));
  let counter = 0;
  const settled: string[] = [];
  const confirmations = createConfirmationService({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    newId: () => {
      counter += 1;
      return `id${counter}`;
    },
    onSettled: (event) => settled.push(`${event.action}:${event.status}`),
  });
  const presented: ConfirmCard[] = [];
  const native = vi.fn((_prompt: ApprovalPrompt) => ({
    answer: Promise.resolve<ApprovalAnswer>('approved'),
    cancel: vi.fn(),
  }));
  const approvals = createConfirmationApprovals({
    confirmations,
    present: (card) => presented.push(card),
    native,
  });
  return { clock, confirmations, approvals, presented, settled, native };
}

const prompt = { title: 'Click "Send"', detail: 'Sends it.', confirmLabel: 'Allow', danger: true };

describe('approvals through the confirmation service', () => {
  it('asks in the window of Windows, with no card on the bar, a step that has lines to show', async () => {
    const { approvals, presented, native, confirmations } = setup();
    const asked = { ...prompt, preview: ['- a', '+ b'] };

    await expect(approvals.ask(asked).answer).resolves.toBe('approved');

    expect(native).toHaveBeenCalledWith(asked);
    expect(presented).toEqual([]);
    expect(confirmations.pendingCount()).toBe(0);
  });

  it('shows an agent-action card with the prompt on it', () => {
    const { approvals, presented, confirmations } = setup();
    approvals.ask(prompt);
    expect(presented).toHaveLength(1);
    expect(presented[0]).toMatchObject({
      kind: 'confirm',
      action: 'agent-action',
      title: 'Click "Send"',
      detail: 'Sends it.',
      confirmLabel: 'Allow',
      danger: true,
    });
    expect(presented[0]?.countdownSeconds).toBeUndefined();
    expect(confirmations.pendingCount()).toBe(1);
  });

  it('answers "approved" when the user clicks Allow, and not before', async () => {
    const { approvals, presented, confirmations } = setup();
    const handle = approvals.ask(prompt);
    let answer: string | null = null;
    void handle.answer.then((value) => {
      answer = value;
    });
    await Promise.resolve();
    expect(answer).toBeNull();

    await confirmations.confirm(presented[0]?.confirmId ?? '');
    expect(await handle.answer).toBe('approved');
  });

  it('answers "declined" when the user cancels', async () => {
    const { approvals, presented, confirmations } = setup();
    const handle = approvals.ask(prompt);
    confirmations.cancel(presented[0]?.confirmId ?? '');
    expect(await handle.answer).toBe('declined');
  });

  it('answers "expired" when nobody answers in time', async () => {
    const { approvals, clock, settled } = setup();
    const handle = approvals.ask(prompt);
    clock.advance(CONFIRM_TTL_MS + 1);
    expect(await handle.answer).toBe('expired');
    expect(settled).toEqual(['agent-action:expired']);
  });

  it('withdraws the question when asked to', async () => {
    const { approvals, confirmations } = setup();
    const handle = approvals.ask(prompt);
    handle.cancel();
    expect(confirmations.pendingCount()).toBe(0);
    expect(await handle.answer).toBe('declined');
  });

  it('waits out the countdown of a power step before it answers, and a cancel in it wins', async () => {
    const { approvals, presented, confirmations, clock } = setup();
    const handle = approvals.ask({ ...prompt, countdownSeconds: 10 });
    expect(presented[0]?.countdownSeconds).toBe(10);
    const outcome = await confirmations.confirm(presented[0]?.confirmId ?? '');
    expect(outcome.status).toBe('countdown');
    let answered = false;
    void handle.answer.then(() => {
      answered = true;
    });
    clock.advance(9_000);
    await Promise.resolve();
    expect(answered).toBe(false);
    clock.advance(1_000);
    expect(await handle.answer).toBe('approved');

    const second = approvals.ask({ ...prompt, countdownSeconds: 10 });
    const card = presented[1];
    await confirmations.confirm(card?.confirmId ?? '');
    clock.advance(3_000);
    confirmations.cancel(card?.confirmId ?? '');
    clock.advance(20_000);
    expect(await second.answer).toBe('declined');
  });
});
