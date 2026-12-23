import { describe, expect, it } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import { allCommands, createCommandEngine } from '@main/commands';
import { createHiveTools } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import { kindOfCommand } from '@main/hive/tools/effects';
import { createFakeServices, parseContext, runContext } from '../../../commands/helpers';
import { chrome, FakeClipboard, FakeEvery, notepad, SELF_PID } from './support';

const engine = createCommandEngine({ modules: allCommands });

/** The everyday tools as the app composes them, over a clipboard that a test fills, and settings that a test changes. */
function composed() {
  let settings: Settings = SettingsSchema.parse({});
  const clipboard = new FakeClipboard();
  const timer = new FakeEvery();
  const flags = { private: false };
  let serial = 0;
  const tools = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => settings,
    clipboard: {
      probe: clipboard,
      text: clipboard,
      foreground: () => Promise.resolve(notepad),
      selfPid: SELF_PID,
      programsOf: (app) => (app === 'Google Chrome' ? ['chrome'] : []),
      isPrivate: () => flags.private,
      every: timer.every,
      newId: () => {
        serial += 1;
        return `id${String(serial)}`;
      },
    },
  });
  const set = (next: Settings): void => {
    settings = next;
    tools.refresh();
  };
  const turnOn = (change: Partial<Settings['tools']>): void => {
    set({ ...settings, tools: { ...settings.tools, ...change } });
  };
  return { tools, clipboard, timer, flags, set, turnOn, settings: () => settings };
}

/** What the bar does with the words, through the engine and the services that the app hands to the commands. */
async function say(world: ReturnType<typeof composed>, words: string): Promise<string> {
  const services = createFakeServices(allCommands, { tools: world.tools.services });
  const intent = engine.parse(words, parseContext());
  if (intent === null) throw new Error(`Nothing understood "${words}".`);
  const result = await intent.command.run(intent.slots, runContext({ services }));
  const first = result.cards[0];
  return first?.kind === 'status' ? first.title : (first?.kind ?? 'no card');
}

