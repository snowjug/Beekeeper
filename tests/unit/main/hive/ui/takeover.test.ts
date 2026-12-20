/**
 * The tools that read a window, held to what the user does to the screen while they read, with the host of the tools in
 * memory so that it can say what the composition of the drive tools does not: whether the user does the steps themselves. A
 * user who does (a task that only shows the way) touches the mouse and the keyboard as is expected, and the engine that
 * pauses itself at each touch is let go on at once: that is no takeover of what is being read, and a wait for a step of
 * theirs must not end at the touch that is the step. A stop is a stop for everybody.
 */
import { describe, expect, it, vi } from 'vitest';
import type { CommandResult } from '@shared/cards';
import type { EngineState } from '@shared/hive/drive';
import type { UiControl, UiWindow } from '@shared/hive/ui';
import { allCommands } from '@main/commands';
import type { RunContext } from '@main/commands/types';
import { DesktopError } from '@main/hive/drive/ports';
import type { ReadTarget, WindowReader } from '@main/hive/ui/reader';
import { createUiTools, POLL_MS, type UiToolsHost } from '@main/hive/ui/tools';
import { createFakeLogger, createFakeServices, NOW } from '../../commands/helpers';
import { FakeWindows, win } from '../drive/fakeWindows';

const button = (name: string, enabled = true): UiControl => ({
  id: '',
  name,
  kind: 'button',
  rect: { x: 100, y: 100, width: 80, height: 24 },
  enabled,
  focused: false,
  state: '',
});

const SAVE = button('Save');
const SWITCHED = button('Save', false);

const windowOf =
  (controls: readonly UiControl[]) =>
  (target: ReadTarget): UiWindow => ({
    handle: target.id,
    pid: target.pid,
    title: 'Untitled - Notepad',
    app: 'notepad',
    rect: target.bounds,
    controls: [...controls],
    texts: [],
    concealed: '',
    truncated: false,
    failed: false,
    textCut: false,
    unreadable: false,
  });

/** A reader that answers what it is told to, one read after the other, and runs something as each read is under way. */
class Reader implements WindowReader {
  calls = 0;
  during: ((call: number) => void) | null = null;

  constructor(private answers: Array<(target: ReadTarget) => UiWindow>) {}

  answer(next: Array<(target: ReadTarget) => UiWindow>): void {
    this.answers = next;
    this.calls = 0;
  }

  read(target: ReadTarget): Promise<UiWindow> {
    this.calls += 1;
    this.during?.(this.calls);
    const answer = this.answers[Math.min(this.calls - 1, this.answers.length - 1)];
    if (answer === undefined) return Promise.reject(new Error('no answer'));
    return Promise.resolve(answer(target));
  }
}

function built(userDrives?: () => boolean) {
  const reader = new Reader([windowOf([SAVE])]);
  const windows = new FakeWindows([win('notepad', 'Untitled - Notepad')]);
  const state: { peeked: EngineState | null; generation: string | null } = {
    peeked: 'ready',
    generation: '1.1',
  };
  const met = vi.fn<(taskId: string, error: unknown) => void>();
  const clock = { now: 1_000_000 };
  const host: UiToolsHost = {
    reader,
    windows,
    desktop: {
      show: () => Promise.resolve(),
      peek: () => Promise.resolve(state.peeked),
      interruptions: () => state.generation,
    },
    mayLookAt: () => true,
    mayCapture: () => true,
    sleep: (milliseconds) => {
      clock.now += milliseconds;
      return Promise.resolve();
    },
    deadline: () => new AbortController().signal,
    now: () => clock.now,
    engage: () => Promise.resolve(),
    working: () => undefined,
    frameOf: () => null,
    met,
    describeError: (error) => String(error),
    failure: (_ctx, text) => ({
      cards: [{ kind: 'text', id: 'failure', createdAt: 0, markdown: text }],
      failed: true,
    }),
    note: (_ctx, markdown) => ({ kind: 'text', id: 'note', createdAt: 0, markdown }),
    request: () => {
      throw new Error('a module asks nothing of Guardian');
    },
    hidden: (id, number, title, run) => ({
      id,
      number,
      group: 'assistant',
      title,
      icon: 'screenshot',
      examples: [],
      match: () => null,
      run,
    }),
    words: { screenOff: 'The screen is off.', offLimits: 'That window is never looked at.' },
    ...(userDrives === undefined ? {} : { userDrives }),
  };
  const tools = createUiTools(host);
  const ctx: RunContext = {
    now: NOW,
    turns: [],
    settings: { units: 'metric', weatherLocation: { mode: 'auto', city: '' }, aiConfigured: false },
    services: createFakeServices(allCommands),
    logger: createFakeLogger(),
    signal: new AbortController().signal,
    newId: () => 'card',
  };
  const run = async (id: string, slots: Record<string, unknown>): Promise<CommandResult> => {
    const module = tools.modules.find((one) => one.id === id);
    if (module === undefined) throw new Error(`no module ${id}`);
    return module.run({ taskId: 'task-1', ...slots }, ctx);
  };
  return { reader, state, met, run };
}

