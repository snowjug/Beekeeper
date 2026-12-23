import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActivitySnapshot } from '@shared/hive/activity';
import { useHiveActivity } from '@renderer/settings/hooks/useHiveActivity';
import { clearToasts, renderWithController, startController, toastTitles } from './support';

// AG-15: the page is asked for the activity when it opens and told of every change after; a snapshot that is older than the one that is shown (it was on its way, or it came late) is not shown.

afterEach(() => {
  clearToasts();
  vi.restoreAllMocks();
});

const snap = (revision: number, extra: Partial<ActivitySnapshot> = {}): ActivitySnapshot => ({
  revision,
  recording: true,
  private: false,
  tasks: [],
  recent: [],
  roles: [],
  kept: 0,
  ...extra,
});

function Probe() {
  const screenOf = useHiveActivity();
  return (
    <div>
      <p data-testid="revision">{screenOf.snapshot?.revision ?? 'none'}</p>
      <p data-testid="failed">{String(screenOf.failed)}</p>
      <button type="button" onClick={() => void screenOf.refresh()}>
        refresh
      </button>
      <button type="button" onClick={() => void screenOf.clear()}>
        clear
      </button>
    </div>
  );
}

const revision = (): string => screen.getByTestId('revision').textContent ?? '';

describe('the activity that the page shows', () => {
  it('is what the main process answers when the page opens', async () => {
    const h = await startController({
      section: 'hive',
      handlers: { 'hive:activity': () => snap(4) },
    });
    renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(revision()).toBe('4'));
    expect(h.inputsOf('hive:activity')).toEqual([undefined]);
    h.stop();
  });

  it('takes each change that is told, and none that is older than what it shows', async () => {
    const h = await startController({
      section: 'hive',
      handlers: { 'hive:activity': () => snap(4) },
    });
    renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(revision()).toBe('4'));

    h.emit('hive:activityChanged', snap(7));
    expect(revision()).toBe('7');
    h.emit('hive:activityChanged', snap(6));
    expect(revision()).toBe('7');
    h.emit('hive:activityChanged', snap(7));
    expect(revision()).toBe('7');
    h.emit('hive:activityChanged', snap(8));
    expect(revision()).toBe('8');
    h.stop();
  });

  it('listens before it asks: a change that comes while the answer is on its way is newer than the answer, and the answer does not replace it', async () => {
    const h = await startController({
      section: 'hive',
      handlers: {
        'hive:activity': () => {
          // The main process told of a newer snapshot before the answer to the question reached the page.
          h.emit('hive:activityChanged', snap(9));
          return snap(8);
        },
      },
    });
    renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(h.inputsOf('hive:activity')).toHaveLength(1));
    await waitFor(() => expect(revision()).toBe('9'));
    h.stop();
  });

  it('asks again when the page is opened again, and takes the answer whatever number it has', async () => {
    const answers = [10, 3];
    const h = await startController({
      section: 'hive',
      handlers: { 'hive:activity': () => snap(answers.shift() ?? 0) },
    });
    const first = renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(revision()).toBe('10'));
    first.unmount();

    renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(revision()).toBe('3'));
    expect(h.inputsOf('hive:activity')).toHaveLength(2);
    h.stop();
  });

  it('listens to nothing once the page is closed', async () => {
    const h = await startController({
      section: 'hive',
      handlers: { 'hive:activity': () => snap(1) },
    });
    const view = renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(revision()).toBe('1'));
    view.unmount();
    // Nothing is rendered, and a late change does not reach a page that is gone.
    expect(() => h.emit('hive:activityChanged', snap(2))).not.toThrow();
    h.stop();
  });

  it('says that it could not ask, and is told again by a change or by asking again', async () => {
    let fail = true;
    const h = await startController({
      section: 'hive',
      handlers: {
        'hive:activity': () => {
          if (fail) throw new Error('the main process is busy');
          return snap(3);
        },
      },
    });
    renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(screen.getByTestId('failed').textContent).toBe('true'));
    expect(revision()).toBe('none');

    fail = false;
    act(() => screen.getByRole('button', { name: 'refresh' }).click());
    await waitFor(() => expect(revision()).toBe('3'));
    expect(screen.getByTestId('failed').textContent).toBe('false');
    h.stop();
  });

  it('does not say that it could not ask when it could and a later look fails: it has something to show', async () => {
    let fail = false;
    const h = await startController({
      section: 'hive',
      handlers: {
        'hive:activity': () => {
          if (fail) throw new Error('busy');
          return snap(3);
        },
      },
    });
    renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(revision()).toBe('3'));

    fail = true;
    act(() => screen.getByRole('button', { name: 'refresh' }).click());
    await waitFor(() => expect(h.inputsOf('hive:activity')).toHaveLength(2));
    expect(screen.getByTestId('failed').textContent).toBe('false');
    expect(revision()).toBe('3');
    h.stop();
  });

  it('forgets the history when it is told to, shows what follows it, and says so', async () => {
    const h = await startController({
      section: 'hive',
      handlers: {
        'hive:activity': () => snap(4, { kept: 3 }),
        'hive:clearActivity': () => snap(6, { kept: 0 }),
      },
    });
    renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(revision()).toBe('4'));

    act(() => screen.getByRole('button', { name: 'clear' }).click());

    await waitFor(() => expect(revision()).toBe('6'));
    expect(h.inputsOf('hive:clearActivity')).toEqual([undefined]);
    expect(toastTitles()).toContain('Cleared the record of the tasks');
    h.stop();
  });

  it('says that it could not clear, and shows what it showed', async () => {
    const h = await startController({
      section: 'hive',
      handlers: {
        'hive:activity': () => snap(4, { kept: 3 }),
        'hive:clearActivity': () => {
          throw new Error('nope');
        },
      },
    });
    renderWithController(<Probe />, h.controller);
    await waitFor(() => expect(revision()).toBe('4'));

    act(() => screen.getByRole('button', { name: 'clear' }).click());

    await waitFor(() => expect(toastTitles()).toContain('Could not clear the record of the tasks'));
    expect(revision()).toBe('4');
    expect(toastTitles()).not.toContain('Cleared the record of the tasks');
    h.stop();
  });
});
