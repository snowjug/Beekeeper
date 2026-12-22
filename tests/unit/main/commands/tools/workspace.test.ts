/**
 * Workspaces from the bar: the words that reach the command, what it asks before it starts, replaces or deletes one, and what it says after. The service is the real one, over a PC that a test sets up (the
 * apps that are installed, the windows that are open, the files that open); the confirmation service of the fakes keeps the question, and the test answers it by running what the question would run.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Card, ConfirmCard, StatusCard, TextCard } from '@shared/cards';
import type { WorkspaceItem } from '@shared/hive/tools/workspaces/model';
import { allCommands, createCommandEngine } from '@main/commands';
import type { ConfirmRequest } from '@main/commands/types';
import type { InstalledApp, LastLook } from '@main/system/types';
import { createFakeServices, createFakeSystem, NOW, parseContext, runContext } from '../helpers';
import { listed } from '../../hive/tools/windows/support';
import {
  found,
  idOf,
  shortcut,
  workspace,
  workspacesWorld,
} from '../../hive/tools/workspaces/support';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string): string | null =>
  engine.parse(text, parseContext())?.command.id ?? null;

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};
const text = (card: Card | undefined): TextCard => {
  if (card?.kind !== 'text') throw new Error('not a text card');
  return card;
};
const confirmation = (card: Card | undefined): ConfirmCard => {
  if (card?.kind !== 'confirm') throw new Error('not a confirm card');
  return card;
};

const word: WorkspaceItem = { kind: 'app', app: 'word', slot: 'left' };
const plan: WorkspaceItem = { kind: 'file', path: 'C:\\Users\\me\\Documents\\plan.docx' };
const docs: WorkspaceItem = { kind: 'url', url: 'https://docs.example.com/plan' };
const writing = workspace('Writing', [word, plan, docs], 1);

/** A PC with one workspace, Word and a window of it, and the commands of the bar over the real service. */
function world(options: { workspaces?: ReturnType<typeof workspace>[]; windows?: boolean } = {}) {
  const held = workspacesWorld({
    workspaces: options.workspaces ?? [writing],
    windows:
      options.windows === false
        ? false
        : [listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 })],
  });
  held.open.install('Word', 'winword');
  const findAppsByProgram = vi.fn((program: string) =>
    held.open.findAppsByProgram(program).then((matches) => [...matches]),
  );
  const system = createFakeSystem({
    findApps: vi.fn((query: string) => held.open.findApps(query).then((matches) => [...matches])),
    findAppsByProgram,
    launchApp: vi.fn((app: InstalledApp, signal?: AbortSignal, lastLook?: LastLook) =>
      held.open.launchApp(app, signal ?? held.signal, lastLook ?? (() => undefined)),
    ),
  });
  const services = createFakeServices(allCommands, {
    system,
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
        open: async (path, signal, beforeHandoff) => {
          const opened = await held.open.openFile(
            path,
            signal,
            beforeHandoff ?? (() => Promise.resolve(true)),
          );
          return opened.ok ? opened : { ok: false, reason: 'off' };
        },
      },
      workspaces: held.service,
    },
  });
  services.ui.openExternal.mockImplementation((url) => held.open.openUrl(url));
  const say = async (words: string, signal: AbortSignal = held.signal) => {
    const intent = engine.parse(words, parseContext());
    if (intent === null) throw new Error(`Nothing understood "${words}".`);
    return intent.command.run(intent.slots, runContext({ services, now: NOW, signal }));
  };
  /** The question that was asked, as the fake confirmation service kept it: the last one, or the one that was asked at `index`. */
  const asked = (index = -1): ConfirmRequest => {
    const calls = (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } })
      .mock.calls;
    const [request] = calls.at(index) ?? [];
    if (request === undefined) throw new Error('nothing was asked');
    return request;
  };
  const questions = (): number =>
    (services.confirm.request as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
  /** What a yes does: what the question runs, and what it says after. */
  const yes = async (
    request = asked(),
    signal: AbortSignal = held.signal,
  ): Promise<Card | undefined> => {
    await request.run(signal);
    return request.outcome?.();
  };
  return { ...held, services, system, findAppsByProgram, say, asked, questions, yes };
}

