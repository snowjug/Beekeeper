import { describe, expect, it, vi } from 'vitest';
import type { ConfirmCard, StatusCard } from '@shared/cards';
import type { AuditEntry } from '@shared/guardian/audit';
import { GuardianSchema, type GuardianSettings } from '@shared/guardian/policy';
import type { AssistantShowEvent } from '@shared/ipc/types';
import { replacementForSettled } from '@main/assistant/settledCards';
import { createConfirmationApprovals } from '@main/guardian/approvals';
import { createApprovalPresenter, declineWhenBarHides } from '@main/guardian/approvalPresenter';
import { AuditLog } from '@main/guardian/audit';
import { Guardian, type GateRequest } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import {
  CONFIRM_TTL_MS,
  createConfirmationService,
  type ConfirmationSettledEvent,
} from '@main/services/confirmation';
import { FakeClock } from '../commands/productivity/fakes';
import { MemoryAuditStorage } from './support';

const START = Date.UTC(2026, 11, 18, 10, 0, 0);

/** The assistant bar as the main process sees it, with the cards it was sent. */
class FakeBar {
  visible = false;
  pinned = false;
  readonly shown: AssistantShowEvent[] = [];
  cards: ConfirmCard[] = [];
  private readonly listeners = new Set<(visible: boolean) => void>();

  isVisible(): boolean {
    return this.visible;
  }

  show(event: AssistantShowEvent): void {
    this.shown.push(event);
    this.visible = true;
    this.pinned = false;
    // The bar starts afresh whenever it is shown.
    this.cards = [];
    for (const listener of this.listeners) listener(true);
  }

  setPinned(pinned: boolean): void {
    this.pinned = pinned;
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.pinned = false;
    for (const listener of this.listeners) listener(false);
  }

