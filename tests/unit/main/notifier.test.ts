import { describe, expect, it, vi } from 'vitest';
import { silentLogger } from '@shared/logger';
import { createNotifier, type Notice, type NoticeKind } from '@main/notifier';

function world(options: { supported?: boolean; fail?: boolean } = {}) {
  const shown: { title: string; body: string; onClick?: () => void }[] = [];
  const state = { supported: options.supported ?? true, fail: options.fail ?? false };
  const warnings: string[] = [];
  const notifier = createNotifier({
    supported: () => state.supported,
    show: (notice) => {
      if (state.fail) throw new Error('the PC would not show it');
      shown.push(notice);
    },
    logger: {
      ...silentLogger,
      warn: (...args: unknown[]) => {
        warnings.push(args.map((one) => JSON.stringify(one)).join(' '));
      },
    },
  });
  return { notifier, shown, state, warnings };
}

const notice = (kind: NoticeKind, title = 'Title', body = 'Body'): Notice => ({
  title,
  body,
  kind,
});

describe('showing a notice', () => {
  it('shows what it was given, with what happens when it is clicked', () => {
    const { notifier, shown } = world();
    const onClick = vi.fn();
    expect(notifier.notify({ ...notice('own', 'Time is up', 'Tea'), onClick })).toBe('shown');
    expect(shown).toEqual([{ title: 'Time is up', body: 'Tea', onClick }]);
  });

  it('shows nothing, and says so, where the PC cannot show notices', () => {
    const { notifier, shown, state } = world({ supported: false });
    expect(notifier.notify(notice('own'))).toBe('unsupported');
    expect(shown).toEqual([]);
    state.supported = true;
    expect(notifier.notify(notice('own'))).toBe('shown');
  });

  it('is not made to fail by a PC that would not show one: it says so, and logs without the words of the notice', () => {
    const { notifier, warnings } = world({ fail: true });
    expect(notifier.notify(notice('own', 'Secret title', 'Secret body'))).toBe('failed');
    expect(warnings).toHaveLength(1);
    expect(warnings.join(' ')).not.toContain('Secret');
  });

  it('shows a notice of a kind that it does not know: what it cannot judge is never hidden', () => {
    const { notifier, shown } = world();
    const hold = notifier.hold();
    expect(notifier.notify({ title: 'a', body: 'b', kind: 'urgent' as NoticeKind })).toBe('shown');
    expect(shown).toHaveLength(1);
    expect(notifier.admit('urgent' as NoticeKind)).toBe('shown');
    hold.release();
  });
});

describe('holding notices', () => {
  it('holds the notices that arrive by themselves while a hold is on, and shows the others', () => {
    const { notifier, shown } = world();
    const hold = notifier.hold();
    expect(notifier.holding()).toBe(true);
    expect(notifier.notify(notice('informational', 'Update ready'))).toBe('held');
    expect(notifier.notify(notice('own', 'Time is up'))).toBe('shown');
    expect(notifier.notify(notice('essential', 'Something was left'))).toBe('shown');
    expect(shown.map((one) => one.title)).toEqual(['Time is up', 'Something was left']);
    hold.release();
  });

  it('says how many it held when the hold is let go of, and shows such notices again from then on', () => {
    const { notifier, shown } = world();
    const hold = notifier.hold();
    notifier.notify(notice('informational', 'One', 'first'));
    notifier.notify(notice('informational', 'Two', 'second'));
    expect(hold.release()).toEqual({ count: 2 });
    expect(notifier.holding()).toBe(false);
    expect(notifier.notify(notice('informational', 'Three'))).toBe('shown');
    expect(shown.map((one) => one.title)).toEqual(['Three']);
  });

  it('lets go once: a second release says nothing and changes nothing', () => {
    const { notifier } = world();
    const hold = notifier.hold();
    notifier.notify(notice('informational'));
    expect(hold.release()).toEqual({ count: 1 });
    expect(hold.release()).toEqual({ count: 0 });
    expect(notifier.holding()).toBe(false);
  });

  it('goes on holding while another hold is on, and each hold says what came while it was on', () => {
    const { notifier } = world();
    const first = notifier.hold();
    notifier.notify(notice('informational', 'Before'));
    const second = notifier.hold();
    notifier.notify(notice('informational', 'During'));
    expect(first.release()).toEqual({ count: 2 });
    expect(notifier.holding()).toBe(true);
    expect(notifier.notify(notice('informational', 'After'))).toBe('held');
    expect(second.release()).toEqual({ count: 2 });
    expect(notifier.holding()).toBe(false);
  });

  it('counts every notice and keeps nothing of what they said or what a click would do: a held notice is dropped', () => {
    const { notifier } = world();
    const hold = notifier.hold();
    for (let index = 0; index < 25; index += 1) {
      notifier.notify({
        ...notice('informational', `Secret ${String(index)}`, 'Secret body'),
        onClick: () => undefined,
      });
    }
    const released = hold.release();
    expect(released.count).toBe(25);
    expect(Object.keys(released)).toEqual(['count']);
    expect(JSON.stringify(released)).not.toContain('Secret');
  });

  it('holds nothing where the PC cannot show notices: there is nothing to be held back', () => {
    const { notifier } = world({ supported: false });
    const hold = notifier.hold();
    expect(notifier.notify(notice('informational'))).toBe('unsupported');
    expect(hold.release().count).toBe(0);
  });
});

describe('a notice that its sender shows itself (a toast of the bar)', () => {
  it('is asked about with its kind: held and counted while a hold is on if it arrives by itself, and shown otherwise', () => {
    const { notifier, shown } = world();
    expect(notifier.admit('informational')).toBe('shown');
    const hold = notifier.hold();
    expect(notifier.admit('informational')).toBe('held');
    expect(notifier.admit('own')).toBe('shown');
    expect(notifier.admit('essential')).toBe('shown');
    expect(hold.release()).toEqual({ count: 1 });
    expect(notifier.admit('informational')).toBe('shown');
    expect(shown).toEqual([]);
  });

  it('does not depend on the PC showing notices: a toast is not one of them', () => {
    const { notifier } = world({ supported: false });
    const hold = notifier.hold();
    expect(notifier.admit('informational')).toBe('held');
    expect(hold.release()).toEqual({ count: 1 });
  });
});
