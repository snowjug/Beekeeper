import { describe, expect, it, vi } from 'vitest';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { POLL_MS } from '@main/hive/tools/clipboard/history';
import { createClipboardTransfer } from '@main/hive/tools/clipboard/transfer';
import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import { beekeeper, chrome, historyWorld, HOUR, notepad, NOW, SELF_PID } from './support';

describe('the clipboard history is off until the user turns it on', () => {
  it('starts no timer, records nothing and says that it is off', async () => {
    const world = historyWorld({ policy: { enabled: false } });
    await world.copyAndPoll('something that was copied');
    expect(world.timer.started).toBe(0);
    expect(world.clipboard.reads).toBe(0);
    expect(world.history.unavailable()).toBe('off');
    expect(world.history.list()).toEqual({ ok: false, reason: 'off' });
    expect(world.history.status()).toMatchObject({ enabled: false, recording: false, count: 0 });
  });

  it('is on only while the setting says so: a change is taken at the very next look', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('first copy');
    world.policy.enabled = false;
    await world.copyAndPoll('second copy, after the switch went off');
    expect(world.clipboard.reads).toBe(1);
  });
});

describe('when it is switched on', () => {
  it('looks at the clipboard at the interval of the poll, and starts one timer only', () => {
    const world = historyWorld();
    world.history.refresh();
    world.history.refresh();
    expect(world.timer.started).toBe(1);
    expect(world.timer.interval).toBe(POLL_MS);
    expect(world.timer.running).toBe(true);
  });

  it('does not record what was on the clipboard when it was switched on: only the copies that come after', async () => {
    const world = historyWorld();
    world.clipboard.copy('copied long before the switch');
    await world.baseline();
    expect(world.texts()).toEqual([]);
    expect(world.clipboard.reads).toBe(0);
    await world.copyAndPoll('copied after');
    expect(world.texts()).toEqual(['copied after']);
  });

  it('keeps a copy with the program that it came from and the time, newest first, and not the same text twice', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('one', notepad);
    world.clock.now += 1_000;
    await world.copyAndPoll('two', chrome);
    world.clock.now += 1_000;
    await world.copyAndPoll('one', chrome);
    const listing = world.history.list();
    expect(listing.ok && listing.value.entries.map((entry) => [entry.preview, entry.app])).toEqual([
      ['one', 'chrome'],
      ['two', 'chrome'],
    ]);
  });

  it('does not look at a clipboard that has not changed', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('once');
    await world.history.poll();
    await world.history.poll();
    expect(world.clipboard.reads).toBe(1);
  });

  it('lets one look finish before the next begins', async () => {
    const world = historyWorld();
    await world.baseline();
    let release: () => void = () => undefined;
    world.clipboard.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.clipboard.copy('slow copy');
    const first = world.history.poll();
    const second = world.history.poll();
    release();
    await Promise.all([first, second]);
    expect(world.clipboard.reads).toBe(1);
    expect(world.texts()).toEqual(['slow copy']);
  });
});

