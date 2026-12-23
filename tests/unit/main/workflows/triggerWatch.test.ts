import { describe, expect, it, vi } from 'vitest';
import type { Trigger } from '@shared/hive/workflowTrigger';
import {
  FOLDER_CHECK_MS,
  FOLDER_RETRY_MS,
  FOLDER_SETTLE_MOST_MS,
  FOLDER_SETTLE_MS,
  TRIGGER_QUIET_MS,
  TriggerWatch,
  WINDOW_LOOK_MS,
  type SeenWindow,
} from '@main/workflows/triggerWatch';
import { createFakeLogger, loggedText } from '../commands/helpers';

// LE-08: what is watched for the triggers, on fake folders, windows and a clock of the test.

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const folder = (path: string): Trigger => ({ kind: 'folder', folder: path });
const program = (name: string): Trigger => ({ kind: 'program', program: name });

function world(options: { identities?: boolean } = {}) {
  let now = 1_000_000;
  const timers = new Map<number, { at: number; run: () => void }>();
  let ids = 0;
  /** The folders that are watched, with what tells the watch of a change and of its failure, and the folder that the watch was opened on. */
  const watched = new Map<
    string,
    { happened: () => void; failed: () => void; of: string | undefined }
  >();
  const files = new Map<string, string[]>();
  /** What the listing of each folder cannot ask about. */
  const unsure = new Map<string, string[]>();
  const broken = { watch: new Set<string>(), list: new Set<string>(), identity: new Set<string>() };
  /** What tells the folder at each path from another one, and what the answer of it waits for. */
  const identities = new Map<string, string>();
  const asking = { wait: null as Promise<void> | null };
  /** What a listing waits for before it answers, with what the folder held when it was asked. */
  const listing = { wait: null as Promise<void> | null };
  const screen = {
    windows: [] as SeenWindow[] | null,
    looks: [] as string[][],
    fails: false,
    wait: null as Promise<void> | null,
  };
  const told: string[] = [];
  const changes = vi.fn();
  const logger = createFakeLogger();
  const watch = new TriggerWatch({
    monotonic: () => now,
    setTimer: (run, ms) => {
      ids += 1;
      timers.set(ids, { at: now + ms, run });
      return ids;
    },
    clearTimer: (handle) => void timers.delete(handle as number),
    watchFolder: (path, happened, failed) => {
      if (broken.watch.has(path)) throw new Error('ENOENT: C:\\secret');
      const entry = { happened, failed, of: identities.get(path) };
      watched.set(path, entry);
      return () => {
        if (watched.get(path) === entry) watched.delete(path);
      };
    },
    filesIn: async (path, cannotTell) => {
      if (broken.list.has(path)) throw new Error('EPERM');
      const notTold = [...(unsure.get(path) ?? [])];
      const there = [...(files.get(path) ?? [])];
      if (listing.wait !== null) await listing.wait;
      for (const name of notTold) cannotTell?.(name);
      return there;
    },
    windows: async (programs) => {
      screen.looks.push([...programs].sort());
      if (screen.wait !== null) await screen.wait;
      if (screen.fails) throw new Error('no windows');
      return screen.windows === null ? null : [...screen.windows];
    },
    happened: (id) => told.push(id),
    changed: changes,
    logger,
    ...(options.identities === true
      ? {
          folderAt: (path: string) =>
            (asking.wait ?? Promise.resolve()).then(() => {
              if (broken.identity.has(path)) throw new Error('EBUSY');
              return identities.get(path) ?? null;
            }),
        }
      : {}),
  });
  /** Moves the clock on, running each timer that is due on the way, and what it starts. */
  const pass = async (ms: number): Promise<void> => {
    const to = now + ms;
    await flush();
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined || next[1].at > to) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].run();
      await flush();
    }
    now = to;
  };
  /** A file appears in a folder, and a watch that is on that folder says so. */
  const put = async (path: string, name: string): Promise<void> => {
    files.set(path, [...(files.get(path) ?? []), name]);
    const entry = watched.get(path);
    if (entry !== undefined && entry.of === identities.get(path)) entry.happened();
    await pass(FOLDER_SETTLE_MS);
  };
  return {
    watch,
    pass,
    put,
    watched,
    files,
    unsure,
    broken,
    identities,
    asking,
    listing,
    screen,
    told,
    changes,
    logger,
    timers,
  };
}

