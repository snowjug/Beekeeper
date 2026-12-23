import { describe, expect, it } from 'vitest';
import type { StatusCard } from '@shared/cards';
import { replacementForSettled, type StatusCardFactory } from '@main/assistant/settledCards';
import type { ConfirmationSettledEvent } from '@main/services/confirmation';

const status: StatusCardFactory = (tone, icon, title, detail) => ({
  kind: 'status',
  id: 'card',
  createdAt: 1,
  tone,
  icon,
  title,
  ...(detail === undefined ? {} : { detail }),
});

function settle(
  event: Partial<ConfirmationSettledEvent> & Pick<ConfirmationSettledEvent, 'status'>,
): StatusCard | null {
  const card = replacementForSettled(
    { confirmId: 'c1', action: 'empty-recycle-bin', ...event },
    status,
  );
  return card as StatusCard | null;
}

describe('the card that replaces a settled confirmation', () => {
  it('says Done for a power or recycle bin action that ran', () => {
    expect(settle({ status: 'executed' })).toMatchObject({
      tone: 'success',
      icon: 'check',
      title: 'Done',
    });
  });

  it('is what the action says of itself, when it said something, and Done only when it did not', () => {
    const said = status('success', 'check', 'Moved 3 files into 2 folders');
    expect(
      replacementForSettled(
        { confirmId: 'c1', action: 'file-changes', status: 'executed', card: said },
        status,
      ),
    ).toBe(said);
    expect(settle({ action: 'file-changes', status: 'executed' })).toMatchObject({ title: 'Done' });
    // Only an action that ran has anything to say: a failure is told by its message.
    expect(
      settle({ action: 'file-changes', status: 'failed', message: 'It did not work.', card: said }),
    ).toMatchObject({ title: 'That did not work', detail: 'It did not work.' });
  });

  it('says only Allowed for a step of an agent: allowing it is not doing it', () => {
    const card = settle({ action: 'agent-action', status: 'executed' });
    expect(card).toMatchObject({ tone: 'neutral', icon: 'check', title: 'Allowed' });
    expect(card?.title).not.toBe('Done');
  });

  it('tells an expired request to be asked again, except an agent step, which was not done', () => {
    expect(settle({ status: 'expired' })).toMatchObject({
      tone: 'warning',
      title: 'That request expired',
      detail: 'Ask me again if you still want it.',
    });
    expect(settle({ action: 'agent-action', status: 'expired' })).toMatchObject({
      title: 'That request expired',
      detail: 'Nothing was done.',
    });
  });

  it('reports what went wrong with the message it was given', () => {
    expect(
      settle({ status: 'failed', message: "I couldn't empty the Recycle Bin." }),
    ).toMatchObject({
      tone: 'error',
      icon: 'error',
      title: 'That did not work',
      detail: "I couldn't empty the Recycle Bin.",
    });
  });

  it('puts a card on a cancelled question of an agent, so no Allow button is left, and on no other', () => {
    expect(settle({ action: 'agent-action', status: 'cancelled' })).toMatchObject({
      tone: 'neutral',
      icon: 'stop',
      title: 'Cancelled',
    });
    for (const action of [
      'shutdown',
      'restart',
      'sleep',
      'empty-recycle-bin',
      'force-close',
    ] as const) {
      expect(settle({ action, status: 'cancelled' }), action).toBeNull();
    }
  });

  it('says why a change that was cancelled for a reason is not done, so no Confirm button is left', () => {
    expect(
      settle({
        action: 'shutdown',
        status: 'cancelled',
        message: 'Read-only mode was turned on, so nothing was changed.',
      }),
    ).toMatchObject({
      tone: 'warning',
      icon: 'lock',
      title: 'Cancelled',
      detail: 'Read-only mode was turned on, so nothing was changed.',
    });
  });

  it('says that an action was stopped with the stop icon and the stop message: not that it failed, and not with the lock of read-only mode', () => {
    for (const action of ['force-close', 'empty-recycle-bin', 'shutdown'] as const) {
      const card = settle({
        action,
        status: 'stopped',
        message: 'It was stopped before it was done.',
      });
      expect(card, action).toMatchObject({
        tone: 'neutral',
        icon: 'stop',
        title: 'Stopped',
        detail: 'It was stopped before it was done.',
      });
      expect(card?.icon).not.toBe('lock');
      expect(card?.title).not.toBe('That did not work');
    }
  });
});