describe('the words that reach the command', () => {
  it.each([
    'start my writing workspace',
    'open the writing workspace',
    'launch my reading list workspace',
    'switch to my writing workspace',
    'list my workspaces',
    "what's in my writing workspace",
    'show the writing workspace',
    'save my windows as writing',
    'replace my writing workspace with my windows',
    'delete the writing workspace',
  ])('"%s"', (words) => {
    expect(idFor(words)).toBe('workspace');
  });

  it('does not take what other commands are for', () => {
    for (const words of [
      'open chrome',
      'open my downloads folder',
      'close notepad',
      'snap this window left',
      'tile my windows',
      'put my windows back',
      'what is the weather',
      'delete my last note',
    ]) {
      expect(idFor(words)).not.toBe('workspace');
    }
  });

  it('keeps the capitals of a name that is kept, which the words are read without', () => {
    const match = engine.parse('Save my windows as Work & Play', parseContext());
    expect(match?.command.id).toBe('workspace');
    // The words are kept as they were said too: words that are about an app are handed on as they were.
    expect(match?.slots).toEqual({
      action: 'capture',
      name: 'Work & Play',
      replace: false,
      said: 'Save my windows as Work & Play',
    });
    const lower = engine.parse('save my windows as writing desk', parseContext());
    expect(lower?.slots).toMatchObject({ action: 'capture', name: 'writing desk', replace: false });
    // The capitals are those of the place where the name is, and not of an earlier word that is the same word.
    const twice = engine.parse('Save my Open windows as OPEN', parseContext());
    expect(twice?.slots).toMatchObject({ action: 'capture', name: 'OPEN', replace: false });
  });

  it('keeps a name as it was read when the capitals that were cut out of the words are not that name: a capital I with a dot is two characters in lower case', () => {
    const match = engine.parse(
      'Make a workspace called \u0130stanbul from my windows',
      parseContext(),
    );
    expect(match?.command.id).toBe('workspace');
    expect(match?.slots).toMatchObject({
      action: 'capture',
      name: 'i\u0307stanbul',
      replace: false,
    });
  });
});