describe('what is not kept', () => {
  it.each([
    ['a key that looks like a secret', `sk-${'abcdefgh'.repeat(3)}`],
    ['a password with its name', 'password: hunter2hunter2'],
    ['an empty copy', ''],
    ['a copy of blanks', '  \n\t '],
  ])('does not keep %s', async (_name, text) => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll(text);
    expect(world.texts()).toEqual([]);
  });

  it('does not keep a text that is longer than what is kept, and does not cut it', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('x'.repeat(20_001));
    expect(world.texts()).toEqual([]);
    await world.copyAndPoll('x'.repeat(20_000));
    const listing = world.history.list();
    expect(listing.ok && listing.value.entries[0]?.chars).toBe(20_000);
  });

  it('never reads the text of a copy that a format of the clipboard says is not to be recorded', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('a password that a manager copied', notepad, true);
    expect(world.clipboard.reads).toBe(0);
    expect(world.texts()).toEqual([]);
  });

  it('takes a format that cannot be told for a format that is there', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('maybe a secret', notepad, null);
    expect(world.clipboard.reads).toBe(0);
    expect(world.texts()).toEqual([]);
  });

  it.each([
    ['an owner that cannot be told', null],
    ['a program that cannot be told', { pid: 9, app: null }],
    ['a password manager', { pid: 9, app: 'KeePassXC.exe' }],
    ['a shell', { pid: 9, app: 'powershell.exe' }],
  ])('never reads the text of a copy of %s', async (_name, owner) => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('private text', owner);
    expect(world.clipboard.reads).toBe(0);
    expect(world.texts()).toEqual([]);
  });

  it('does not keep a copy made while a password manager is in front, whoever owns the clipboard', async () => {
    const world = historyWorld();
    await world.baseline();
    world.foreground.current = { pid: 300, app: '1Password.exe' };
    await world.copyAndPoll('from the vault', notepad);
    expect(world.texts()).toEqual([]);
    expect(world.clipboard.reads).toBe(0);
  });

  it('does not keep a copy of a program that the rules of the user keep away', async () => {
    const world = historyWorld({
      policy: { rules: [{ app: 'chrome', access: 'never' }] },
    });
    await world.baseline();
    await world.copyAndPoll('from the browser', chrome);
    expect(world.texts()).toEqual([]);
    await world.copyAndPoll('from the editor', notepad);
    expect(world.texts()).toEqual(['from the editor']);
  });

  it('keeps nothing of a copy when a rule that keeps its program away is made while the text is being read, in memory or on the disk', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    let release: () => void = () => undefined;
    world.clipboard.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.clipboard.copy('editor content', notepad);
    const look = world.history.poll();
    await vi.waitFor(() => expect(world.clipboard.reads).toBe(1));
    // The rule is made while the text is being read: the program was allowed when the copy was looked at, and is not now.
    world.policy.rules = [{ app: 'notepad', access: 'never' }];
    world.history.refresh();
    release();
    await look;
    expect(world.texts()).toEqual([]);
    expect(world.storage?.saved).toEqual([]);
    // It is not looked at again as the same copy: the text that was read is not kept by the next look either.
    world.clipboard.gate = null;
    await world.history.poll();
    expect(world.texts()).toEqual([]);
    expect(world.clipboard.reads).toBe(1);
  });

  it('keeps a copy as ever when the rules did not change while its text was being read', async () => {
    const world = historyWorld({ policy: { rules: [{ app: 'chrome', access: 'never' }] } });
    await world.baseline();
    let release: () => void = () => undefined;
    world.clipboard.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.clipboard.copy('editor content', notepad);
    const look = world.history.poll();
    await vi.waitFor(() => expect(world.clipboard.reads).toBe(1));
    release();
    await look;
    expect(world.texts()).toEqual(['editor content']);
  });

  it('does not keep a copy that Beekeeper made itself', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('what the dictation pasted', beekeeper);
    expect(world.texts()).toEqual([]);
    expect(world.clipboard.reads).toBe(0);
    expect(beekeeper.pid).toBe(SELF_PID);
  });

  it('does not keep a clipboard of which Windows says nothing', async () => {
    const world = historyWorld();
    await world.baseline();
    world.clipboard.content = 'text';
    world.clipboard.number = 0;
    await world.history.poll();
    world.clipboard.number = null;
    await world.history.poll();
    expect(world.clipboard.reads).toBe(0);
    expect(world.texts()).toEqual([]);
  });

  it('keeps nothing of what it did not keep: the next copy is kept as if nothing had happened', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('password: hunter2hunter2');
    await world.copyAndPoll('a plain note');
    expect(world.texts()).toEqual(['a plain note']);
  });
});

