/**
 * Focus mode in the bar (TO-16): the bar learns where it stands when it starts and every time it is shown (an event may have been missed while the window was away), follows the changes that main tells it of,
 * and has a chip that says how long is left, once a minute and not in a live region, with a button to end it.
 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FocusView } from '@shared/hive/tools/focus/ipc';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { FocusChip } from '@renderer/assistant/FocusChip';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice } from './support';

const MINUTE = 60_000;
const OFF: FocusView = { active: false };
const on = (endsAt: number, keeping: 'none' | 'keeping' = 'none'): FocusView => ({
  active: true,
  endsAt,
  keeping,
});

beforeEach(() => {
  act(() => {
    useAssistantStore.getState().reset();
    useAssistantStore.getState().setFocus(OFF);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('what the bar knows of focus mode', () => {
  it('learns at start whether it is on, and starts without it when main cannot say', async () => {
    const end = Date.now() + 20 * MINUTE;
    const known = createBridge(baseHandlers({ 'focus:status': () => on(end, 'keeping') }));
    const stopKnown = await new AssistantController(known.bridge, voice()).start();
    expect(useAssistantStore.getState().focus).toEqual(on(end, 'keeping'));
    stopKnown();

    act(() => useAssistantStore.getState().setFocus(OFF));
    const unknown = createBridge(
      baseHandlers({
        'focus:status': () => {
          throw new Error('not ready');
        },
      }),
    );
    const stopUnknown = await new AssistantController(unknown.bridge, voice()).start();
    expect(useAssistantStore.getState().focus).toEqual(OFF);
    expect(useAssistantStore.getState().settings).not.toBeNull();
    stopUnknown();
  });

  it('follows the main process when focus begins, is extended or ends elsewhere, and stops following when the bar is stopped', async () => {
    const fake = createBridge(baseHandlers({ 'focus:status': () => OFF }));
    const stop = await new AssistantController(fake.bridge, voice()).start();
    const end = Date.now() + 25 * MINUTE;
    fake.emit('focus:changed', on(end));
    expect(useAssistantStore.getState().focus).toEqual(on(end));
    fake.emit('focus:changed', on(end + 10 * MINUTE));
    expect(useAssistantStore.getState().focus).toEqual(on(end + 10 * MINUTE));
    fake.emit('focus:changed', OFF);
    expect(useAssistantStore.getState().focus).toEqual(OFF);
    stop();
    fake.emit('focus:changed', on(end));
    expect(useAssistantStore.getState().focus).toEqual(OFF);
  });

  it('asks again each time that the bar is shown, and keeps what it knows when the bar is reset', async () => {
    const end = Date.now() + 25 * MINUTE;
    let answer: FocusView = OFF;
    const fake = createBridge(
      baseHandlers({
        'focus:status': () => answer,
        'hive:tasks': () => [],
      }),
    );
    const stop = await new AssistantController(fake.bridge, voice()).start();
    expect(fake.inputsOf('focus:status')).toHaveLength(1);
    // The window was away and missed the event: it is told when it is shown.
    answer = on(end);
    fake.emit('assistant:show', { source: 'hotkey', listen: false });
    await vi.waitFor(() => expect(useAssistantStore.getState().focus).toEqual(on(end)));
    expect(fake.inputsOf('focus:status')).toHaveLength(2);
    act(() => useAssistantStore.getState().reset());
    expect(useAssistantStore.getState().focus).toEqual(on(end));
    stop();
  });

  it('ends it when the person presses the button, and shows what main says of it', async () => {
    const end = Date.now() + 25 * MINUTE;
    const fake = createBridge(
      baseHandlers({ 'focus:status': () => on(end), 'focus:end': () => OFF }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();
    await controller.endFocus();
    expect(fake.inputsOf('focus:end')).toHaveLength(1);
    expect(useAssistantStore.getState().focus).toEqual(OFF);
    stop();
  });

  it('keeps what it knew when ending fails, and says that it could not', async () => {
    const end = Date.now() + 25 * MINUTE;
    const fake = createBridge(
      baseHandlers({
        'focus:status': () => on(end),
        'focus:end': () => {
          throw new Error('main did not answer');
        },
      }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();
    await controller.endFocus();
    expect(useAssistantStore.getState().focus).toEqual(on(end));
    expect(useAssistantStore.getState().notice?.text).toBe('Could not end focus mode.');
    stop();
  });

  /** An answer of main that comes when the test says so. */
  function late() {
    let answer: (view: FocusView) => void = () => undefined;
    const promise = new Promise<FocusView>((resolve) => {
      answer = resolve;
    });
    return { promise, answer };
  }

  it('does not let a late answer to what it asked at start overwrite a change that main told while it waited', async () => {
    const end = Date.now() + 25 * MINUTE;
    const held = late();
    const fake = createBridge(baseHandlers({ 'focus:status': () => held.promise }));
    const starting = new AssistantController(fake.bridge, voice()).start();
    await vi.waitFor(() => expect(fake.inputsOf('focus:status')).toHaveLength(1));
    fake.emit('focus:changed', on(end));
    // The answer is of a moment before the change: focus was not on.
    held.answer(OFF);
    const stop = await starting;
    expect(useAssistantStore.getState().focus).toEqual(on(end));
    stop();
  });

  it('does not let a late answer to what it asked when it was shown overwrite a change that main told while it waited', async () => {
    const end = Date.now() + 25 * MINUTE;
    const held = late();
    let asked = 0;
    const fake = createBridge(
      baseHandlers({
        'focus:status': () => {
          asked += 1;
          return asked === 1 ? on(end) : held.promise;
        },
        'hive:tasks': () => [],
      }),
    );
    const stop = await new AssistantController(fake.bridge, voice()).start();
    fake.emit('assistant:show', { source: 'hotkey', listen: false });
    await vi.waitFor(() => expect(fake.inputsOf('focus:status')).toHaveLength(2));
    // Focus ends while the question is on its way, and then the answer of before the end comes.
    fake.emit('focus:changed', OFF);
    held.answer(on(end));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useAssistantStore.getState().focus).toEqual(OFF);
    stop();
  });

  it('does not let the answer to the button overwrite a change that main told before it came', async () => {
    const end = Date.now() + 25 * MINUTE;
    const held = late();
    const fake = createBridge(
      baseHandlers({ 'focus:status': () => on(end), 'focus:end': () => held.promise }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();
    const ending = controller.endFocus();
    await vi.waitFor(() => expect(fake.inputsOf('focus:end')).toHaveLength(1));
    // Focus was begun again by words, and its change is told before the answer to the end that was asked for.
    fake.emit('focus:changed', on(end + 10 * MINUTE));
    held.answer(OFF);
    await ending;
    expect(useAssistantStore.getState().focus).toEqual(on(end + 10 * MINUTE));
    stop();
  });

  it('takes the answer to a question when nothing was told meanwhile', async () => {
    const end = Date.now() + 25 * MINUTE;
    const held = late();
    const fake = createBridge(
      baseHandlers({ 'focus:status': () => on(end), 'focus:end': () => held.promise }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();
    const ending = controller.endFocus();
    await vi.waitFor(() => expect(fake.inputsOf('focus:end')).toHaveLength(1));
    held.answer(OFF);
    await ending;
    expect(useAssistantStore.getState().focus).toEqual(OFF);
    stop();
  });
});

function chip(view: FocusView) {
  const fake = createBridge(baseHandlers({ 'focus:status': () => view, 'focus:end': () => OFF }));
  const controller = new AssistantController(fake.bridge, voice());
  act(() => useAssistantStore.getState().setFocus(view));
  render(
    <ControllerContext.Provider value={controller}>
      <FocusChip />
    </ControllerContext.Provider>,
  );
  return { fake, controller };
}

describe('the chip of focus mode', () => {
  it('is not there while focus is off', () => {
    chip(OFF);
    expect(screen.queryByRole('group', { name: 'Focus mode' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End focus' })).not.toBeInTheDocument();
  });

  it('says how long is left, in words, and has a button to end it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 10, 10, 15, 0, 0));
    const { fake } = chip(on(Date.now() + 12 * MINUTE - 5_000));
    const group = screen.getByRole('group', { name: 'Focus mode' });
    expect(group).toHaveTextContent('Focus: 12 minutes left');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole('button', { name: 'End focus' }));
    expect(fake.inputsOf('focus:end')).toHaveLength(1);
  });

  it('says when the keeping of the windows was stopped, and nothing of it otherwise', () => {
    chip({ active: true, endsAt: Date.now() + 12 * MINUTE, keeping: 'stopped' });
    expect(screen.getByRole('group', { name: 'Focus mode' })).toHaveTextContent(
      'Windows are not kept minimized',
    );
  });

  it.each(['keeping', 'none', 'windows-off', 'unavailable', 'cannot-look'] as const)(
    'does not say it when the keeping is "%s": a window that is not kept for another reason has its own words in Settings',
    (keeping) => {
      chip({ active: true, endsAt: Date.now() + 12 * MINUTE, keeping });
      expect(screen.getByRole('group', { name: 'Focus mode' })).not.toHaveTextContent(
        'not kept minimized',
      );
    },
  );

  it('looks at the clock again when the end that it is told moves, as when the clock of the PC is set back', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 10, 15, 0, 0));
    chip(on(Date.now() + 30 * MINUTE));
    const group = screen.getByRole('group', { name: 'Focus mode' });
    expect(group).toHaveTextContent('Focus: 30 minutes left');
    // The clock is set back an hour, and main tells of the same focus by the new clock: the minutes left are the same.
    vi.setSystemTime(new Date(2026, 10, 10, 14, 0, 0));
    act(() => useAssistantStore.getState().setFocus(on(Date.now() + 30 * MINUTE)));
    expect(group).toHaveTextContent('Focus: 30 minutes left');
  });

  it('is told once a minute and not in a live region: the minutes going by are not announced', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 10, 15, 0, 0));
    chip(on(Date.now() + 3 * MINUTE));
    const group = screen.getByRole('group', { name: 'Focus mode' });
    expect(group).toHaveTextContent('Focus: 3 minutes left');
    act(() => {
      vi.advanceTimersByTime(MINUTE);
    });
    expect(group).toHaveTextContent('Focus: 2 minutes left');
    act(() => {
      vi.advanceTimersByTime(MINUTE);
    });
    expect(group).toHaveTextContent('Focus: 1 minute left');
    act(() => {
      vi.advanceTimersByTime(MINUTE);
    });
    expect(group).toHaveTextContent('Focus: less than a minute left');
    expect(group.querySelector('[aria-live]')).toBeNull();
    expect(group.closest('[aria-live]')).toBeNull();
    expect(group).not.toHaveAttribute('aria-live');
    expect(group).not.toHaveAttribute('role', 'status');
  });
});