const wordsOf = (result: CommandResult): string =>
  result.cards.map((card) => (card.kind === 'text' ? card.markdown : '')).join('\n');

describe('a read of a window while the user does the steps themselves', () => {
  it('is used when the engine says that it was paused at a touch: that is the user doing a step, and the task is not told of a takeover', async () => {
    const { state, met, run } = built(() => true);
    state.peeked = 'paused';
    const result = await run('ui-read', { text: false });
    expect(result.failed).toBeUndefined();
    expect(wordsOf(result)).toContain('r1.1 button "Save"');
    expect(met).not.toHaveBeenCalled();
  });

  it('is used when the mark of the session moved during it: the touches of the user are the steps', async () => {
    const { reader, state, met, run } = built(() => true);
    reader.during = () => {
      state.generation = '1.2';
    };
    const result = await run('ui-read', { text: false });
    expect(result.failed).toBeUndefined();
    expect(wordsOf(result)).toContain('r1.1 button "Save"');
    expect(met).not.toHaveBeenCalled();
  });

  it("is not used when the session was stopped, though: a stop is nobody's step", async () => {
    const { state, met, run } = built(() => true);
    state.peeked = 'stopped';
    const result = await run('ui-read', { text: false });
    expect(result.failed).toBe(true);
    expect(wordsOf(result)).toContain('took over');
    expect(wordsOf(result)).not.toContain('Save');
    expect(met).toHaveBeenCalledWith('task-1', expect.any(DesktopError));
    expect(met.mock.calls[0]?.[1]).toMatchObject({ code: 'stopped' });
  });

  it('is judged as the user is when it is done: a user who did the steps before may not now', async () => {
    let drives = true;
    const { state, met, run } = built(() => drives);
    state.peeked = 'paused';
    expect((await run('ui-read', { text: false })).failed).toBeUndefined();
    drives = false;
    const result = await run('ui-read', { text: false });
    expect(result.failed).toBe(true);
    expect(wordsOf(result)).toContain('took over');
    expect(met.mock.calls[0]?.[1]).toMatchObject({ code: 'paused' });
  });

  it.each([
    ['a user who does not do the steps', () => false],
    ['nothing that says whether they do', undefined],
  ])('is not used when the engine says that it was paused, with %s', async (_what, userDrives) => {
    const { state, met, run } = built(userDrives);
    state.peeked = 'paused';
    const result = await run('ui-read', { text: false });
    expect(result.failed).toBe(true);
    expect(wordsOf(result)).toContain('took over');
    expect(met.mock.calls[0]?.[1]).toMatchObject({ code: 'paused' });
  });
});

describe('a wait for a change while the user does the steps themselves', () => {
  it('is not ended by the touch that is the step: what it shows is told', async () => {
    const { reader, state, met, run } = built(() => true);
    expect((await run('ui-read', { text: false })).failed).toBeUndefined();
    reader.answer([windowOf([SWITCHED])]);
    reader.during = (call) => {
      if (call === 1) {
        state.peeked = 'paused';
        state.generation = '1.2';
      }
    };
    const result = await run('ui-watch', { seconds: Math.ceil((POLL_MS * 4) / 1000) });
    expect(result.failed).toBeUndefined();
    expect(wordsOf(result)).toContain('Something changed in the window');
    expect(wordsOf(result)).toContain('button "Save" is disabled now.');
    expect(met).not.toHaveBeenCalled();
  });

  it('is ended by a touch when the user does not do the steps: the same wait, the same touch', async () => {
    const { reader, state, met, run } = built(() => false);
    expect((await run('ui-read', { text: false })).failed).toBeUndefined();
    reader.answer([windowOf([SWITCHED])]);
    reader.during = (call) => {
      if (call === 1) {
        state.peeked = 'paused';
        state.generation = '1.2';
      }
    };
    const result = await run('ui-watch', { seconds: Math.ceil((POLL_MS * 4) / 1000) });
    expect(result.failed).toBe(true);
    expect(wordsOf(result)).toContain('took over');
    expect(wordsOf(result)).not.toContain('Something changed');
    expect(met.mock.calls[0]?.[1]).toMatchObject({ code: 'paused' });
  });
});