describe('a copy that changes while it is read', () => {
  it('is not read at all when the switch goes off while the window in front is being asked about', async () => {
    const world = historyWorld();
    await world.baseline();
    let release: () => void = () => undefined;
    world.foregroundGate.current = new Promise((resolve) => {
      release = resolve;
    });
    world.clipboard.copy('copied just before the switch');
    const look = world.history.poll();
    world.policy.enabled = false;
    world.history.refresh();
    release();
    await look;
    expect(world.clipboard.reads).toBe(0);
  });

  it('does not record what was copied in a private session that began while what was kept on the disk was being read', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true }, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    let release: () => void = () => undefined;
    world.storage.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.history.refresh();
    const look = world.history.poll();
    world.flags.private = true;
    world.history.refresh();
    release();
    await look;
    world.flags.private = false;
    world.history.refresh();
    world.clipboard.copy('copied in the session');
    await world.history.poll();
    expect(world.clipboard.reads).toBe(0);
  });

  it('does not stop the look that follows when something that it asked fails', async () => {
    const world = historyWorld();
    await world.baseline();
    world.clipboard.sequence = () => {
      throw new Error('user32 is not there');
    };
    await expect(world.history.poll()).resolves.toBeUndefined();
    world.clipboard.sequence = (): number | null => world.clipboard.number;
    await world.copyAndPoll('after the failure');
    expect(world.texts()).toEqual(['after the failure']);
  });

  it('is not recorded as the copy that it was a moment ago: the owner and the text may be of two copies', async () => {
    const world = historyWorld();
    await world.baseline();
    world.clipboard.copy('first', notepad);
    world.clipboard.duringRead = () => {
      world.clipboard.duringRead = null;
      world.clipboard.copy('second', chrome);
    };
    await world.history.poll();
    expect(world.texts()).toEqual([]);
    // The look that follows finds the new copy, whole.
    await world.history.poll();
    expect(world.texts()).toEqual(['second']);
  });

  it('is looked at again when the clipboard cannot be read, a few times, and then let go', async () => {
    const world = historyWorld();
    await world.baseline();
    world.clipboard.copy('blocked at first');
    world.clipboard.failures = 2;
    await world.history.poll();
    await world.history.poll();
    expect(world.texts()).toEqual([]);
    await world.history.poll();
    expect(world.texts()).toEqual(['blocked at first']);

    world.clipboard.copy('blocked for good');
    world.clipboard.failures = 10;
    await world.history.poll();
    await world.history.poll();
    await world.history.poll();
    const reads = world.clipboard.reads;
    await world.history.poll();
    expect(world.clipboard.reads).toBe(reads);
    expect(world.texts()).toEqual(['blocked at first']);
  });
});