describe('looking at the workspaces', () => {
  it('lists them, in words of ours first, and says how many there are', async () => {
    const w = world({
      workspaces: [writing, workspace('Play', [{ kind: 'app', app: 'steam' }], 2)],
    });
    const result = await w.say('list my workspaces');
    expect(status(result.cards[0]).title).toBe('Your workspaces');
    expect(text(result.cards[1]).markdown).toBe(
      '1. `Writing` \u00b7 3 things\n2. `Play` \u00b7 1 thing',
    );
    expect(result.speech).toBe('You have 2 workspaces. They are on the screen.');
    expect(w.questions()).toBe(0);
  });

  it('says what a workspace holds, by the name in any case and with "my" or "the" before it', async () => {
    const w = world({
      workspaces: [workspace('My reading list', [{ kind: 'app', app: 'kindle' }], 1)],
    });
    for (const words of [
      "what's in my reading list workspace",
      'show the my reading list workspace',
      'show my reading list workspace',
    ]) {
      const result = await w.say(words);
      expect(status(result.cards[0]).title, words).toBe('The My reading list workspace');
    }
  });

  it('finds a workspace that was kept with "the" in its name by the words that leave "the" out of it', async () => {
    const w = world({
      workspaces: [workspace('The Big Project', [{ kind: 'app', app: 'word' }], 1)],
    });
    const result = await w.say('show the big project workspace');
    expect(status(result.cards[0]).title).toBe('The The Big Project workspace');
  });

  it('names the workspaces that there are when the one that was asked for is not there', async () => {
    const w = world();
    const result = await w.say('what is in my wrting workspace');
    expect(status(result.cards[0]).title).toBe('I do not have a workspace called wrting');
    expect(status(result.cards[0]).detail).toBe('Your workspaces: Writing.');
  });

  it('is refused while the switch is off, and works while read-only mode is on: it is only the list', async () => {
    const w = world();
    w.policy.enabled = false;
    expect(status((await w.say('list my workspaces')).cards[0]).title).toBe('Workspaces are off');
    expect(status((await w.say('show the writing workspace')).cards[0]).title).toBe(
      'Workspaces are off',
    );
    w.policy.enabled = true;
    w.policy.readOnly = true;
    expect(status((await w.say('list my workspaces')).cards[0]).title).toBe('Your workspaces');
  });

  it('says so, and does not say that the list is empty, while the file cannot be read', async () => {
    const w = world();
    w.store.locked = true;
    const result = await w.say('list my workspaces');
    expect(status(result.cards[0]).title).toBe('I cannot use your workspaces right now');
    expect(result.failed).toBe(true);
  });

  it('says that workspaces are off where there is no document to keep them in', async () => {
    const services = createFakeServices(allCommands);
    const intent = engine.parse('list my workspaces', parseContext());
    const result = await intent?.command.run(intent.slots, runContext({ services }));
    expect(status(result?.cards[0]).title).toBe('Workspaces are off');
  });

  it('leaves words that are about an app to opening an app where there is no document to keep workspaces in', async () => {
    const launchApp = vi.fn(() => Promise.resolve());
    const system = createFakeSystem({
      findApps: vi.fn(() => Promise.resolve([found(shortcut('Citrix Workspace', 'wfica32'))])),
      launchApp,
    });
    const services = createFakeServices(allCommands, { system });
    const intent = engine.parse('open citrix workspace', parseContext());
    expect(intent?.command.id).toBe('workspace');
    await intent?.command.run(intent.slots, runContext({ services }));
    expect(launchApp).toHaveBeenCalledTimes(1);
  });
});

