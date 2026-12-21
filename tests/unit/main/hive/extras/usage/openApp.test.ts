import { describe, expect, it, vi } from 'vitest';
import { openAppCommand, type OpenAppSlots } from '@main/commands/apps-web/open-app';
import { normalizeInput } from '@main/commands/text';
import type { ParseContext } from '@main/commands/types';
import type { UsageService } from '@main/hive/extras/usage/ports';
import type { AppMatch } from '@main/system/types';
import type { ConversationTurn } from '@shared/cards';
import { createHarness, NOW } from '../../../commands/apps-web/support';

function hit(name: string, score: number): AppMatch {
  return {
    app: { name, key: name.toLowerCase(), kind: 'shortcut', target: `C:\\Start\\${name}.lnk` },
    score,
  };
}

/** Three apps that come close to each other: the command asks which one is meant. */
const CLOSE: AppMatch[] = [
  hit('Code Blocks', 0.8),
  hit('Visual Studio', 0.79),
  hit('Visual Studio Code', 0.78),
];

function fakeUsage(
  order?: (choices: readonly AppMatch[]) => AppMatch[],
  kept?: (query: string, choices: readonly AppMatch[]) => AppMatch | null,
) {
  const calls: string[] = [];
  const begin = vi.fn((): number => {
    calls.push('begin');
    return 7;
  });
  const appOpened = vi.fn((_ticket: number, _app: unknown, _from?: string): void => {
    calls.push('appOpened');
  });
  const arrange = vi.fn((choices: readonly AppMatch[]): AppMatch[] =>
    order === undefined ? [...choices] : order(choices),
  );
  // The mock holds the choices as what the command gives it (a match of an app): the port itself takes any choice that names an app.
  const preferred = vi.fn(
    (query: string, choices: readonly AppMatch[]): AppMatch | null =>
      kept?.(query, choices) ?? null,
  );
  const usage = {
    begin,
    appOpened,
    folderUsed: vi.fn(),
    arrange,
    preferred,
  } as unknown as UsageService;
  return { usage, calls, begin, appOpened, arrange, preferred };
}

function harness(matches: AppMatch[], usage?: UsageService) {
  const h = createHarness({
    system: { findApps: () => Promise.resolve(matches), launchApp: vi.fn(() => Promise.resolve()) },
  });
  if (usage !== undefined) h.ctx.services.usage = usage;
  return h;
}

/** What the user's own request is: it has no last word to say, as a step of a task has. */
const forTask = (h: ReturnType<typeof harness>): void => {
  h.ctx.beforeHandoff = () => Promise.resolve(true);
};

const labels = (result: Awaited<ReturnType<typeof openAppCommand.run>>): string[] => {
  const card = result.cards[0];
  return card?.kind === 'status' ? (card.actions ?? []).map((action) => action.label) : [];
};

describe('open-app: counting what the user opens', () => {
  it('counts an app that the user asked for, once, with the ticket taken before the app was started', async () => {
    const { usage, calls, appOpened } = fakeUsage();
    const h = harness([hit('Notepad', 1)], usage);
    const result = await openAppCommand.run({ query: 'notepad' }, h.ctx);
    expect(result.cards[0]).toMatchObject({ title: 'Opening Notepad' });
    expect(appOpened).toHaveBeenCalledTimes(1);
    expect(appOpened).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ key: 'notepad', kind: 'shortcut' }),
      undefined,
    );
    expect(calls).toEqual(['begin', 'appOpened']);
    expect(h.system.launchApp).toHaveBeenCalledTimes(1);
  });

  it('counts the words with the app when the user chose it from a question', async () => {
    const { usage, appOpened } = fakeUsage();
    const h = harness([hit('Visual Studio Code', 1)], usage);
    await openAppCommand.run({ query: 'visual studio code', from: 'code' }, h.ctx);
    expect(appOpened).toHaveBeenCalledWith(7, expect.anything(), 'code');
  });

  it('counts nothing for an app that was not opened, and nothing for a step of a task, which an app that a model chose is no use of the user', async () => {
    const failing = fakeUsage();
    const h = createHarness({
      system: {
        findApps: () => Promise.resolve([hit('Notepad', 1)]),
        launchApp: () => Promise.reject(new Error('refused')),
      },
    });
    h.ctx.services.usage = failing.usage;
    await openAppCommand.run({ query: 'notepad' }, h.ctx);
    expect(failing.appOpened).not.toHaveBeenCalled();

    const task = fakeUsage();
    const asTask = harness([hit('Notepad', 1)], task.usage);
    forTask(asTask);
    await openAppCommand.run({ query: 'notepad' }, asTask.ctx);
    expect(asTask.system.launchApp).toHaveBeenCalledTimes(1);
    expect(task.begin).not.toHaveBeenCalled();
    expect(task.appOpened).not.toHaveBeenCalled();
  });

  it('opens what it opened and says what it said when there are no counters', async () => {
    const without = harness([hit('Notepad', 1)]);
    const withCounters = harness([hit('Notepad', 1)], fakeUsage().usage);
    const a = await openAppCommand.run({ query: 'notepad' }, without.ctx);
    const b = await openAppCommand.run({ query: 'notepad' }, withCounters.ctx);
    expect(b).toEqual(a);
  });
});