describe('the clipboard history, as the app composes it', () => {
  it('is off in a fresh install: the words are understood, nothing is looked at, and the card says where to turn it on', async () => {
    const world = composed();
    world.tools.refresh();
    expect(world.timer.started).toBe(0);
    expect(world.clipboard.reads).toBe(0);
    expect(await say(world, 'show my clipboard history')).toBe('The clipboard history is off');
  });

  it('is given to the commands as a service, and to nobody when the PC cannot be asked about its clipboard', () => {
    const world = composed();
    expect(world.tools.services.clipboard).toBeDefined();
    const without = createHiveTools({
      files: {} as FileSearchPort,
      settings: () => SettingsSchema.parse({}),
    });
    expect(without.services.clipboard).toBeUndefined();
    expect(() => without.refresh()).not.toThrow();
    expect(() => without.dispose()).not.toThrow();
  });

  it('starts only when the switch of Settings > Tools is turned on, and records what is copied after that', async () => {
    const world = composed();
    world.turnOn({ clipboardHistory: true });
    expect(world.timer.running).toBe(true);
    await world.tools.services.clipboard?.poll();
    world.clipboard.copy('copied after the switch', notepad);
    await world.tools.services.clipboard?.poll();
    expect(await say(world, 'show my clipboard history')).toBe('Your clipboard history');
  });

  it('stops, and forgets what it kept, when the switch is turned off again', async () => {
    const world = composed();
    world.turnOn({ clipboardHistory: true });
    await world.tools.services.clipboard?.poll();
    world.clipboard.copy('kept for a moment', notepad);
    await world.tools.services.clipboard?.poll();
    world.turnOn({ clipboardHistory: false });
    expect(world.timer.running).toBe(false);
    expect(await say(world, 'show my clipboard history')).toBe('The clipboard history is off');
    world.turnOn({ clipboardHistory: true });
    expect(await say(world, 'show my clipboard history')).toBe('Nothing has been copied yet');
  });

  it('is held to the rules for apps of Settings > Guardian: a program that the user said never to touch is not recorded', async () => {
    const world = composed();
    world.set(
      SettingsSchema.parse({
        tools: { clipboardHistory: true },
        guardian: { appRules: [{ app: 'notepad', access: 'never' }] },
      }),
    );
    await world.tools.services.clipboard?.poll();
    world.clipboard.copy('from a program that is never touched', notepad);
    await world.tools.services.clipboard?.poll();
    expect(await say(world, 'show my clipboard history')).toBe('Nothing has been copied yet');
    // The rules are read at every look: taking the rule away lets the next copy be kept.
    world.set(SettingsSchema.parse({ tools: { clipboardHistory: true } }));
    world.clipboard.copy('from the same program, now allowed', notepad);
    await world.tools.services.clipboard?.poll();
    expect(await say(world, 'show my clipboard history')).toBe('Your clipboard history');
  });

  it('holds a rule that names an app as Windows shows it: "Google Chrome" keeps what chrome.exe copied out', async () => {
    const world = composed();
    world.set(
      SettingsSchema.parse({
        tools: { clipboardHistory: true },
        guardian: { appRules: [{ app: 'Google Chrome', access: 'never' }] },
      }),
    );
    await world.tools.services.clipboard?.poll();
    world.clipboard.copy('copied in the browser', chrome);
    await world.tools.services.clipboard?.poll();
    expect(await say(world, 'show my clipboard history')).toBe('Nothing has been copied yet');
  });

  it('is told by Read-only mode: a copy is not put back on the clipboard while it is on', async () => {
    const world = composed();
    world.set(
      SettingsSchema.parse({ tools: { clipboardHistory: true }, guardian: { readOnly: true } }),
    );
    await world.tools.services.clipboard?.poll();
    world.clipboard.copy('something', notepad);
    await world.tools.services.clipboard?.poll();
    await say(world, 'show my clipboard history');
    expect(await say(world, 'copy clipboard item 1')).toBe('Read-only mode is on');
    expect(world.clipboard.writes).toEqual([]);
  });

  it('is paused by a private session, and begins again from where the clipboard stands when it ends', async () => {
    const world = composed();
    world.turnOn({ clipboardHistory: true });
    await world.tools.services.clipboard?.poll();
    world.flags.private = true;
    world.tools.refresh();
    expect(world.timer.running).toBe(false);
    expect(await say(world, 'show my clipboard history')).toBe('The clipboard history is paused');
    world.clipboard.copy('copied in the session', notepad);
    world.flags.private = false;
    world.tools.refresh();
    await world.tools.services.clipboard?.poll();
    await world.tools.services.clipboard?.poll();
    expect(await say(world, 'show my clipboard history')).toBe('Nothing has been copied yet');
  });

  it('stops its timer when the program ends', () => {
    const world = composed();
    world.turnOn({ clipboardHistory: true });
    world.tools.dispose();
    expect(world.timer.running).toBe(false);
  });

  it('has tools for the Queen that are not offered in a fresh install (queenTools.test.ts has what they do)', () => {
    const world = composed();
    const clipboardTools = world.tools.family.tools.filter((tool) => /clip/.test(tool.name));
    expect(clipboardTools.map((tool) => tool.name)).toEqual([
      'list_clipboard_history',
      'copy_clipboard_item',
      'paste_clipboard',
      'rewrite_clipboard',
    ]);
    const scope = { taskId: 'task' };
    expect(clipboardTools.filter((tool) => world.tools.family.visible?.(tool, scope))).toEqual([]);
  });
});

describe('what read-only mode makes of the commands of the history', () => {
  it.each([
    [{ action: 'list', query: '' }, 'clipboard.read'],
    [{ action: 'recopy', number: 1 }, 'clipboard.write'],
    [{ action: 'pin', number: 1 }, 'clipboard.write'],
    [{ action: 'unpin', number: 1 }, 'clipboard.write'],
    [{ action: 'delete', number: 1 }, 'none'],
    [{ action: 'clear' }, 'none'],
    [{ action: 'something new' }, 'clipboard.write'],
    [null, 'clipboard.write'],
  ])('%j is %s', (slots, kind) => {
    expect(kindOfCommand('clipboard-history', slots)).toBe(kind);
  });
});