describe('a private session', () => {
  it('stops the timer and shows nothing, and says so', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('before the session');
    world.flags.private = true;
    world.history.refresh();
    expect(world.timer.running).toBe(false);
    expect(world.history.list()).toEqual({ ok: false, reason: 'private' });
    expect(world.history.unavailable()).toBe('private');
    expect(world.history.status()).toMatchObject({ recording: false, paused: true });
  });

  it('never records what was copied in it, not even by the look that comes after it ends', async () => {
    const world = historyWorld();
    await world.baseline();
    world.flags.private = true;
    world.history.refresh();
    await world.copyAndPoll('copied in private');
    world.flags.private = false;
    world.history.refresh();
    await world.history.poll();
    await world.history.poll();
    expect(world.texts()).toEqual([]);
    expect(world.clipboard.reads).toBe(0);
    expect(world.timer.running).toBe(true);
    await world.copyAndPoll('copied after the session');
    expect(world.texts()).toEqual(['copied after the session']);
  });

  it('records nothing for a while when it is told to hush, as a copy that a private session asked for may land after it (c-cor 200540 F1)', async () => {
    const world = historyWorld();
    await world.baseline();
    world.history.hush(5_000);
    await world.copyAndPoll('asked for in the private session');
    world.clock.now += 5_001;
    await world.history.poll();
    await world.copyAndPoll('copied after');
    expect(world.texts()).toEqual(['copied after']);
  });

  it('takes the first look after the quiet time as a new beginning too (c-cor 210317 F1)', async () => {
    const world = historyWorld();
    await world.baseline();
    world.history.hush(5_000);
    world.clock.now += 4_500;
    await world.history.poll();
    // The copy lands in the quiet time, after its last look, and is seen only once it is over.
    world.clock.now += 400;
    world.clipboard.copy('asked for in the private session');
    world.clock.now += 350;
    await world.history.poll();
    expect(world.texts()).toEqual([]);
    expect(world.clipboard.reads).toBe(0);
    await world.copyAndPoll('copied after');
    expect(world.texts()).toEqual(['copied after']);
  });

  it.each([
    ['gives nothing at first', null, { ok: false, reason: 'nothing-selected' }],
    ['writes something else of its own first', 'something unrelated', { ok: true }],
  ])(
    'records nothing of a copy that a busy program gives late, after the private session that it was asked in, when it %s (c-wire 221541 F1, c-sec 000927 F1)',
    async (_what, unrelated, answer) => {
      const world = historyWorld();
      await world.baseline();
      world.flags.private = true;
      world.history.refresh();
      const window = (id: string, pid: number, app: string): ProbedWindow => ({
        id,
        pid,
        app,
        title: app,
        titleCut: false,
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        own: false,
      });
      const word = window('7', 300, 'winword.exe');
      const transfer = createClipboardTransfer({
        probe: world.clipboard,
        text: world.clipboard,
        history: world.history,
        selfPid: SELF_PID,
        windows: {
          visible: () => Promise.resolve([word, window('2', 100, 'notepad.exe')]),
          activate: () => Promise.resolve(true),
          foregroundNow: () => word,
          classOf: () => 'X',
          blocksInput: () => false,
        },
        pasteKeys: () => Promise.resolve({ status: 'ok' }),
        // The program is busy: it takes the keys now and answers much later.
        copyKeys: (guard) => {
          if (!guard()) return Promise.resolve({ status: 'failed', reason: 'interrupted' });
          if (unrelated !== null) world.clipboard.copy(unrelated, { pid: 300, app: word.app });
          return Promise.resolve({ status: 'ok' });
        },
        sleep: () => Promise.resolve(),
        now: () => world.clock.now,
        programsOfName: () => [],
        mayPaste: () => ({ allowed: true, warnings: [] }),
        enabled: () => true,
        isPrivate: () => world.flags.private,
        audit: () => true,
      });
      const asked = { kind: 'selection', from: 'winword' } as const;
      expect(await transfer.prepare('notepad', asked, new AbortController().signal)).toMatchObject(
        answer,
      );
      world.flags.private = false;
      transfer.endPrivateSession();
      world.history.refresh();
      world.clock.now += 5_250;
      await world.history.poll();
      const reads = world.clipboard.reads;
      // Another program copies: it is kept as always.
      await world.copyAndPoll('from the browser', chrome);
      // A program that cannot be told (one that has closed) is left out too.
      await world.copyAndPoll('from no program that can be told', null);
      world.clock.now += 60_000;
      // Another window of the program, and another copy of the same process, stand for nothing that is owed (c-sec 231540 F1).
      await world.copyAndPoll('from another Word', { pid: 301, app: word.app });
      await world.copyAndPoll('something else by this Word', { pid: word.pid, app: word.app });
      await world.copyAndPoll('selected in private', { pid: word.pid, app: word.app });
      expect(world.texts()).toEqual(['from the browser']);
      expect(world.clipboard.reads - reads).toBe(1);
      // Ten minutes after the keys, what the program copies is kept again.
      world.clock.now += 10 * 60_000;
      await world.copyAndPoll('copied afterwards', { pid: word.pid, app: word.app });
      expect(world.texts()).toEqual(['copied afterwards', 'from the browser']);
    },
  );

  it('weighs a copy that lands while the maker of another is asked at the next look (c-cor 230751 F1)', async () => {
    const world = historyWorld();
    await world.baseline();
    const before = world.clipboard.sequence() ?? 0;
    const word: AppRef = { pid: 300, app: 'winword.exe' };
    world.history.disown({ pid: 300, app: word.app, before, until: NOW + 600_000 });
    world.clipboard.copy('from the browser', chrome);
    // The owed copy lands right as the maker of the browser's copy is asked.
    const owner = world.clipboard.owner;
    world.clipboard.owner = () => {
      world.clipboard.owner = owner;
      world.clipboard.copy('selected in private', word);
      return word;
    };
    await world.history.poll();
    await world.history.poll();
    expect(world.texts()).toEqual([]);
    expect(world.clipboard.reads).toBe(0);
  });

  it('leaves out both copies that two processes of one program owe, however often each is looked at (c-cor 230751 F2)', async () => {
    const world = historyWorld();
    await world.baseline();
    const before = world.clipboard.sequence() ?? 0;
    for (const pid of [300, 301]) {
      world.history.disown({ pid, app: 'winword.exe', before, until: NOW + 600_000 });
    }
    world.history.hush(5_000);
    await world.copyAndPoll('selected in the first Word', { pid: 300, app: 'winword.exe' });
    await world.history.poll();
    world.clock.now += 5_001;
    await world.history.poll();
    await world.copyAndPoll('selected in the second Word', { pid: 301, app: 'winword.exe' });
    expect(world.texts()).toEqual([]);
  });

  it.each([' word.exe', '++.exe'])(
    'leaves out a copy of %j by another of its processes, whatever its name (c-adv 001358 F2)',
    async (app) => {
      const world = historyWorld();
      await world.baseline();
      const before = world.clipboard.sequence() ?? 0;
      world.history.disown({ pid: 300, app, before, until: NOW + 600_000 });
      await world.copyAndPoll('selected in private', { pid: 301, app });
      expect(world.texts()).toEqual([]);
    },
  );

  it('forgets after ten minutes that a program owed a copy', async () => {
    const world = historyWorld();
    await world.baseline();
    const before = world.clipboard.sequence() ?? 0;
    world.history.disown({ pid: 100, app: 'notepad.exe', before, until: NOW + 600_000 });
    world.clock.now += 600_000;
    await world.copyAndPoll('the person copies');
    expect(world.texts()).toEqual(['the person copies']);
  });

  it('drops a read that was begun before it', async () => {
    const world = historyWorld();
    await world.baseline();
    let release: () => void = () => undefined;
    world.clipboard.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.clipboard.copy('being read when the session begins');
    const look = world.history.poll();
    await vi.waitFor(() => expect(world.clipboard.reads).toBe(1));
    world.flags.private = true;
    world.history.refresh();
    release();
    await look;
    world.flags.private = false;
    world.history.refresh();
    expect(world.texts()).toEqual([]);
  });
});