describe('open-app: the question to the user, and the order of its answers', () => {
  it('puts the app that the counters name first in the question to the user, and still asks', async () => {
    const used = (choices: readonly AppMatch[]): AppMatch[] =>
      [...choices].sort(
        (a, b) =>
          (b.app.name === 'Visual Studio Code' ? 1 : 0) -
          (a.app.name === 'Visual Studio Code' ? 1 : 0),
      );
    const { usage } = fakeUsage(used);
    const h = harness(CLOSE, usage);
    const result = await openAppCommand.run({ query: 'code' }, h.ctx);
    expect(h.system.launchApp).not.toHaveBeenCalled();
    expect(result.cards[0]).toMatchObject({ title: 'Which one did you mean?' });
    expect(labels(result)).toEqual([
      'Open Visual Studio Code',
      'Open Code Blocks',
      'Open Visual Studio',
    ]);
    expect(result.failed).toBe(true);
  });

  it('says nothing of what was learned in the card, in what is spoken or in the context: the same words as without counters, in another order', async () => {
    const used = (choices: readonly AppMatch[]): AppMatch[] => [...choices].reverse();
    const plain = await openAppCommand.run({ query: 'code' }, harness(CLOSE).ctx);
    const arranged = await openAppCommand.run(
      { query: 'code' },
      harness(CLOSE, fakeUsage(used).usage).ctx,
    );
    // Only the order of the buttons, and of the apps that the context names, is another: nothing is added, and nothing is taken away.
    const sameButOrder = (result: typeof plain) => ({
      ...result,
      cards: [{ ...result.cards[0], actions: undefined }],
      context: {
        chooseFrom: {
          query: 'code',
          keys: [...(result.context as { chooseFrom: { keys: string[] } }).chooseFrom.keys].sort(),
        },
      },
    });
    expect(sameButOrder(arranged)).toEqual(sameButOrder(plain));
    expect(labels(arranged)).toEqual([...labels(plain)].reverse());
    expect([...labels(arranged)].sort()).toEqual([...labels(plain)].sort());
  });

  it('does not arrange the choices of a step of a task: a model must not learn what the user prefers from the order that comes back', async () => {
    const reversing = fakeUsage((choices) => [...choices].reverse());
    const h = harness(CLOSE, reversing.usage);
    forTask(h);
    const result = await openAppCommand.run({ query: 'code' }, h.ctx);
    expect(reversing.arrange).not.toHaveBeenCalled();
    expect(labels(result)).toEqual([
      'Open Code Blocks',
      'Open Visual Studio',
      'Open Visual Studio Code',
    ]);
  });

  it('puts in the context of the question the words that were said and the apps that were offered, in the order that they were offered', async () => {
    const h = harness(CLOSE, fakeUsage((choices) => [...choices].reverse()).usage);
    const result = await openAppCommand.run({ query: 'code' }, h.ctx);
    expect(result.context).toEqual({
      chooseFrom: { query: 'code', keys: ['visual studio code', 'visual studio', 'code blocks'] },
    });
  });
});

function after(
  offered: unknown,
  at = NOW.getTime() - 5_000,
  commandId: string | null = 'open-app',
): ParseContext {
  const turn: ConversationTurn = {
    id: 't1',
    at,
    text: 'open code',
    commandId,
    ...(offered === undefined ? {} : { context: { chooseFrom: offered as never } }),
  };
  return { now: NOW, turns: [turn] };
}