describe('starting a workspace', () => {
  it('shows what it opens and asks first, and opens nothing before the yes', async () => {
    const w = world();
    const result = await w.say('start my writing workspace');
    expect(status(result.cards[0]).title).toBe('The Writing workspace opens 3 things');
    expect(text(result.cards[1]).markdown).toBe(
      [
        '1. `word`, on the left half',
        '2. the file `C:\\Users\\me\\Documents\\plan.docx`',
        '3. the page `https://docs.example.com/plan`',
      ].join('\n'),
    );
    expect(confirmation(result.cards[2])).toMatchObject({
      action: 'workspace',
      title: 'Start the Writing workspace?',
      confirmLabel: 'Start it',
      danger: false,
    });
    expect(w.asked().detail).toBe('It opens 3 things, one after the other. Nothing is closed.');
    expect(result.pin).toBe(true);
    expect(result.speech).toBe('Start the Writing workspace? Please confirm on the screen.');
    expect(w.open.launched).toEqual([]);
    expect(w.open.files).toEqual([]);
    expect(w.open.urls).toEqual([]);
    expect(w.windows?.placer.placed).toEqual([]);
  });

  it('opens what it showed after the yes, puts the window in its place and says so', async () => {
    const w = world();
    await w.say('start my writing workspace');
    const outcome = await w.yes();
    expect(status(outcome)).toMatchObject({
      tone: 'success',
      title: 'Opened the Writing workspace',
      detail: '3 things are open.',
    });
    expect(w.open.launched).toEqual(['Word']);
    expect(w.open.files).toEqual(['C:\\Users\\me\\Documents\\plan.docx']);
    expect(w.open.urls).toEqual(['https://docs.example.com/plan']);
    expect(w.windows?.placer.placed.map((move) => move.id)).toEqual(['1']);
  });

  it('is ended by the stop that the question is run with, and says that nothing was opened', async () => {
    const w = world();
    await w.say('start my writing workspace');
    const stop = new AbortController();
    stop.abort();
    const outcome = await w.yes(w.asked(), stop.signal);
    expect(status(outcome).title).toBe('Stopped');
    expect(w.open.launched).toEqual([]);
  });

  it('opens nothing for a workspace that was changed after the question was shown', async () => {
    const w = world();
    await w.say('start my writing workspace');
    w.service.save({
      id: idOf(1),
      name: 'Writing',
      items: [word, plan, { kind: 'app', app: 'cmd' }],
    });
    const outcome = await w.yes();
    expect(status(outcome).title).toBe('That changed after you were asked');
    expect(w.open.launched).toEqual([]);
    expect(w.open.files).toEqual([]);
  });

  it('answers a question that was asked after the switch had gone off and on again, as one that was asked before', async () => {
    const w = world();
    w.policy.enabled = false;
    w.service.refresh();
    w.policy.enabled = true;
    await w.say('start my writing workspace');
    expect(status(await w.yes()).title).toBe('Opened the Writing workspace');
    expect(w.open.launched).toEqual(['Word']);
  });

  it('opens nothing for a yes to a question that the switch has gone off and on since', async () => {
    const w = world();
    await w.say('start my writing workspace');
    w.policy.enabled = false;
    w.service.refresh();
    w.policy.enabled = true;
    expect(status(await w.yes()).title).toBe('That changed after you were asked');
    expect(w.open.launched).toEqual([]);
  });

  it('is refused while the switch is off or read-only mode is on, and asks nothing', async () => {
    const w = world();
    w.policy.enabled = false;
    // What it says is said after what opening an app would say of the same words (nothing is called "writing workspace").
    expect(status((await w.say('start my writing workspace')).cards.at(-1)).title).toBe(
      'Workspaces are off',
    );
    w.policy.enabled = true;
    w.policy.readOnly = true;
    expect(status((await w.say('start my writing workspace')).cards[0]).title).toBe(
      'Read-only mode is on',
    );
    expect(w.questions()).toBe(0);
  });

  it('says that it has none by that name, and asks nothing', async () => {
    const w = world();
    const result = await w.say('start my reading workspace');
    expect(status(result.cards.at(-1)).title).toBe('I do not have a workspace called reading');
    expect(w.questions()).toBe(0);
  });

  it('says what was not opened and why, and opens nothing in its place', async () => {
    const w = world({
      workspaces: [workspace('Mixed', [{ kind: 'app', app: 'excel' }, plan, docs], 1)],
    });
    w.open.fileAnswers.set('C:\\Users\\me\\Documents\\plan.docx', { ok: false, reason: 'off' });
    await w.say('start my mixed workspace');
    const outcome = status(await w.yes());
    expect(outcome.tone).toBe('warning');
    expect(outcome.title).toBe('Opened 1 of 3 things in the Mixed workspace');
    expect(outcome.detail).toBe(
      'excel: no installed app comes to that name. the file plan.docx: looking for files is off (Settings > Tools).',
    );
    expect(w.open.launched).toEqual([]);
    expect(w.open.urls).toEqual(['https://docs.example.com/plan']);
  });
});

