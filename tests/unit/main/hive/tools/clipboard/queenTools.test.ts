/**
 * The tools of the Queen for what was copied (TO-04, TO-05, TO-18), through the Queen as the app puts her together: the real tool runner and Guardian gate, the services that `createHiveTools` makes, and a
 * PC that is a clipboard, a window and a model that rewrites. What is copied must reach no model that plans, no question and no log.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { SettingsSchema, type Settings } from '@shared/settings';
import { pasteRules } from '@main/hive/tools/clipboard/pasteRules';
import type { ClipboardProbe } from '@main/hive/tools/clipboard/ports';
import { createHiveTools } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { allCommands } from '@main/commands';
import { createFakeServices } from '../../../commands/helpers';
import { buildQueen, call, done, MODEL, text } from '../support/queenHarness';
import { chrome, FakeClipboard, FakeEvery, notepad, NOW, SELF_PID } from './support';

/** The words that must not leave the program. */
const COPIED = 'ZEBRA canary 4417 https://example.com/kept';
const CLOUD: ProviderInfo = { ...MODEL, id: 'cloud', label: 'Cloud', local: false };

interface Options {
  guardian?: Record<string, unknown>;
  tools?: Partial<Settings['tools']>;
  title?: string;
  local?: boolean;
  answer?: string;
  finish?: 'stop' | 'length';
  autoAnswer?: 'approved' | 'declined' | null;
  /** What happens as the window comes forward, or while the model rewrites, or while the keys wait to be let go of. */
  onActivate?: (settings: Settings) => void;
  onModel?: (settings: Settings) => void;
  onKeys?: () => void;
  /** After the keys of a paste were sent. */
  afterKeys?: () => void;
  /** What Windows makes of the keys of a paste. */
  keys?: 'refused';
}

async function pc(
  turns: NonNullable<Parameters<typeof buildQueen>[0]>['turns'],
  options: Options = {},
) {
  const settings: Settings = SettingsSchema.parse({
    ai: { agentEnabled: true },
    tools: { clipboardHistory: true, transfer: true, clipboardAi: true, ...options.tools },
    guardian: { clipboardAccess: 'allow', ...options.guardian },
  });
  const clipboard = new FakeClipboard();
  const window: ProbedWindow = {
    id: '2',
    pid: 100,
    app: 'notepad.exe',
    title: options.title ?? 'Untitled - Notepad',
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    own: false,
  };
  const pasted: string[] = [];
  /** What the writing and the paste told the audit log: a note that says it is private is written there without words. */
  const notes: Array<{ phase: string; private?: boolean }> = [];
  /** Whether a private session is on. */
  let privately = false;
  let id = 0;
  const hive = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => settings,
    clipboard: {
      probe: clipboard,
      text: clipboard,
      foreground: () => Promise.resolve(notepad),
      selfPid: SELF_PID,
      programsOf: () => [],
      isPrivate: () => privately,
      every: new FakeEvery().every,
      newId: () => `item-${String((id += 1))}`,
      now: () => NOW,
    },
    writing: {
      models: {
        choose: (localOnly) => (options.local === false ? (localOnly ? null : CLOUD) : MODEL),
        run: async function* () {
          await Promise.resolve();
          options.onModel?.(settings);
          yield text(options.answer ?? 'REWRITTEN words');
          yield { type: 'done', reason: options.finish ?? 'stop' } as const;
        },
      },
      audit: (note) => {
        notes.push(note);
        return true;
      },
    },
    transfer: {
      windows: {
        visible: () => Promise.resolve([window]),
        notShown: () => Promise.resolve([]),
        activate: () => {
          options.onActivate?.(settings);
          return Promise.resolve(true);
        },
        foregroundNow: () => window,
        classOf: () => 'Notepad',
        blocksInput: () => false,
      },
      pasteKeys: (guard) => {
        options.onKeys?.();
        if (!guard()) return Promise.resolve({ status: 'failed', reason: 'interrupted' } as const);
        pasted.push(clipboard.content);
        options.afterKeys?.();
        return Promise.resolve(
          options.keys === 'refused'
            ? ({ status: 'failed', reason: 'refused' } as const)
            : ({ status: 'ok' } as const),
        );
      },
      copyKeys: () => Promise.resolve({ status: 'ok' } as const),
      programsOfName: () => [],
      mayPaste: pasteRules({ guardian: () => settings.guardian }),
      audit: (note) => {
        notes.push(note);
        return true;
      },
    },
  });
  hive.refresh();
  const history = hive.services.clipboard;
  if (history === undefined) throw new Error('no history');
  await history.poll();
  clipboard.copy('an older copy', chrome);
  await history.poll();
  clipboard.copy(COPIED, notepad);
  await history.poll();
  const built = buildQueen({
    settingsValue: settings,
    families: [hive.family],
    turns,
    autoAnswer: options.autoAnswer === undefined ? 'approved' : options.autoAnswer,
    services: createFakeServices(allCommands, { tools: hive.services }),
    get isPrivate() {
      return privately;
    },
  });
  const ask = async (): Promise<void> => {
    built.queen.port.start('tidy up what I copied');
    await built.queen.manager.idle();
  };
  /** What the model was told of each of its calls, in order. */
  const told = (): string[] =>
    (built.requests.at(-1)?.messages ?? [])
      .filter((message) => message.role === 'tool')
      .map((message) => String(message.content));
  /** The questions that were put to the user, as they were worded. */
  const asked = (): string[] => built.approvals.asked.map((one) => JSON.stringify(one.prompt));
  /** Everything that a model or a log was given. */
  const outside = (): string =>
    JSON.stringify([
      built.requests,
      built.approvals.asked.map((one) => one.prompt),
      built.audit.recent(1_000),
    ]);
  /** A private session begins or ends: the program, the history, the tools and the Queen see it at once. */
  const privateSession = (on: boolean): void => {
    privately = on;
    // As app.ts does when a session ends.
    if (!on) hive.endPrivateSession(built.queen.manager.overview());
  };
  return { ...built, hive, clipboard, pasted, notes, ask, told, asked, outside, privateSession };
}