const slotsFor = (text: string, ctx: ParseContext): OpenAppSlots | null =>
  openAppCommand.match(normalizeInput(text), ctx)?.slots ?? null;

describe('open-app: a press of a button of the question is the answer to it', () => {
  const OFFERED = { query: 'code', keys: ['visual studio code', 'visual studio'] };

  it('names the words that the question was asked for, when the request is for one of the apps that were offered', () => {
    expect(slotsFor('open visual studio code', after(OFFERED))).toEqual({
      query: 'visual studio code',
      from: 'code',
      pick: 'visual studio code',
    });
    expect(slotsFor('open visual studio', after(OFFERED))).toEqual({
      query: 'visual studio',
      from: 'code',
      pick: 'visual studio',
    });
  });

  it('names the app that the button named when its key begins with an article, which the words of the request lose', () => {
    const clocks = { query: 'time', keys: ['the clock', 'clock'] };
    expect(slotsFor('open the clock', after(clocks))).toEqual({
      query: 'clock',
      from: 'time',
      pick: 'the clock',
    });
    expect(slotsFor('open clock', after(clocks))).toEqual({
      query: 'clock',
      from: 'time',
      pick: 'clock',
    });
    // Only one key comes to the words: it is the app, though the words were not its key.
    expect(
      slotsFor('open my clock', after({ query: 'time', keys: ['the clock', 'notes'] })),
    ).toEqual({ query: 'clock', from: 'time', pick: 'the clock' });
  });

  it('names the words but no app when two of the keys that were offered come to the words that were said and none is what was said', () => {
    expect(
      slotsFor('open my clock', after({ query: 'time', keys: ['the clock', 'a clock'] })),
    ).toEqual({ query: 'clock', from: 'time' });
  });

  it.each([
    ['an app that was not offered', 'open notepad', OFFERED, undefined],
    [
      'a question that was asked a long time ago',
      'open visual studio code',
      OFFERED,
      NOW.getTime() - 11 * 60_000,
    ],
    ['no question', 'open visual studio code', undefined, undefined],
    [
      'a context that is not what a question leaves',
      'open visual studio code',
      'a text',
      undefined,
    ],
    [
      'keys that are not a list',
      'open visual studio code',
      { query: 'code', keys: 'visual studio code' },
      undefined,
    ],
    [
      'words that are not a text',
      'open visual studio code',
      { query: 5, keys: ['visual studio code'] },
      undefined,
    ],
  ])('is a request of its own for %s', (_why, text, offered, at) => {
    expect(slotsFor(text, after(offered, at))).toEqual({ query: text.slice('open '.length) });
  });

  it('is a request of its own when the turn before was another command', () => {
    expect(slotsFor('open visual studio code', after(OFFERED, undefined, 'weather'))).toEqual({
      query: 'visual studio code',
    });
  });

  it('is a request of its own when nothing came before', () => {
    expect(slotsFor('open visual studio code', { now: NOW, turns: [] })).toEqual({
      query: 'visual studio code',
    });
  });
});

describe('open-app: the answer to a question is the app that its button named', () => {
  it('opens that app, though the words come as close to another one that the question would be asked again, and counts the choice with it', async () => {
    const { usage, appOpened } = fakeUsage();
    const h = harness([hit('Visual Studio', 0.8), hit('Visual Studio Code', 0.79)], usage);
    // Without the answer, the same words ask the same question again.
    const asked = await openAppCommand.run(
      { query: 'visual studio' },
      harness([hit('Visual Studio', 0.8), hit('Visual Studio Code', 0.79)]).ctx,
    );
    expect(asked.cards[0]).toMatchObject({ title: 'Which one did you mean?' });

    const result = await openAppCommand.run(
      { query: 'visual studio', from: 'code', pick: 'visual studio' },
      h.ctx,
    );
    expect(result.cards[0]).toMatchObject({ title: 'Opening Visual Studio' });
    expect(h.system.launchApp).toHaveBeenCalledTimes(1);
    expect(h.system.launchApp).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'visual studio' }),
      expect.anything(),
    );
    expect(appOpened).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ key: 'visual studio' }),
      'code',
    );
  });

  it('opens the app whose key begins with an article, and not the one that has the words as its name', async () => {
    const { usage, appOpened } = fakeUsage();
    const h = harness([hit('Clock', 0.95), hit('The Clock', 0.9)], usage);
    const result = await openAppCommand.run(
      { query: 'clock', from: 'time', pick: 'the clock' },
      h.ctx,
    );
    expect(result.cards[0]).toMatchObject({ title: 'Opening The Clock' });
    expect(h.system.launchApp).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'the clock' }),
      expect.anything(),
    );
    expect(appOpened).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ key: 'the clock' }),
      'time',
    );
  });

  it('decides as it always did when the app that the button named is not among what was found, and when no button was pressed', async () => {
    const missing = harness([hit('Notepad', 1)]);
    const result = await openAppCommand.run(
      { query: 'notepad', from: 'note', pick: 'the notes' },
      missing.ctx,
    );
    expect(result.cards[0]).toMatchObject({ title: 'Opening Notepad' });
    const none = harness(CLOSE);
    const asked = await openAppCommand.run({ query: 'code' }, none.ctx);
    expect(asked.cards[0]).toMatchObject({ title: 'Which one did you mean?' });
    expect(none.system.launchApp).not.toHaveBeenCalled();
  });
});