describe('words that are about an app and not about a workspace', () => {
  const citrix = (w: ReturnType<typeof world>) =>
    w.open.apps.set('citrix workspace', [found(shortcut('Citrix Workspace', 'wfica32'))]);
  const titles = (cards: readonly Card[]): string[] =>
    cards.map((card) => (card.kind === 'status' ? card.title : card.kind));

  it('"open citrix workspace" opens the app while workspaces are off, as it did before there were workspaces, and says nothing of them', async () => {
    const w = world();
    w.policy.enabled = false;
    citrix(w);
    const result = await w.say('open citrix workspace');
    expect(w.open.launched).toEqual(['Citrix Workspace']);
    expect(titles(result.cards)).not.toContain('Workspaces are off');
    expect(w.questions()).toBe(0);
    expect(w.windows?.placer.placed).toEqual([]);
  });

  it('opens the app when no workspace is called so, and starts the workspace, after the question, when one is', async () => {
    const without = world();
    citrix(without);
    await without.say('open citrix workspace');
    expect(without.open.launched).toEqual(['Citrix Workspace']);
    expect(without.questions()).toBe(0);

    const kept = world({ workspaces: [workspace('Citrix', [word], 1)] });
    citrix(kept);
    const result = await kept.say('open citrix workspace');
    expect(confirmation(result.cards.at(-1)).title).toBe('Start the Citrix workspace?');
    expect(kept.open.launched).toEqual([]);
  });

  it('says first what came of looking for the app, and then what the workspaces have to say, when nothing was opened', async () => {
    const on = world();
    const missing = await on.say('open the citrx workspace');
    expect(missing.failed).toBe(true);
    expect(titles(missing.cards)).toHaveLength(2);
    expect(titles(missing.cards)[0]).not.toBe('I do not have a workspace called citrx');
    expect(titles(missing.cards)[1]).toBe('I do not have a workspace called citrx');
    expect(status(missing.cards[1]).detail).toBe('Your workspaces: Writing.');
    expect(on.open.launched).toEqual([]);

    const off = world();
    off.policy.enabled = false;
    const refused = await off.say('open the citrx workspace');
    expect(titles(refused.cards)).toHaveLength(2);
    expect(titles(refused.cards)[1]).toBe('Workspaces are off');
  });

  it('is left to the workspaces when no other command takes the words', async () => {
    const w = world();
    const result = await w.say('switch to my wrting workspace');
    expect(titles(result.cards)).toEqual(['I do not have a workspace called wrting']);
    w.policy.enabled = false;
    const off = await w.say('switch to my writing workspace');
    expect(titles(off.cards)).toEqual(['Workspaces are off']);
  });

  it('is not passed on to what the command itself would not be: read-only mode still refuses it', async () => {
    const w = world();
    w.policy.readOnly = true;
    citrix(w);
    const result = await w.say('open citrix workspace');
    expect(titles(result.cards)).toEqual(['Read-only mode is on']);
    expect(w.open.launched).toEqual([]);
  });

  it('keeps the question that opening an app asked, when it was the workspaces that handed the words on: a press of one of its buttons is still the answer to it, and the app is not looked for again', async () => {
    const w = world();
    w.open.apps.set('citrix workspace', [
      found(shortcut('Citrix Workspace', 'wfica32'), 0.85),
      found(shortcut('Citrix Workspace Updater', 'wfupd'), 0.85),
    ]);
    const asked = await w.say('open citrix workspace');
    // The question comes first, and what the workspaces have to say of the words follows it (nothing was opened).
    expect(titles(asked.cards)[0]).toBe('Which one did you mean?');
    expect(w.open.queries).toEqual(['citrix workspace']);
    // The turn that the bar writes down is the one of the command that took the words, with what the question left.
    const turn = {
      id: 'asked',
      at: NOW.getTime() - 5_000,
      text: 'open citrix workspace',
      commandId: 'workspace',
      context: asked.context ?? {},
    };
    const pressed = engine.parse('open citrix workspace', parseContext([turn]));
    expect(pressed?.command.id).toBe('workspace');
    const result = await pressed?.command.run(
      pressed.slots,
      runContext({ services: w.services, now: NOW, signal: w.signal, turns: [turn] }),
    );
    expect(titles(result?.cards ?? [])).toEqual(['Opening Citrix Workspace']);
    expect(w.open.launched).toEqual(['Citrix Workspace']);
    expect(w.open.queries).toEqual(['citrix workspace']);
  });
});