describe('a folder of a trigger', () => {
  it('brings the workflow of its trigger when a new file is in it, once the folder has been quiet for a moment, and not for what was there', async () => {
    const w = world();
    w.files.set('D:\\in', ['old.txt']);
    w.watch.set([['wf-1', folder('D:\\in')]], true);
    await flush();
    expect([...w.watched.keys()]).toEqual(['D:\\in']);
    w.files.set('D:\\in', ['old.txt', 'new.pdf']);
    w.watched.get('D:\\in')?.happened();
    await w.pass(FOLDER_SETTLE_MS - 1);
    w.watched.get('D:\\in')?.happened();
    await w.pass(FOLDER_SETTLE_MS - 1);
    expect(w.told).toEqual([]);
    await w.pass(1);
    expect(w.told).toEqual(['wf-1']);
  });

  it.each([
    'part.crdownload',
    'x.part',
    'x.partial',
    'x.download',
    'x.TMP',
    'x.temp',
    '~$report.docx',
    '.hidden',
  ])(
    'does not count %s, which is not a file of the user that is done, and counts it once it has its name',
    async (unfinished) => {
      const w = world();
      w.watch.set([['wf-1', folder('/in')]], true);
      await flush();
      await w.put('/in', unfinished);
      expect(w.told).toEqual([]);
      w.files.set('/in', ['report.pdf']);
      w.watched.get('/in')?.happened();
      await w.pass(FOLDER_SETTLE_MS);
      expect(w.told).toEqual(['wf-1']);
    },
  );

  it('looks at a folder that does not stay quiet all the same, so that the offer comes', async () => {
    const w = world();
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.files.set('/in', ['new.pdf']);
    for (let at = 0; at <= FOLDER_SETTLE_MOST_MS; at += FOLDER_SETTLE_MS / 2) {
      w.watched.get('/in')?.happened();
      await w.pass(FOLDER_SETTLE_MS / 2);
    }
    expect(w.told).toEqual(['wf-1']);
    await w.pass(FOLDER_SETTLE_MS);
    expect(w.timers.size).toBe(0);
  });

  it('watches the folder at the path once the watched one was renamed and another made, and offers what is new in it', async () => {
    const w = world({ identities: true });
    w.identities.set('/in', 'one');
    w.files.set('/in', ['old.txt']);
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    const first = w.watched.get('/in');
    w.identities.set('/in', 'two');
    w.files.set('/in', ['old.txt', 'new.pdf']);
    await w.pass(FOLDER_CHECK_MS);
    expect(w.watched.get('/in')).not.toBe(first);
    expect(w.told).toEqual(['wf-1']);
    w.watch.set([], true);
    expect(w.timers.size).toBe(0);
  });

  it('says that a folder that was moved away cannot be watched, until one is at the path again', async () => {
    const w = world({ identities: true });
    w.identities.set('/in', 'one');
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.identities.delete('/in');
    w.broken.watch.add('/in');
    await w.pass(FOLDER_CHECK_MS);
    expect([...w.watch.unwatched()]).toEqual(['/in']);
    w.identities.set('/in', 'two');
    w.broken.watch.clear();
    await w.pass(FOLDER_RETRY_MS);
    expect(w.watch.unwatched().size).toBe(0);
    expect(w.watched.has('/in')).toBe(true);
  });

  it('watches the folder at the path once it can be asked about, when it could not be at first (c-cor 062114 F1)', async () => {
    const w = world({ identities: true });
    w.identities.set('/in', 'one');
    w.broken.identity.add('/in');
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    const first = w.watched.get('/in');
    // Renamed and made again before it could be asked about.
    w.identities.set('/in', 'two');
    w.broken.identity.clear();
    await w.pass(FOLDER_CHECK_MS);
    expect(w.watched.get('/in')).not.toBe(first);
    await w.put('/in', 'new.pdf');
    expect(w.told).toEqual(['wf-1']);
  });

  it('watches the folder that is there when it was replaced before it could first be told (c-adv 081419 F1)', async () => {
    const w = world({ identities: true });
    w.identities.set('/in', 'one');
    let release = (): void => undefined;
    w.asking.wait = new Promise<void>((resolve) => (release = resolve));
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.identities.set('/in', 'two');
    w.asking.wait = null;
    release();
    await w.pass(FOLDER_CHECK_MS);
    await w.put('/in', 'new.txt');
    expect(w.told).toEqual(['wf-1']);
  });

  it('keeps what it knew when the watch that took a folder over fails before it listed it (c-adv 081419 F2)', async () => {
    const w = world({ identities: true });
    w.identities.set('/in', 'one');
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.identities.set('/in', 'two');
    w.files.set('/in', ['new.txt']);
    let release = (): void => undefined;
    w.listing.wait = new Promise<void>((resolve) => (release = resolve));
    await w.pass(FOLDER_CHECK_MS);
    w.watched.get('/in')?.failed();
    w.listing.wait = null;
    release();
    await w.pass(FOLDER_RETRY_MS);
    expect(w.told).toEqual(['wf-1']);
  });

  it('goes on watching as it is while the folder cannot be asked about', async () => {
    const w = world({ identities: true });
    w.identities.set('/in', 'one');
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    const first = w.watched.get('/in');
    w.broken.identity.add('/in');
    await w.pass(FOLDER_CHECK_MS * 3);
    w.broken.identity.clear();
    await w.pass(FOLDER_CHECK_MS);
    expect(w.watched.get('/in')).toBe(first);
  });

  it('watches nothing once it was disposed of, though it is set again', async () => {
    const w = world();
    const both = [
      ['wf-1', folder('/in')],
      ['wf-2', program('winword.exe')],
    ] as const;
    w.watch.set(both, true);
    await flush();
    w.watch.dispose();
    w.watch.set(both, true);
    await flush();
    expect(w.watched.size).toBe(0);
    expect(w.timers.size).toBe(0);
    expect(w.screen.looks).toHaveLength(1);
  });

  it('brings nothing for a file that is changed or removed', async () => {
    const w = world();
    w.files.set('/in', ['a.txt', 'b.txt']);
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.files.set('/in', ['a.txt']);
    w.watched.get('/in')?.happened();
    await w.pass(FOLDER_SETTLE_MS);
    expect(w.told).toEqual([]);
  });

  it('brings a workflow at most once in ten minutes, and each of the workflows that watch the same folder, which is watched once', async () => {
    const w = world();
    w.watch.set(
      [
        ['wf-1', folder('/in')],
        ['wf-2', folder('/in')],
      ],
      true,
    );
    await flush();
    expect(w.watched.size).toBe(1);
    await w.put('/in', 'a.txt');
    await w.put('/in', 'b.txt');
    expect(w.told).toEqual(['wf-1', 'wf-2']);
    await w.pass(TRIGGER_QUIET_MS);
    await w.put('/in', 'c.txt');
    expect(w.told).toEqual(['wf-1', 'wf-2', 'wf-1', 'wf-2']);
  });

  it('is watched no more once its trigger is gone or offers may not be made, and what was pending is dropped', async () => {
    const w = world();
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.files.set('/in', ['a.txt']);
    w.watched.get('/in')?.happened();
    w.watch.set([['wf-1', folder('/in')]], false);
    expect(w.watched.size).toBe(0);
    expect(w.timers.size).toBe(0);
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.watch.set([], true);
    expect(w.watched.size).toBe(0);
    await w.pass(FOLDER_SETTLE_MS);
    expect(w.told).toEqual([]);
  });

  it('keeps the other folders watched when one cannot be watched or a watch fails, says so without the path, and watches it again when it is set again', async () => {
    const w = world();
    w.broken.watch.add('/gone');
    const both = [
      ['wf-1', folder('/gone')],
      ['wf-2', folder('/in')],
    ] as const;
    w.watch.set(both, true);
    await flush();
    expect([...w.watched.keys()]).toEqual(['/in']);
    expect(w.logger.warn).toHaveBeenCalledTimes(1);
    expect(loggedText(w.logger)).not.toContain('secret');
    w.watched.get('/in')?.failed();
    expect(w.watched.size).toBe(0);
    w.broken.watch.clear();
    w.watch.set(both, true);
    await flush();
    expect([...w.watched.keys()].sort()).toEqual(['/gone', '/in']);
  });

  it('tries again by itself a folder that could not be watched, or whose watch failed, less and less often, until it is not wanted (c-cor 175930 F9)', async () => {
    const w = world();
    w.broken.watch.add('/in');
    w.watch.set([['wf-1', folder('/in')]], true);
    await w.pass(FOLDER_RETRY_MS);
    w.broken.watch.clear();
    await w.pass(FOLDER_RETRY_MS * 2 - 1);
    expect(w.watched.size).toBe(0);
    await w.pass(1);
    expect([...w.watched.keys()]).toEqual(['/in']);
    expect(w.timers.size).toBe(0);
    await w.put('/in', 'a.txt');
    expect(w.told).toEqual(['wf-1']);
    // A watch that failed is tried again after the first wait once more.
    w.watched.get('/in')?.failed();
    expect(w.watched.size).toBe(0);
    await w.pass(FOLDER_RETRY_MS);
    expect(w.watched.size).toBe(1);
    w.broken.watch.add('/in');
    w.watched.get('/in')?.failed();
    w.watch.set([], true);
    expect(w.timers.size).toBe(0);
  });

  it('says which folders cannot be watched, and tells when that changes (c-wire 183321 F4)', async () => {
    const w = world();
    w.broken.watch.add('/gone');
    w.watch.set(
      [
        ['wf-1', folder('/gone')],
        ['wf-2', folder('/in')],
      ],
      true,
    );
    expect([...w.watch.unwatched()]).toEqual(['/gone']);
    expect(w.changes).toHaveBeenCalledTimes(1);
    // A try that fails again tells nothing new.
    await w.pass(FOLDER_RETRY_MS);
    expect(w.changes).toHaveBeenCalledTimes(1);
    w.broken.watch.clear();
    await w.pass(FOLDER_RETRY_MS * 2);
    expect(w.watch.unwatched().size).toBe(0);
    expect(w.changes).toHaveBeenCalledTimes(2);
    w.watched.get('/in')?.failed();
    expect([...w.watch.unwatched()]).toEqual(['/in']);
    expect(w.changes).toHaveBeenCalledTimes(3);
    w.watch.set([], true);
    expect(w.watch.unwatched().size).toBe(0);
    expect(w.changes).toHaveBeenCalledTimes(4);
  });

  it('keeps what it cannot ask about as it was: there if it was there, and not a new file if it was not (c-cor 211131 F1)', async () => {
    const w = world();
    w.files.set('/in', ['old.docx']);
    w.unsure.set('/in', ['busy.docx']);
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    const look = async (files: string[], cannotTell: string[]): Promise<void> => {
      w.files.set('/in', files);
      w.unsure.set('/in', cannotTell);
      w.watched.get('/in')?.happened();
      await w.pass(FOLDER_SETTLE_MS);
    };
    // A junction, which was left out, cannot be asked about now any more than the files.
    await look([], ['old.docx', 'busy.docx', 'junction']);
    await look(['old.docx', 'busy.docx'], []);
    await look(['old.docx', 'busy.docx'], ['late.pdf']);
    expect(w.told).toEqual([]);
    await look(['old.docx', 'busy.docx', 'late.pdf'], []);
    expect(w.told).toEqual(['wf-1']);
  });

  it('looks again, less and less often, at a new name that it cannot ask about yet, though nothing else changes (c-adv 230954 F1)', async () => {
    const w = world();
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.unsure.set('/in', ['new.docx']);
    w.watched.get('/in')?.happened();
    await w.pass(FOLDER_SETTLE_MS);
    // A look again that cannot list the folder is made again as well.
    w.broken.list.add('/in');
    await w.pass(FOLDER_RETRY_MS);
    w.broken.list.clear();
    expect(w.told).toEqual([]);
    // It is let go, which is no change of the folder.
    w.unsure.set('/in', []);
    w.files.set('/in', ['new.docx']);
    await w.pass(FOLDER_RETRY_MS * 2 - 1);
    expect(w.told).toEqual([]);
    await w.pass(1);
    expect(w.told).toEqual(['wf-1']);
    expect(w.timers.size).toBe(0);
  });

  it('ends the looks at a name that it cannot ask about with the watch of the folder', async () => {
    const w = world();
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.unsure.set('/in', ['junction']);
    w.watched.get('/in')?.happened();
    await w.pass(FOLDER_SETTLE_MS);
    expect(w.timers.size).toBe(1);
    w.watch.set([], true);
    expect(w.timers.size).toBe(0);
  });

  it('does not let a slow older listing end the looks that a newer change asked for (c-adv 011118 F1)', async () => {
    const w = world();
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.unsure.set('/in', ['junction']);
    w.watched.get('/in')?.happened();
    await w.pass(FOLDER_SETTLE_MS);
    // The look again is slow: it read the folder before the new file came.
    let release = (): void => undefined;
    w.unsure.set('/in', []);
    w.listing.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await w.pass(FOLDER_RETRY_MS);
    w.listing.wait = null;
    w.unsure.set('/in', ['new.docx']);
    w.watched.get('/in')?.happened();
    await w.pass(FOLDER_SETTLE_MS);
    release();
    await w.pass(0);
    // It can be asked about now, and the folder need not change for that.
    w.unsure.set('/in', []);
    w.files.set('/in', ['new.docx']);
    await w.pass(FOLDER_RETRY_MS * 10);
    expect(w.told).toEqual(['wf-1']);
  });

  it('offers a file that arrives while the first look is still under way (c-adv 032255 F1)', async () => {
    const w = world();
    w.files.set('/in', ['old.txt']);
    let release = (): void => undefined;
    w.listing.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.listing.wait = null;
    await w.put('/in', 'new.txt');
    release();
    await w.pass(0);
    expect(w.told).toEqual(['wf-1']);
  });

  it('takes a folder that could not be listed at first as it is when it can be: no file that was there is new', async () => {
    const w = world();
    w.files.set('/in', ['old.txt']);
    w.broken.list.add('/in');
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.broken.list.clear();
    w.watched.get('/in')?.happened();
    await w.pass(FOLDER_SETTLE_MS);
    expect(w.told).toEqual([]);
    await w.put('/in', 'new.txt');
    expect(w.told).toEqual(['wf-1']);
  });

  it('lists a folder again, less and less often, when a listing of it fails, so that the file that came then is offered', async () => {
    const w = world();
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.broken.list.add('/in');
    await w.put('/in', 'new.txt');
    await w.pass(FOLDER_RETRY_MS);
    w.broken.list.clear();
    await w.pass(FOLDER_RETRY_MS * 2 - 1);
    expect(w.told).toEqual([]);
    await w.pass(1);
    expect(w.told).toEqual(['wf-1']);
    expect(w.timers.size).toBe(0);
  });

  it('takes the folder as it is at its first listing that works, though the folder does not change then', async () => {
    const w = world();
    w.files.set('/in', ['old.txt']);
    w.broken.list.add('/in');
    w.watch.set([['wf-1', folder('/in')]], true);
    await flush();
    w.broken.list.clear();
    await w.pass(FOLDER_RETRY_MS);
    expect(w.told).toEqual([]);
    await w.put('/in', 'new.txt');
    expect(w.told).toEqual(['wf-1']);
    expect(w.timers.size).toBe(0);
  });
});

