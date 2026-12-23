import { describe, expect, it, vi } from 'vitest';
import type { GuardTask } from '@main/guardian/gate';
import { TaskTree } from '@main/guardian/tree';
import type { InjectionSeverity, WrappedContent } from '@main/guardian/untrusted';
import { watchForOrders } from '@main/hive/queen/watch';

// p5-code-review P1 (task card): the task that a tool is handed is the task, with the two ways that a tool can taint it told, so that the
// card can say that text that gave orders was read even when the memories taint the task as well.

const scanned = (severity: InjectionSeverity): WrappedContent => ({
  text: `read, ${severity}`,
  source: 'tool',
  scan: { severity, findings: [], hidden: 0 },
  truncated: false,
  originalLength: 4,
});

function setup(severity: InjectionSeverity = 'none') {
  const controller = new AbortController();
  const state = { tainted: false };
  const authorized = Promise.resolve({ status: 'denied' });
  const ran = Promise.resolve({ status: 'done' });
  const wrapped = scanned(severity);
  const real = {
    taskId: 'task-7',
    signal: controller.signal,
    tree: new TaskTree('task-7'),
    grants: vi.fn((): string[] => ['clipboard.paste']),
    get tainted() {
      return state.tainted;
    },
    authorize: vi.fn(() => authorized),
    run: vi.fn(() => ran),
    observe: vi.fn(() => wrapped),
    taint: vi.fn(() => {
      state.tainted = true;
    }),
    keepPrivate: vi.fn(),
    end: vi.fn(),
    cancel: vi.fn(),
  };
  const onOrders = vi.fn();
  const watched = watchForOrders(real as unknown as GuardTask, onOrders);
  return { real, watched, onOrders, controller, state, authorized, ran, wrapped };
}

describe('the task as a tool sees it', () => {
  it('is the task: its id, its signal and whether it is tainted are those of the task, now and later', () => {
    const { watched, controller, state } = setup();
    expect(watched.taskId).toBe('task-7');
    expect(watched.signal).toBe(controller.signal);
    expect(watched.tainted).toBe(false);
    state.tainted = true;
    expect(watched.tainted).toBe(true);
  });

  it('is of the same request as the task: the tree is the task’s own, and so are the permissions that it was given', () => {
    const { real, watched } = setup();
    expect(watched.tree).toBe(real.tree);
    expect(watched.grants()).toEqual(['clipboard.paste']);
    expect(real.grants).toHaveBeenCalledTimes(1);
  });

  it('hands what a tool asks of the task to the task, as it was asked, and gives back what the task gives', async () => {
    const { real, watched, onOrders, authorized, ran } = setup();
    const request = { kind: 'input.click', summary: 'Click Save' } as unknown as Parameters<
      GuardTask['authorize']
    >[0];
    const execute = vi.fn(() => Promise.resolve('clicked'));
    const failed = vi.fn(() => false);

    expect(watched.authorize(request)).toBe(authorized);
    expect(real.authorize).toHaveBeenCalledWith(request);
    expect(watched.run(request, execute, failed)).toBe(ran);
    expect(real.run).toHaveBeenCalledWith(request, execute, failed);
    watched.keepPrivate();
    expect(real.keepPrivate).toHaveBeenCalledTimes(1);
    watched.end('failed');
    expect(real.end).toHaveBeenCalledWith('failed');
    watched.cancel('shutdown');
    expect(real.cancel).toHaveBeenCalledWith('shutdown');
    await Promise.all([authorized, ran]);
    expect(onOrders).not.toHaveBeenCalled();
  });

  it.each(['medium', 'high'] as const)(
    'tells when what a tool read taints the task, as Guardian sees it: a %s finding',
    (severity) => {
      const { real, watched, onOrders, wrapped } = setup(severity);
      const options = { source: 'tool', label: 'open app' } as const;
      expect(watched.observe('words', options)).toBe(wrapped);
      expect(real.observe).toHaveBeenCalledWith('words', options);
      expect(onOrders).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['none', 'low'] as const)(
    'does not tell when what a tool read does not taint the task: a %s finding',
    (severity) => {
      const { watched, onOrders, wrapped } = setup(severity);
      expect(watched.observe('words', { source: 'tool' })).toBe(wrapped);
      expect(onOrders).not.toHaveBeenCalled();
    },
  );

  it('tells when a tool taints the task for a reason of its own, and the task is told the note as it was given', () => {
    const { real, watched, onOrders, state } = setup();
    watched.taint('A picture reached the model without its words having been read.');
    expect(real.taint).toHaveBeenCalledWith(
      'A picture reached the model without its words having been read.',
    );
    expect(state.tainted).toBe(true);
    expect(onOrders).toHaveBeenCalledTimes(1);
  });
});