describe('making a workspace of the windows on the screen', () => {
  it('keeps it under the name as it was written, and says what it holds', async () => {
    const w = world({ workspaces: [] });
    const result = await w.say('Save my windows as Writing Desk');
    expect(status(result.cards[0])).toMatchObject({
      tone: 'success',
      title: 'Saved the Writing Desk workspace',
    });
    expect(status(result.cards[0]).detail).toContain('Word');
    expect(result.speech).toBe('Saved.');
    expect(result.autoCloseMs).toBe(4000);
    expect(w.service.list().map((one) => one.name)).toEqual(['Writing Desk']);
    expect(w.questions()).toBe(0);
    // The program that the window has is looked for among the apps that start it, as many as a name is looked for among.
    expect(w.findAppsByProgram).toHaveBeenCalledWith('winword', 8);
  });

  it('says in a warning, and leaves the card on the screen, when the file does not have the workspace yet', async () => {
    const w = world({ workspaces: [] });
    w.store.onDisk = false;
    const result = await w.say('save my windows as writing');
    expect(status(result.cards[0])).toMatchObject({
      tone: 'warning',
      title: 'Saved the writing workspace, but only in memory',
    });
    expect(result.speech).toBe('Saved, but only in memory for now.');
    expect(result.autoCloseMs).toBeUndefined();
    expect(result.failed).toBeUndefined();
    // It is kept in memory all the same, and the file was asked for.
    expect(w.service.list().map((one) => one.name)).toEqual(['writing']);
    expect(w.store.flushes).toBe(1);
  });

  it('says the same of a workspace that is replaced while the file does not have it yet', async () => {
    const w = world();
    await w.say('save my windows as writing');
    w.store.onDisk = false;
    expect(status(await w.yes())).toMatchObject({
      tone: 'warning',
      title: 'Replaced the Writing workspace, but only in memory',
    });
  });

  it('asks before it replaces a workspace that is kept, and replaces it only after the yes', async () => {
    const w = world();
    const result = await w.say('save my windows as writing');
    expect(confirmation(result.cards[0])).toMatchObject({
      action: 'workspace',
      title: 'Replace the Writing workspace?',
      confirmLabel: 'Replace it',
    });
    expect(w.service.list()[0]?.items).toHaveLength(3);
    const outcome = status(await w.yes());
    expect(outcome.title).toBe('Replaced the Writing workspace');
    expect(w.service.list()).toHaveLength(1);
    expect(w.service.list()[0]).toMatchObject({ id: idOf(1), name: 'Writing' });
    expect(w.service.list()[0]?.items).toEqual([{ kind: 'app', app: 'Word' }]);
    // The same words by the other way of asking for it.
    const again = await w.say('replace my writing workspace with my windows');
    expect(confirmation(again.cards[0]).title).toBe('Replace the Writing workspace?');
  });

  it('does not replace a workspace on a yes to a question that the switch has gone off and on since', async () => {
    const w = world();
    await w.say('save my windows as writing');
    w.policy.enabled = false;
    w.service.refresh();
    w.policy.enabled = true;
    const outcome = status(await w.yes());
    expect(outcome.title).toBe('That changed after you were asked');
    expect(outcome.detail).toContain('Nothing was replaced');
    expect(w.service.list()[0]?.items).toHaveLength(3);
  });

  it.each([
    [
      'deleted and made again under its name',
      (w: ReturnType<typeof world>) => {
        w.service.remove(idOf(1));
        w.service.save({ name: 'Writing', items: [{ kind: 'app', app: 'excel' }] });
      },
    ],
    [
      'changed',
      (w: ReturnType<typeof world>) => {
        w.service.save({ id: idOf(1), name: 'Writing', items: [{ kind: 'app', app: 'excel' }] });
      },
    ],
    ['deleted', (w: ReturnType<typeof world>) => w.service.remove(idOf(1))],
  ])(
    'replaces nothing on a yes to a question about a workspace that was %s since it was asked',
    async (_how, change) => {
      const w = world();
      await w.say('save my windows as writing');
      change(w);
      const held = w.service.list();
      const outcome = status(await w.yes());
      expect(outcome.title).toBe('That changed after you were asked');
      expect(outcome.detail).toBe(
        'The Writing workspace was changed or deleted, so nothing was replaced. Ask again to keep the windows that are open then.',
      );
      expect(w.service.list()).toEqual(held);
    },
  );

  it.each([
    ['off', 'Workspaces are off', false],
    ['read-only', 'Read-only mode is on', false],
    ['windows-off', 'Arranging windows is off', false],
    ['private', 'A private session is on', false],
    ['no-windows', 'There is no window to keep', true],
  ] as const)('says why it cannot when the reason is %s', async (reason, title, failed) => {
    const w = world({ workspaces: [] });
    if (reason === 'off') w.policy.enabled = false;
    if (reason === 'read-only') w.policy.readOnly = true;
    if (reason === 'windows-off' && w.windows !== undefined) w.windows.policy.enabled = false;
    if (reason === 'private') w.privateSession.on = true;
    if (reason === 'no-windows' && w.windows !== undefined) w.windows.screen.windows = [];
    const result = await w.say('save my windows as writing');
    expect(status(result.cards[0]).title).toBe(title);
    expect(result.failed ?? false).toBe(failed);
    expect(w.service.list()).toEqual([]);
  });
});