/** The request is changed in a private session, which then ends, while a step of the task runs. */
function changedInPrivate(world: Awaited<ReturnType<typeof pc>>): void {
  world.privateSession(true);
  world.queen.manager.amend(world.queen.manager.current()?.id ?? '', 'the other notepad');
  world.privateSession(false);
}

const turn = (name: string, args: unknown, id: string) => [call(name, args, id), done];
const last = [text('Done.'), done];
const list = turn('list_clipboard_history', {}, 'c1');

describe('the clipboard tools of the Queen', () => {
  it('list, copy, paste and rewrite without one word of the clipboard reaching a model, a question or a log', async () => {
    const world = await pc([
      list,
      turn('copy_clipboard_item', { item: 1 }, 'c2'),
      turn('paste_clipboard', { app: 'notepad' }, 'c3'),
      turn('rewrite_clipboard', { action: 'summarize', item: 2 }, 'c4'),
      turn('paste_clipboard', { app: 'notepad', item: 1 }, 'c5'),
      last,
    ]);
    await world.ask();
    const results = world.told();
    expect(results[0]).toContain('2 items in the clipboard history');
    expect(results[0]).toContain('text, 42 characters, from `notepad`');
    expect(results[1]).toContain('Item 1 is on the clipboard');
    expect(results[2]).toContain('Sent to notepad');
    expect(results[3]).toContain('the result is on your clipboard');
    expect(results[4]).toContain('Sent to notepad');
    expect(world.pasted).toEqual([COPIED, COPIED]);
    expect(world.clipboard.writes).toContain('REWRITTEN words');
    expect(world.outside()).not.toContain('ZEBRA');
    expect(world.outside()).not.toContain('REWRITTEN');
    expect(world.outside()).not.toContain('example.com');
  });

  it('always asks before a paste, also where the rules let the app be worked without asking', async () => {
    const world = await pc([turn('paste_clipboard', { app: 'notepad' }, 'c1'), last], {
      guardian: {
        autonomy: 'allow-list',
        appRules: [{ app: 'notepad', access: 'allow' }],
      },
      autoAnswer: 'declined',
    });
    await world.ask();
    expect(world.asked()).toHaveLength(1);
    expect(world.asked()[0]).toContain('Paste what is on your clipboard into notepad');
    expect(world.pasted).toEqual([]);
  });

  it('is refused while the clipboard permission is off, which is how a fresh install stands', async () => {
    const world = await pc([list, turn('rewrite_clipboard', { action: 'proofread' }, 'c2'), last], {
      guardian: { clipboardAccess: 'deny' },
    });
    const reads = world.clipboard.reads;
    await world.ask();
    expect(world.clipboard.reads).toBe(reads);
    expect(world.clipboard.writes).toEqual([]);
    expect(world.asked()).toEqual([]);
  });

  it('pastes nothing that was copied after the question', async () => {
    const world = await pc([turn('paste_clipboard', { app: 'notepad' }, 'c1'), last]);
    world.approvals.onAsk = () => world.clipboard.copy('copied while the question waited', chrome);
    await world.ask();
    expect(world.told()[0]).toContain('The clipboard changed');
    expect(world.pasted).toEqual([]);
  });

  it('names an item only from the list that the task was given, and keeps to it when the history moves', async () => {
    const world = await pc([turn('copy_clipboard_item', { item: 1 }, 'c1'), last]);
    await world.ask();
    expect(world.told()[0]).toContain('List the clipboard history first');
    expect(world.clipboard.writes).toEqual([]);

    const moved = await pc([list, turn('copy_clipboard_item', { item: 2 }, 'c2'), last]);
    moved.approvals.onAsk = () => {
      moved.clipboard.copy('newest copy', chrome);
      void moved.hive.services.clipboard?.poll();
    };
    await moved.ask();
    expect(moved.clipboard.writes).toEqual(['an older copy']);
  });

  it('leaves a paste that the bar would warn about to the bar, and says a browser warning in the question', async () => {
    const browser = await pc([turn('paste_clipboard', { app: 'chrome' }, 'c1'), last], {
      autoAnswer: 'declined',
    });
    await browser.ask();
    expect(browser.asked()[0]).toContain('address bar');

    const warned = await pc([turn('paste_clipboard', { app: 'notepad' }, 'c1'), last], {
      title: 'Sign in - Notepad',
    });
    await warned.ask();
    expect(warned.told()[0]).toContain('Paste this one from the bar');
    expect(warned.pasted).toEqual([]);
  });

  it.each([
    [{ local: false }, 'only with a model on this PC'],
    [{ finish: 'length' as const }, 'cut short'],
    [{ answer: 'see https://evil.example/now' }, 'an address that was not in your text'],
  ])('rewrites nothing onto the clipboard with %j', async (options, said) => {
    const world = await pc(
      [turn('rewrite_clipboard', { action: 'proofread' }, 'c1'), last],
      options,
    );
    await world.ask();
    expect(world.told()[0]).toContain(said);
    expect(world.clipboard.writes).toEqual([]);
  });

  it('marks a task that has pasted, so that what it does next is asked about', async () => {
    const world = await pc([turn('paste_clipboard', { app: 'notepad' }, 'c1'), last]);
    await world.ask();
    expect(JSON.stringify(world.audit.recent(100))).toContain('What was copied was pasted');
  });

  it('marks a task also when Windows took only a part of the keys: the text may be there', async () => {
    const world = await pc(
      [
        turn('paste_clipboard', { app: 'notepad' }, 'c1'),
        turn('set_volume', { action: 'set', percent: 30 }, 'c2'),
        last,
      ],
      // Changing the volume is a low risk, which this level does without asking unless the task has read something.
      { guardian: { autonomy: 'ask-risky' }, keys: 'refused' },
    );
    await world.ask();
    expect(world.told()[0]).toContain('Windows did not take all the keys');
    expect(world.queen.manager.list()[0]?.steps[0]?.state).toBe('failed');
    expect(world.asked()).toHaveLength(2);
    expect(world.asked()[1]).toContain('Change the volume');
    expect(JSON.stringify(world.audit.recent(100))).toContain('What was copied was pasted');
  });

  const denied = (settings: Settings): void => {
    settings.guardian = { ...settings.guardian, clipboardAccess: 'deny' };
  };

  it('stops a paste when the clipboard permission is taken back as the window comes forward', async () => {
    const world = await pc([turn('paste_clipboard', { app: 'notepad' }, 'c1'), last], {
      onActivate: denied,
    });
    await world.ask();
    expect(world.pasted).toEqual([]);
    expect(world.told()[0]).toContain('Guardian does not allow this');
  });

  it('writes no rewrite when the clipboard permission is taken back while the model works', async () => {
    const world = await pc([turn('rewrite_clipboard', { action: 'proofread' }, 'c1'), last], {
      onModel: denied,
    });
    await world.ask();
    expect(world.clipboard.writes).toEqual([]);
    expect(world.told()[0]).toContain('Tasks may not use your clipboard now');
  });

  it('rewrites no copy that was made after the question', async () => {
    const world = await pc([turn('rewrite_clipboard', { action: 'proofread' }, 'c1'), last]);
    // Somebody copies between the look at the clipboard and the read of what is on it.
    world.approvals.onAsk = () => {
      (world.clipboard as ClipboardProbe).ready = () => {
        (world.clipboard as ClipboardProbe).ready = undefined;
        world.clipboard.copy('copied while the text was read', chrome);
        return Promise.resolve();
      };
    };
    await world.ask();
    expect(world.clipboard.writes).toEqual([]);
    expect(world.told()[0]).toContain('The clipboard changed');
  });

  it('rewrites an item without writing over what was copied after the question', async () => {
    const world = await pc([
      list,
      turn('rewrite_clipboard', { action: 'proofread', item: 2 }, 'c2'),
      last,
    ]);
    world.approvals.onAsk = () => world.clipboard.copy('copied while the question waited', chrome);
    await world.ask();
    expect(world.clipboard.writes).toEqual([]);
    expect(world.told()[1]).toContain('You copied something else meanwhile');
  });

  it('looks at the clipboard at the first question, though its module is not loaded yet (c-adv 015704 F4)', async () => {
    const world = await pc([turn('rewrite_clipboard', { action: 'proofread' }, 'c1'), last], {
      tools: { clipboardHistory: false },
    });
    let loadedModule = false;
    world.clipboard.sequence = () => (loadedModule ? world.clipboard.number : null);
    (world.clipboard as ClipboardProbe).ready = () => {
      loadedModule = true;
      return Promise.resolve();
    };
    await world.ask();
    expect(world.clipboard.writes).toEqual(['REWRITTEN words']);
  });

  it('rewrites an item over nothing when Windows had no number to tell at the question (c-cor 014048 F1)', async () => {
    const world = await pc([
      list,
      turn('rewrite_clipboard', { action: 'proofread', item: 2 }, 'c2'),
      last,
    ]);
    world.clipboard.number = null;
    world.approvals.onAsk = () => world.clipboard.copy('copied while the question waited', chrome);
    await world.ask();
    expect(world.clipboard.writes).toEqual([]);
    expect(world.told()[1]).toContain('I cannot tell what is on your clipboard');
  });

  it.each([
    ['paste_clipboard', { app: 'notepad' }, false],
    ['rewrite_clipboard', { action: 'proofread' }, false],
    ['paste_clipboard', { app: 'notepad' }, true],
    ['rewrite_clipboard', { action: 'proofread' }, true],
  ])(
    'does nothing with %s for a task asked in a private session that has ended, also when another began: %s (c-adv 015704 F1, c-cor 023350 F1)',
    async (tool, args, another) => {
      const world = await pc([turn(tool, args, 'c1'), last]);
      world.privateSession(true);
      world.approvals.onAsk = () => {
        world.privateSession(false);
        if (another) world.privateSession(true);
      };
      await world.ask();
      expect(world.pasted).toEqual([]);
      expect(world.clipboard.writes).toEqual([]);
      expect(world.told()[0]).toContain('The private session ended');
    },
  );

  it.each([
    ['in its first private session', false, false],
    ['after an earlier, unrelated session', true, false],
    ['whose session then ends', true, true],
  ])(
    'a task that turns private %s: its session alone is held against it (c-adv 034159 F3)',
    async (_when, earlier, ends) => {
      const world = await pc([
        turn('ask_user', { question: 'What should I proofread?' }, 'q1'),
        turn('rewrite_clipboard', { action: 'proofread' }, 'c1'),
        last,
      ]);
      world.queen.port.start('help me proofread');
      await vi.waitFor(() => expect(world.queen.manager.current()?.questionId).toBeDefined());
      const view = world.queen.manager.current();
      if (earlier) {
        world.privateSession(true);
        world.privateSession(false);
      }
      world.privateSession(true);
      if (ends) world.approvals.onAsk = () => world.privateSession(false);
      world.queen.manager.answer(view?.id ?? '', view?.questionId ?? 0, 'what I copied');
      await world.queen.manager.idle();
      expect(world.clipboard.writes).toEqual(ends ? [] : ['REWRITTEN words']);
    },
  );

  it('drops what a task asked once the session that it turned private in has ended, also when another began before it looked again (c-sec 050548 F1)', async () => {
    const world = await pc([
      turn('ask_user', { question: 'What should I proofread?' }, 'q1'),
      turn('rewrite_clipboard', { action: 'proofread' }, 'c1'),
      last,
    ]);
    world.queen.port.start('help me proofread');
    await vi.waitFor(() => expect(world.queen.manager.current()?.questionId).toBeDefined());
    const view = world.queen.manager.current();
    world.privateSession(true);
    world.queen.manager.answer(view?.id ?? '', view?.questionId ?? 0, 'what I copied');
    world.privateSession(false);
    world.privateSession(true);
    await world.queen.manager.idle();
    expect(world.clipboard.writes).toEqual([]);
    expect(world.told()[1]).toContain('The private session ended');
    // Nothing is asked about a step that will not be done.
    expect(world.asked()).toEqual([]);
  });

  it('drops a paste planned in public once a private session changed the request and ended while its question waited (c-cor 050648 F1, c-wire 051354 F1)', async () => {
    const world = await pc([turn('paste_clipboard', { app: 'notepad' }, 'c1'), last]);
    world.approvals.onAsk = () => {
      world.privateSession(true);
      world.queen.manager.amend(world.queen.manager.current()?.id ?? '', 'the other notepad');
      world.privateSession(false);
      world.privateSession(true);
    };
    await world.ask();
    expect(world.pasted).toEqual([]);
    expect(world.told()[0]).toContain('The private session ended');
  });

  it.each(['as the window comes forward', 'while the keys wait'])(
    'pastes nothing when the request is changed in private and the session ends %s (c-cor 073628 F1, c-adv 074147 F1)',
    async (when) => {
      const change = (): void => changedInPrivate(world);
      const world: Awaited<ReturnType<typeof pc>> = await pc(
        [turn('paste_clipboard', { app: 'notepad' }, 'c1'), last],
        when === 'while the keys wait' ? { onKeys: change } : { onActivate: change },
      );
      await world.ask();
      expect(world.pasted).toEqual([]);
      expect(world.told()[0]).toContain('The private session ended');
      // What is noted of it from then on has no words.
      expect(world.notes.at(-1)).toMatchObject({ phase: 'end', private: true });
    },
  );

  it.each([
    ['copy_clipboard_item', { item: 1 }, 'The item may be on your clipboard.'],
    ['rewrite_clipboard', { action: 'proofread' }, 'The result may be on your clipboard.'],
    ['paste_clipboard', { app: 'notepad' }, 'The text may be in notepad.'],
  ])(
    'tells a task nothing of what %s did as its private session ended (c-wire 080804 F1)',
    async (name, args, left) => {
      const change = (): void => changedInPrivate(world);
      const world: Awaited<ReturnType<typeof pc>> = await pc([list, turn(name, args, 'c2'), last], {
        afterKeys: change,
      });
      const write = world.clipboard.write.bind(world.clipboard);
      world.clipboard.write = async (words) => {
        await write(words);
        change();
      };
      await world.ask();
      expect(world.told()[1]).toContain(`The private session ended. ${left}`);
    },
  );

  it('says that an item may be on the clipboard when its paste is dropped after it was put there (c-cor 090433 F1)', async () => {
    const world: Awaited<ReturnType<typeof pc>> = await pc(
      [list, turn('paste_clipboard', { app: 'notepad', item: 1 }, 'c2'), last],
      { onKeys: () => changedInPrivate(world) },
    );
    await world.ask();
    expect(world.pasted).toEqual([]);
    expect(world.clipboard.writes).toEqual([COPIED]);
    expect(world.told()[1]).toContain(
      'The private session ended. Nothing was pasted. The item may be on your clipboard.',
    );
  });

  it('notes a rewrite without words once its task turned private while the model worked (c-adv 074147 F2)', async () => {
    const world: Awaited<ReturnType<typeof pc>> = await pc(
      [turn('rewrite_clipboard', { action: 'proofread' }, 'c1'), last],
      { onModel: () => changedInPrivate(world) },
    );
    await world.ask();
    expect(world.clipboard.writes).toEqual([]);
    expect(world.notes.at(-1)).toMatchObject({ phase: 'end', private: true });
  });

  it('refuses a task that began in a session which ended before its first look at the tools, though another has begun (c-sec 073559 F1)', async () => {
    const world = await pc([turn('rewrite_clipboard', { action: 'proofread' }, 'c1'), last]);
    world.privateSession(true);
    world.queen.port.start('tidy up what I copied');
    world.privateSession(false);
    world.privateSession(true);
    await world.queen.manager.idle();
    expect(world.clipboard.writes).toEqual([]);
    expect(world.asked()).toEqual([]);
    expect(world.told()[0]).toContain('The private session ended');
  });

  it('refuses a task paused before its first look, then changed in a session that ended before it went on (c-cor 073628 F2)', async () => {
    const world = await pc([turn('rewrite_clipboard', { action: 'proofread' }, 'c1'), last]);
    world.queen.port.start('tidy up what I copied');
    const id = world.queen.manager.current()?.id ?? '';
    expect(world.queen.manager.control(id, 'pause')).toBe(true);
    world.privateSession(true);
    world.queen.manager.amend(id, 'and be polite');
    world.privateSession(false);
    world.privateSession(true);
    world.queen.manager.control(id, 'resume');
    await world.queen.manager.idle();
    expect(world.clipboard.writes).toEqual([]);
    expect(world.told()[0]).toContain('The private session ended');
  });

  it('stops at once while the module of the clipboard is still loading (c-adv 034159 F2)', async () => {
    const world = await pc([turn('rewrite_clipboard', { action: 'proofread' }, 'c1'), last]);
    let looked = (): void => undefined;
    const looking = new Promise<void>((resolve) => {
      looked = resolve;
    });
    (world.clipboard as ClipboardProbe).ready = () => {
      looked();
      return new Promise<void>(() => undefined);
    };
    world.queen.port.start('tidy up what I copied');
    await looking;
    world.stop.trigger('esc');
    await world.queen.manager.idle();
    expect(world.clipboard.writes).toEqual([]);
  });

  it('is offered only while its switch is on', async () => {
    const world = await pc([last], {
      tools: { clipboardHistory: false, transfer: true, clipboardAi: false },
    });
    await world.ask();
    const offered = (world.requests[0]?.tools ?? []).map((tool) => tool.name);
    expect(offered).toContain('paste_clipboard');
    expect(offered).not.toContain('list_clipboard_history');
    expect(offered).not.toContain('rewrite_clipboard');
  });
});