describe('switching it off', () => {
  it('forgets what was kept, stops the timer and begins again from where the clipboard stands', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('kept for now');
    world.policy.enabled = false;
    world.history.refresh();
    expect(world.timer.running).toBe(false);
    expect(world.history.status().count).toBe(0);
    world.policy.enabled = true;
    world.history.refresh();
    expect(world.texts()).toEqual([]);
    await world.baseline();
    expect(world.texts()).toEqual([]);
  });

  it('drops a read that was begun before it', async () => {
    const world = historyWorld();
    await world.baseline();
    let release: () => void = () => undefined;
    world.clipboard.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.clipboard.copy('being read when the switch goes off');
    const look = world.history.poll();
    await vi.waitFor(() => expect(world.clipboard.reads).toBe(1));
    world.policy.enabled = false;
    world.history.refresh();
    release();
    await look;
    world.policy.enabled = true;
    world.history.refresh();
    expect(world.texts()).toEqual([]);
  });
});

describe('clearing it while something is under way', () => {
  /** A copy that is being read: the read waits until the test lets it go. */
  function beingRead(world: ReturnType<typeof historyWorld>, text: string) {
    let release: () => void = () => undefined;
    world.clipboard.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.clipboard.copy(text);
    const look = world.history.poll();
    return {
      look,
      release: () => {
        release();
        world.clipboard.gate = null;
      },
    };
  }

  it('drops a copy that was being read when the history was cleared, and does not record the clipboard that it was read from at the next look either', async () => {
    const world = historyWorld();
    await world.baseline();
    const pending = beingRead(world, 'being read when the history is cleared');
    await vi.waitFor(() => expect(world.clipboard.reads).toBe(1));
    await world.history.clear();
    pending.release();
    await pending.look;
    expect(world.texts()).toEqual([]);
    // Where the clipboard stands is where the history begins again: what is on it is the copy that was cleared.
    await world.history.poll();
    expect(world.texts()).toEqual([]);
    // What is copied after that is kept as ever.
    await world.copyAndPoll('copied after the clear');
    expect(world.texts()).toEqual(['copied after the clear']);
  });

  it('writes nothing to the disk for a copy that was being read when the history was cleared', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    await world.baseline();
    const pending = beingRead(world, 'being read when the history is cleared');
    await vi.waitFor(() => expect(world.clipboard.reads).toBe(1));
    await world.history.clear();
    const written = world.storage.saved.length;
    pending.release();
    await pending.look;
    expect(world.storage.saved).toHaveLength(written);
  });

  it('drops what was being read from the disk when the history was cleared', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true }, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.storage.loadResult = {
      state: 'ready',
      items: [
        {
          id: 'old',
          text: 'kept on the disk',
          at: world.clock.now,
          app: 'notepad.exe',
          pinned: false,
          kind: 'text',
        },
      ],
    };
    let release: () => void = () => undefined;
    world.storage.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.history.refresh();
    await world.history.clear();
    // The history does not wait for what was being read to be done with: what is copied now is kept.
    await world.history.poll();
    await world.copyAndPoll('copied while the file was still being read');
    expect(world.texts()).toEqual(['copied while the file was still being read']);
    release();
    await world.history.poll();
    expect(world.texts()).toEqual(['copied while the file was still being read']);
  });
});

describe('what is kept is kept for a short time', () => {
  it('drops what was copied more than a day ago, at every look, and a pinned item after a week', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll('old copy');
    await world.copyAndPoll('pinned copy');
    const listed = world.history.list();
    expect(listed.ok).toBe(true);
    expect(world.history.pin({ number: 1 }, true).ok).toBe(true);
    world.clock.now += 25 * HOUR;
    expect(world.texts()).toEqual(['pinned copy']);
    world.clock.now += 7 * 24 * HOUR;
    expect(world.texts()).toEqual([]);
    expect(world.history.status().count).toBe(0);
  });
});