describe('the names that a workspace is kept under', () => {
  it('are the names that the words of the bar start it by: every workspace that is kept can be started by its name, and none is kept that cannot', async () => {
    const w = world({ workspaces: [] });
    for (const name of ['Work client', 'My Writing', 'c++', 'Café', "Bob's notes", 'Plan B.']) {
      expect(w.service.save({ name, items: [word] }), name).toMatchObject({ ok: true });
      const asked = await w.say(`start my ${name} workspace`);
      expect(confirmation(asked.cards.at(-1)), name).toMatchObject({
        action: 'workspace',
        title: `Start the ${name} workspace?`,
      });
    }
    for (const name of ['Work (client)', 'Work: Acme', 'Work/Study', 'New']) {
      expect(w.service.save({ name, items: [word] }), name).toMatchObject({
        ok: false,
        reason: 'invalid',
      });
    }
    expect(w.service.list()).toHaveLength(6);
  });
});

describe('deleting a workspace', () => {
  it('asks first, says that what it opened is not touched, and deletes it only after the yes', async () => {
    const w = world();
    const result = await w.say('delete the writing workspace');
    expect(confirmation(result.cards[0])).toMatchObject({
      action: 'workspace-delete',
      title: 'Delete the Writing workspace?',
      confirmLabel: 'Delete it',
    });
    expect(w.asked().detail).toContain('cannot be brought back');
    expect(w.service.list()).toHaveLength(1);
    const outcome = status(await w.yes());
    expect(outcome.title).toBe('Deleted the Writing workspace');
    expect(outcome.tone).toBe('success');
    expect(w.service.list()).toEqual([]);
    expect(w.store.flushes).toBe(1);
  });

  it('works while the switch is off: what the person asked to forget can be', async () => {
    const w = world();
    w.policy.enabled = false;
    const result = await w.say('delete the writing workspace');
    expect(confirmation(result.cards[0]).action).toBe('workspace-delete');
    expect(status(await w.yes()).title).toBe('Deleted the Writing workspace');
    expect(w.service.list()).toEqual([]);
  });

  it('tells the truth when the file does not have the deletion yet', async () => {
    const w = world();
    await w.say('delete the writing workspace');
    w.store.onDisk = false;
    const outcome = status(await w.yes());
    expect(outcome.tone).toBe('warning');
    expect(outcome.detail).toContain('could not be written yet');
  });

  it('says that it has none by that name, and asks nothing', async () => {
    const w = world();
    const result = await w.say('delete the reading workspace');
    expect(status(result.cards[0]).title).toBe('I do not have a workspace called reading');
    expect(w.questions()).toBe(0);
    expect(w.service.list()).toHaveLength(1);
  });

  it('says that the list cannot be used when the file could not be read between the question and the yes', async () => {
    const w = world();
    await w.say('delete the writing workspace');
    w.store.locked = true;
    expect(status(await w.yes()).title).toBe('I cannot use your workspaces right now');
    w.store.locked = false;
    expect(w.service.list()).toHaveLength(1);
  });

  it('says that the workspace is gone when it was deleted between the question and the yes', async () => {
    const w = world();
    await w.say('delete the writing workspace');
    w.service.remove(idOf(1));
    expect(status(await w.yes()).title).toBe('I do not have a workspace called writing');
  });
});