describe('a program of a trigger', () => {
  const WORD = [['wf-1', program('winword.exe')]] as const;

  it('brings the workflow when a window of the program opens, not for one that was open, and looks at the windows only while a trigger names a program', async () => {
    const w = world();
    w.screen.windows = [{ id: '1', app: 'winword.exe' }];
    w.watch.set([['wf-2', folder('/in')]], true);
    await w.pass(WINDOW_LOOK_MS * 3);
    expect(w.screen.looks).toEqual([]);
    w.watch.set(WORD, true);
    await w.pass(WINDOW_LOOK_MS * 2);
    expect(w.told).toEqual([]);
    expect(w.screen.looks).toContainEqual(['winword.exe']);
    w.screen.windows = [
      { id: '1', app: 'winword.exe' },
      { id: '2', app: 'notepad.exe' },
      { id: '3', app: null },
    ];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual([]);
    w.screen.windows = [...w.screen.windows, { id: '4', app: 'winword.exe' }];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual(['wf-1']);
    w.watch.set([], true);
    const looks = w.screen.looks.length;
    await w.pass(WINDOW_LOOK_MS * 3);
    expect(w.screen.looks).toHaveLength(looks);
    expect(w.timers.size).toBe(0);
  });

  it('does not take for new the window of a program that is only asked for now, though it was out of sight until then (c-cor 175930 F11)', async () => {
    const w = world();
    let release: () => void = () => undefined;
    w.screen.windows = [{ id: '1', app: 'winword.exe' }];
    w.watch.set(WORD, true);
    await w.pass(0);
    // The trigger is changed while the windows are listed for the old one.
    w.screen.wait = new Promise((resolve) => (release = resolve));
    await w.pass(WINDOW_LOOK_MS);
    w.watch.set([['wf-2', program('excel.exe')]], true);
    w.screen.wait = null;
    release();
    await flush();
    // The list now has the minimised window of the program that is asked for.
    w.screen.windows = [
      { id: '1', app: 'winword.exe' },
      { id: '5', app: 'excel.exe' },
    ];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual([]);
    w.screen.windows = [...w.screen.windows, { id: '6', app: 'excel.exe' }];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual(['wf-2']);
  });

  it('takes File Explorer as opened only for a window that shows a folder, not for one of its desktop or taskbars (c-win 181814 F2)', async () => {
    const w = world();
    w.screen.windows = [];
    w.watch.set([['wf-3', program('explorer.exe')]], true);
    await w.pass(WINDOW_LOOK_MS);
    w.screen.windows = [{ id: '1', app: 'explorer.exe' }];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual([]);
    w.screen.windows = [...w.screen.windows, { id: '2', app: 'explorer.exe', folder: true }];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual(['wf-3']);
  });

  it('does not take for new a window that was out of sight and came back', async () => {
    const w = world();
    w.screen.windows = [{ id: '1', app: 'winword.exe' }];
    w.watch.set(WORD, true);
    await w.pass(WINDOW_LOOK_MS);
    w.screen.windows = [];
    await w.pass(WINDOW_LOOK_MS);
    w.screen.windows = [{ id: '1', app: 'winword.exe' }];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual([]);
  });

  it('keeps looking when the windows cannot be told or the look fails, and takes the first that can be told as what is there', async () => {
    const w = world();
    w.screen.windows = null;
    w.watch.set(WORD, true);
    await w.pass(WINDOW_LOOK_MS);
    w.screen.fails = true;
    await w.pass(WINDOW_LOOK_MS);
    expect(w.logger.warn).toHaveBeenCalled();
    w.screen.fails = false;
    w.screen.windows = [{ id: '1', app: 'winword.exe' }];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual([]);
    w.screen.windows = [{ id: '2', app: 'winword.exe' }];
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual(['wf-1']);
  });

  it('brings nothing for a look that was under way when the watch ended, and one that begins again starts over', async () => {
    const w = world();
    let release: () => void = () => undefined;
    w.screen.windows = [];
    w.watch.set(WORD, true);
    await w.pass(0);
    w.screen.wait = new Promise((resolve) => (release = resolve));
    await w.pass(WINDOW_LOOK_MS);
    w.watch.set([], false);
    w.screen.windows = [{ id: '9', app: 'winword.exe' }];
    release();
    await flush();
    expect(w.told).toEqual([]);
    w.screen.wait = null;
    w.watch.set(WORD, true);
    await w.pass(WINDOW_LOOK_MS);
    expect(w.told).toEqual([]);
  });
});