  onVisibility(listener: (visible: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** What the bar does with a `guardian:approval` event. */
  receive(card: ConfirmCard): void {
    this.cards.push(card);
  }
}

function setup(initial: Partial<GuardianSettings> = {}, options: { privateMode?: boolean } = {}) {
  const clock = new FakeClock(START);
  const storage = new MemoryAuditStorage();
  const audit = new AuditLog({ storage, now: clock.now });
  const stop = new EmergencyStop();
  let ids = 0;
  const settled: ConfirmationSettledEvent[] = [];
  const confirmations = createConfirmationService({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    newId: () => {
      ids += 1;
      return `id${ids}`;
    },
    onSettled: (event) => settled.push(event),
  });
  // The same registration as the app: the stop reaches every pending confirmation.
  stop.register({ id: 'confirmations', cancel: () => confirmations.cancelAll() });
  const bar = new FakeBar();
  declineWhenBarHides({ assistant: bar, confirmations });
  const guardian = new Guardian({
    settings: () => GuardianSchema.parse(initial),
    audit,
    stop,
    approvals: createConfirmationApprovals({
      confirmations,
      present: createApprovalPresenter({ assistant: bar, send: (card) => bar.receive(card) }),
      native: () => {
        throw new Error('no step of these has lines to show');
      },
    }),
    privateMode: () => options.privateMode ?? false,
    protectedPaths: () => [],
  });
  const entries = (): AuditEntry[] => audit.recent(100).reverse();
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const task = (taskId = 't1') =>
    guardian.beginTask({ taskId, actor: 'queen', instruction: 'send the report to Alex' });
  return { clock, audit, stop, confirmations, settled, bar, guardian, entries, flush, task };
}

type Harness = ReturnType<typeof setup>;

const send: GateRequest = {
  kind: 'input.click',
  summary: 'Click "Send" in Mail',
  detail: 'The button sends the message to Alex.',
  target: { app: 'mail', label: 'Send' },
};

function onlyCard(bar: FakeBar): ConfirmCard {
  const [card, ...rest] = bar.cards;
  if (card === undefined || rest.length > 0) {
    throw new Error(`Expected exactly one card in the bar, found ${bar.cards.length}`);
  }
  return card;
}

function approvalOutcomes(t: Harness): Array<string | undefined> {
  return t
    .entries()
    .filter((entry) => entry.type === 'approval')
    .map((entry) => entry.outcome);
}

describe('a question of an agent, from the gate to the bar and back', () => {
  it('opens the hidden bar pinned with a card, and runs the step only after Allow', async () => {
    const t = setup();
    const execute = vi.fn(() => Promise.resolve('sent'));
    const running = t.task().run(send, execute);
    await t.flush();

    expect(t.bar.visible).toBe(true);
    expect(t.bar.pinned).toBe(true);
    expect(t.bar.shown).toEqual([{ listen: false, source: 'api' }]);
    const card = onlyCard(t.bar);
    expect(card).toMatchObject({
      kind: 'confirm',
      action: 'agent-action',
      title: 'Click "Send" in Mail',
      confirmLabel: 'Allow',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(t.confirmations.pendingCount()).toBe(1);

    await expect(t.confirmations.confirm(card.confirmId)).resolves.toEqual({ status: 'executed' });
    await expect(running).resolves.toMatchObject({
      status: 'done',
      value: 'sent',
      approvedBy: 'user',
    });
    expect(execute).toHaveBeenCalledTimes(1);

    expect(t.entries().map((entry) => entry.type)).toEqual([
      'task',
      'decision',
      'approval',
      'result',
    ]);
    expect(approvalOutcomes(t)).toEqual(['approved']);
    expect(t.audit.verify()).toMatchObject({ ok: true, entries: 4 });
  });

  // c-sec 112841 F2 (P1): the card is the question, and it shows the text of a note as it is kept: the joiners that a drawing needs are on it, and a note with a joiner that no drawing needs gets no card.
  it('puts the text of a note on the card as it is kept, the joiners of a family of emoji in it, and no card for a joiner that no drawing needs', async () => {
    const t = setup();
    const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
    const note = (detail: string): GateRequest => ({
      kind: 'note.write',
      summary: 'Save a note',
      detail,
      detailIsWhole: true,
    });
    const running = t.task().run(note(`buy ${family} a gift`), () => Promise.resolve('saved'));
    await t.flush();
    const card = onlyCard(t.bar);
    expect(card.detail?.endsWith(` buy ${family} a gift`)).toBe(true);
    t.confirmations.cancel(card.confirmId);
    await running;

    const second = t.task('t2');
    const refused = await second.run(note('\u2764\u200d\u2764'), () => Promise.resolve('saved'));
    expect(refused).toMatchObject({ status: 'denied', decision: { code: 'unseen-text' } });
    expect(t.bar.cards).toHaveLength(1);
  });

  it('shows "Allowed" on the card afterwards, never "Done": the step has only been allowed', async () => {
    const t = setup();
    const running = t.task().run(send, () => Promise.resolve(1));
    await t.flush();
    await t.confirmations.confirm(onlyCard(t.bar).confirmId);
    await running;

    const event = t.settled[0];
    expect(event).toMatchObject({ action: 'agent-action', status: 'executed' });
    const replacement = replacementForSettled(
      event as ConfirmationSettledEvent,
      (tone, icon, title, detail): StatusCard => ({
        kind: 'status',
        id: 'x',
        createdAt: 1,
        tone,
        icon,
        title,
        ...(detail === undefined ? {} : { detail }),
      }),
    );
    expect(replacement).toMatchObject({ title: 'Allowed' });
  });

  it('never runs the step when the user cancels, and says so in the audit log', async () => {
    const t = setup();
    const execute = vi.fn(() => Promise.resolve(1));
    const running = t.task().run(send, execute);
    await t.flush();

    expect(t.confirmations.cancel(onlyCard(t.bar).confirmId)).toBe(true);

    await expect(running).resolves.toMatchObject({ status: 'declined', answer: 'declined' });
    expect(execute).not.toHaveBeenCalled();
    expect(approvalOutcomes(t)).toEqual(['declined']);
  });

  it('never runs the step when nobody answers: the question expires', async () => {
    const t = setup();
    const execute = vi.fn(() => Promise.resolve(1));
    const running = t.task().run(send, execute);
    await t.flush();

    t.clock.advance(CONFIRM_TTL_MS);

    await expect(running).resolves.toMatchObject({ status: 'declined', answer: 'expired' });
    expect(execute).not.toHaveBeenCalled();
    expect(approvalOutcomes(t)).toEqual(['expired']);
    expect(t.settled.map((event) => event.status)).toEqual(['expired']);
  });

  it('is withdrawn by the emergency stop, which leaves no Allow that still works', async () => {
    const t = setup();
    const execute = vi.fn(() => Promise.resolve(1));
    const running = t.task().run(send, execute);
    await t.flush();
    const card = onlyCard(t.bar);

    t.stop.trigger('esc');

    await expect(running).resolves.toMatchObject({ status: 'stopped' });
    expect(execute).not.toHaveBeenCalled();
    expect(approvalOutcomes(t)).toEqual(['cancelled']);
    expect(t.confirmations.pendingCount()).toBe(0);
    // A click on the card that is still on screen finds nothing to allow.
    await expect(t.confirmations.confirm(card.confirmId)).resolves.toEqual({ status: 'unknown' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('is declined when the bar is closed, because nobody can see the question any more', async () => {
    const t = setup();
    const execute = vi.fn(() => Promise.resolve(1));
    const running = t.task().run(send, execute);
    await t.flush();

    t.bar.hide();

    await expect(running).resolves.toMatchObject({ status: 'declined', answer: 'declined' });
    expect(execute).not.toHaveBeenCalled();
    expect(t.confirmations.pendingCount()).toBe(0);
    expect(approvalOutcomes(t)).toEqual(['declined']);
  });

  it('does not decline a question just because the bar was shown', async () => {
    const t = setup();
    t.bar.show({ listen: false, source: 'hotkey' });
    const running = t.task().run(send, () => Promise.resolve(1));
    await t.flush();
    // The bar was already open: it is not shown again, which would have wiped what it holds.
    expect(t.bar.shown).toHaveLength(1);
    expect(t.bar.pinned).toBe(true);
    expect(t.confirmations.pendingCount()).toBe(1);
    t.confirmations.cancelAll();
    await running;
  });

  it('keeps several open questions apart, each answered on its own card', async () => {
    const t = setup();
    const first = vi.fn(() => Promise.resolve('first'));
    const second = vi.fn(() => Promise.resolve('second'));
    const one = t.task('t1').run(send, first);
    const two = t
      .task('t2')
      .run(
        { ...send, summary: 'Click "Send" in Chat', target: { app: 'chat', label: 'Send' } },
        second,
      );
    await t.flush();

    expect(t.bar.shown).toHaveLength(1);
    expect(t.bar.cards.map((card) => card.title)).toEqual([
      'Click "Send" in Mail',
      'Click "Send" in Chat',
    ]);
    const [mail, chat] = t.bar.cards;
    if (mail === undefined || chat === undefined) throw new Error('two cards expected');

    t.confirmations.cancel(mail.confirmId);
    await t.confirmations.confirm(chat.confirmId);

    await expect(one).resolves.toMatchObject({ status: 'declined' });
    await expect(two).resolves.toMatchObject({ status: 'done', value: 'second' });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('shows the user what is asked in a private session, while the audit log leaves it out', async () => {
    const t = setup({}, { privateMode: true });
    const running = t.task().run(send, () => Promise.resolve(1));
    await t.flush();

    expect(onlyCard(t.bar).title).toBe('Click "Send" in Mail');
    await t.confirmations.confirm(onlyCard(t.bar).confirmId);
    await running;

    const written = t.entries();
    expect(written.map((entry) => entry.type)).toEqual(['task', 'decision', 'approval', 'result']);
    for (const entry of written) {
      expect(entry.summary, entry.type).toBeUndefined();
      expect(entry.detail, entry.type).toBeUndefined();
      expect(entry.note, entry.type).toBeUndefined();
    }
    expect(JSON.stringify(written)).not.toContain('Alex');
    expect(JSON.stringify(written)).not.toContain('Mail');
  });
});