describe('open-app: the app that the user said to open for the words, without being asked', () => {
  const VSC = (choices: readonly AppMatch[]): AppMatch | null =>
    choices.find((one) => one.app.name === 'Visual Studio Code') ?? null;

  it('opens it instead of asking, says on the card why and where to change it, counts the app and not a choice, and puts nothing in order', async () => {
    const { usage, appOpened, arrange, preferred } = fakeUsage(undefined, (_query, choices) =>
      VSC(choices),
    );
    const h = harness(CLOSE, usage);
    const result = await openAppCommand.run({ query: 'code' }, h.ctx);
    expect(preferred).toHaveBeenCalledWith('code', expect.any(Array));
    expect(result.cards[0]).toMatchObject({
      title: 'Opening Visual Studio Code',
      detail: 'You chose it for \u201Ccode\u201D. You can change that in Settings > Memory.',
    });
    expect(result.speech).toBe('Opening Visual Studio Code.');
    expect(result.failed).toBeUndefined();
    expect(h.system.launchApp).toHaveBeenCalledTimes(1);
    expect(h.system.launchApp).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'visual studio code' }),
      expect.anything(),
    );
    expect(appOpened).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ key: 'visual studio code' }),
      undefined,
    );
    expect(arrange).not.toHaveBeenCalled();
  });

  it('asks as it always did when nothing is kept for the words, in the order of use', async () => {
    const { usage, preferred, arrange } = fakeUsage((choices) => [...choices].reverse());
    const h = harness(CLOSE, usage);
    const result = await openAppCommand.run({ query: 'code' }, h.ctx);
    expect(preferred).toHaveBeenCalledTimes(1);
    expect(arrange).toHaveBeenCalledTimes(1);
    expect(result.cards[0]).toMatchObject({ title: 'Which one did you mean?' });
    expect(h.system.launchApp).not.toHaveBeenCalled();
    expect(labels(result)).toEqual([
      'Open Visual Studio Code',
      'Open Visual Studio',
      'Open Code Blocks',
    ]);
  });

  it('is not given to a step of a task, which is asked the question: a model must not have it done for it, or learn from it', async () => {
    const { usage, preferred, begin, appOpened } = fakeUsage(undefined, (_query, choices) =>
      VSC(choices),
    );
    const h = harness(CLOSE, usage);
    forTask(h);
    const result = await openAppCommand.run({ query: 'code' }, h.ctx);
    expect(preferred).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(appOpened).not.toHaveBeenCalled();
    expect(result.cards[0]).toMatchObject({ title: 'Which one did you mean?' });
    expect(h.system.launchApp).not.toHaveBeenCalled();
  });

  it('opens what the user named by pressing a button, and not what is kept: the answer to a question is the answer', async () => {
    const { usage, appOpened } = fakeUsage(undefined, (_query, choices) => VSC(choices));
    const h = harness([hit('Visual Studio', 0.8), hit('Visual Studio Code', 0.79)], usage);
    const result = await openAppCommand.run(
      { query: 'visual studio', from: 'code', pick: 'visual studio' },
      h.ctx,
    );
    expect(result.cards[0]).toMatchObject({ title: 'Opening Visual Studio' });
    expect(appOpened).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ key: 'visual studio' }),
      'code',
    );
  });
});
