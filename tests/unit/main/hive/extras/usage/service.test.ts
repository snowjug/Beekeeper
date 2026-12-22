import { describe, expect, it, vi } from 'vitest';
import { emptyLearned, type LearnedFile } from '@shared/hive/extras/learned';
import { SealedFile } from '@main/hive/extras/sealed/file';
import { SealedStore } from '@main/hive/extras/sealed/store';
import { learnedCodec } from '@main/hive/extras/learned/codec';
import { placeOf, UsageCounters, type NamedFolder } from '@main/hive/extras/usage/service';
import { AppIndex } from '@main/system/appIndex';
import { rankApps } from '@main/system/appRanking';
import type { AppMatch, InstalledApp } from '@main/system/types';
import { createFakeLogger } from '../../../commands/helpers';
import { createMemoryFs, fakeRunner } from '../../../system/support';
import { Draws, FakeCipher, FakeFiles, flush } from '../support/fakes';

const PLACES: NamedFolder[] = [
  { root: 'documents', path: 'C:\\Users\\Me\\Documents' },
  { root: 'desktop', path: 'C:\\Users\\Me\\Desktop' },
  { root: 'downloads', path: 'D:\\Downloads' },
];

describe('placeOf: where a folder is below the places of the documents', () => {
  it.each([
    ['C:\\Users\\Me\\Documents\\Clients\\Acme', 'documents', ['Clients', 'Acme']],
    ['c:\\users\\me\\documents\\clients\\acme\\', 'documents', ['clients', 'acme']],
    ['C:/Users/Me/Desktop/Plans', 'desktop', ['Plans']],
    ['D:\\Downloads\\2026\\Taxes', 'downloads', ['2026', 'Taxes']],
    ['C:\\Users\\Me\\Documents\\a\\..\\b', 'documents', ['b']],
  ])('puts %s below %s', (folder, root, parts) => {
    expect(placeOf(folder, PLACES)).toEqual({ root, parts });
  });

  it.each([
    ['the place itself', 'C:\\Users\\Me\\Documents'],
    ['the place itself with a slash', 'C:\\Users\\Me\\Documents\\'],
    ['a folder beside the place', 'C:\\Users\\Me\\Documents2\\x'],
    ['a folder above it', 'C:\\Users\\Me'],
    ['another drive', 'E:\\Users\\Me\\Documents\\x'],
    ['a way out by dots', 'C:\\Users\\Me\\Documents\\..\\Secrets'],
    ['a relative path', 'Documents\\x'],
    ['nothing', ''],
    ['a share', '\\\\server\\share\\Documents\\x'],
  ])('puts no folder below a place for %s', (_why, folder) => {
    expect(placeOf(folder, PLACES)).toBeNull();
  });

  it('puts no folder below a place for a relative path, also when the program was started in a folder of the documents', () => {
    const started = vi.spyOn(process, 'cwd').mockReturnValue('C:\\Users\\Me\\Documents');
    try {
      expect(placeOf('Clients\\Acme', PLACES)).toBeNull();
      // The same folder, said in full, is counted: it is the guard, and not the folder, that says no.
      expect(placeOf('C:\\Users\\Me\\Documents\\Clients\\Acme', PLACES)).toEqual({
        root: 'documents',
        parts: ['Clients', 'Acme'],
      });
    } finally {
      started.mockRestore();
    }
  });

  it('gives the closest place where one place is inside another, and ignores a place that is none or is not an absolute path', () => {
    const nested: NamedFolder[] = [
      { root: 'documents', path: 'C:\\Users\\Me' },
      { root: 'pictures', path: 'C:\\Users\\Me\\Pictures' },
      { root: 'desktop', path: 'Desktop' },
      { root: 'system' as never, path: 'C:\\Windows' },
    ];
    expect(placeOf('C:\\Users\\Me\\Pictures\\Trip', nested)).toEqual({
      root: 'pictures',
      parts: ['Trip'],
    });
    expect(placeOf('C:\\Windows\\System32', nested)).toBeNull();
  });
});

function app(name: string, kind: InstalledApp['kind'] = 'shortcut'): AppMatch {
  return {
    app: { name, key: name.toLowerCase(), kind, target: `C:\\Start\\${name}.lnk` },
    score: 0.9,
  };
}

function setup(places: readonly NamedFolder[] = PLACES, existing?: FakeFiles) {
  const files = existing ?? new FakeFiles();
  const mode = { enabled: true, isPrivate: false };
  const store = new SealedStore<LearnedFile>({
    file: new SealedFile({
      codec: learnedCodec,
      files,
      cipher: new FakeCipher(),
      random: new Draws(3).random,
    }),
    empty: emptyLearned,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
  const logger = createFakeLogger();
  let clock = 1_800_000_000_000;
  // Whether a private task is under way, as the listener of the tasks says it.
  const held = { on: false };
  const counters = new UsageCounters({
    store,
    places: () => places,
    logger,
    now: () => (clock += 1_000),
    privateTask: () => held.on,
  });
  const settle = async (): Promise<void> => {
    await store.idle();
    await flush();
  };
  return { counters, store, files, mode, logger, settle, held };
}

describe('UsageCounters: counting', () => {
  it('counts an app that was opened, again, and the words that were said when it was chosen', async () => {
    const { counters, store, settle } = setup();
    counters.appOpened(counters.begin(), app('Visual Studio Code').app);
    counters.appOpened(counters.begin(), app('Visual Studio Code').app, 'code');
    await settle();
    const { value } = store.view();
    expect(value.apps).toMatchObject([
      { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut', count: 2 },
    ]);
    expect(value.choices).toMatchObject([
      { query: 'code', key: 'visual studio code', kind: 'shortcut', count: 1 },
    ]);
  });

  it('counts the app and not the choice when the words are no words of an app', async () => {
    const { counters, store, settle } = setup();
    counters.appOpened(
      counters.begin(),
      app('Notes').app,
      'a long sentence, with commas, about a secret project',
    );
    await settle();
    expect(store.view().value.apps).toHaveLength(1);
    expect(store.view().value.choices).toEqual([]);
  });

  it('counts the app and not the choice when one of the words is not a word of the name of the app (R3)', async () => {
    const { counters, store, settle } = setup();
    counters.appOpened(
      counters.begin(),
      app('Visual Studio Code').app,
      'visual studio code therapy',
    );
    counters.appOpened(counters.begin(), app('Visual Studio Code').app, 'vs code');
    await settle();
    expect(store.view().value.apps).toMatchObject([{ key: 'visual studio code', count: 2 }]);
    expect(store.view().value.choices).toEqual([]);
    expect(JSON.stringify(store.view().value)).not.toContain('therapy');
  });

  it('counts a folder below a place, by its place and the names on its path, and never by the path of the profile', async () => {
    const { counters, store, files, settle } = setup();
    counters.folderUsed(counters.begin(), 'C:\\Users\\Me\\Documents\\Clients\\Acme');
    counters.folderUsed(counters.begin(), 'C:\\Users\\Me\\Documents');
    counters.folderUsed(counters.begin(), 'C:\\Users\\Me\\Elsewhere\\x');
    await settle();
    expect(store.view().value.folders).toMatchObject([
      { root: 'documents', parts: ['Clients', 'Acme'], count: 1 },
    ]);
    // Nothing of the profile is in what was sealed: the folder is below a place, and the place is its name.
    expect(JSON.stringify(store.view().value)).not.toContain('Users');
    expect(files.stored.size).toBe(2);
  });

  it('counts nothing while learning is off or a private session is on, and makes no file', async () => {
    const { counters, mode, files, settle } = setup();
    mode.enabled = false;
    counters.appOpened(counters.begin(), app('Notes').app);
    mode.enabled = true;
    mode.isPrivate = true;
    counters.appOpened(counters.begin(), app('Notes').app);
    counters.folderUsed(counters.begin(), 'C:\\Users\\Me\\Documents\\A');
    await settle();
    expect(files.stored.size).toBe(0);
  });

  it('counts nothing for a thing that was begun before a private session began and ended, though both are over when the count is asked for', async () => {
    const { counters, store, mode, files, settle } = setup();
    const ticket = counters.begin();
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    counters.appOpened(ticket, app('Notes').app);
    await settle();
    expect(files.stored.size).toBe(0);
    counters.appOpened(counters.begin(), app('Notes').app);
    await settle();
    expect(store.view().value.apps).toHaveLength(1);
  });

  it('counts nothing for a thing that was begun before something was forgotten', async () => {
    const { counters, store, settle } = setup();
    counters.appOpened(counters.begin(), app('Notes').app);
    await settle();
    const ticket = counters.begin();
    await store.forgetAll();
    counters.appOpened(ticket, app('Notes').app);
    await settle();
    expect(store.view().value.apps).toEqual([]);
  });

  it('counts nothing while a private task is under way, whatever the session is now, and counts again when it is over (c-sec F1)', async () => {
    const { counters, store, files, held, settle } = setup();
    held.on = true;
    counters.appOpened(counters.begin(), app('Notes').app);
    counters.folderUsed(counters.begin(), 'C:\\Users\\Me\\Documents\\A');
    await settle();
    expect(files.stored.size).toBe(0);
    held.on = false;
    counters.folderUsed(counters.begin(), 'C:\\Users\\Me\\Documents\\A');
    counters.appOpened(counters.begin(), app('Notes').app);
    await settle();
    expect(store.view().value.folders).toHaveLength(1);
    expect(store.view().value.apps).toHaveLength(1);
  });

  it('counts nothing for a thing that was begun while a private task was under way, though the task is over when the count is asked for', async () => {
    const { counters, store, files, held, settle } = setup();
    held.on = true;
    const ticket = counters.begin();
    held.on = false;
    counters.folderUsed(ticket, 'C:\\Users\\Me\\Documents\\A');
    counters.appOpened(ticket, app('Notes').app);
    await settle();
    expect(files.stored.size).toBe(0);
    expect(store.view().value.folders).toEqual([]);
  });

  it('does not count a name that may not be kept, and says nothing of it in the log', async () => {
    const { counters, store, logger, settle } = setup();
    counters.appOpened(counters.begin(), {
      key: 'password=hunter2',
      name: 'Vault',
      kind: 'shortcut',
    });
    await settle();
    expect(store.view().value.apps).toEqual([]);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('hunter2');
  });

  it('never throws, whatever it is given, and leaves the counters as they were', async () => {
    const { counters, store, settle } = setup();
    expect(() => counters.appOpened(Number.NaN, null as never)).not.toThrow();
    expect(() => counters.folderUsed(0, undefined as never)).not.toThrow();
    await settle();
    expect(store.view().value.apps).toEqual([]);
  });
});

describe('UsageCounters: the choices of a question in the order of use', () => {
  async function used(
    counters: UsageCounters,
    settle: () => Promise<void>,
    name: string,
    times: number,
  ): Promise<void> {
    for (let n = 0; n < times; n += 1) counters.appOpened(counters.begin(), app(name).app);
    await settle();
  }

  it('puts the app that is opened most first, keeps the order of the rest, and takes nothing away', async () => {
    const { counters, settle } = setup();
    await used(counters, settle, 'Visual Studio', 2);
    await used(counters, settle, 'Visual Studio Code', 7);
    const offered = [
      app('Code Blocks'),
      app('Visual Studio'),
      app('Visual Studio Code'),
      app('Codex'),
    ];
    const arranged = counters.arrange(offered);
    expect(arranged.map((one) => one.app.name)).toEqual([
      'Visual Studio Code',
      'Visual Studio',
      'Code Blocks',
      'Codex',
    ]);
    // The matches that it was given are the very ones that it hands back.
    expect(arranged.every((one) => offered.includes(one))).toBe(true);
    expect(arranged).toHaveLength(offered.length);
  });

  it('does not put an app before another for having been opened once', async () => {
    const { counters, settle } = setup();
    await used(counters, settle, 'Notes', 1);
    expect(counters.arrange([app('Journal'), app('Notes')]).map((one) => one.app.name)).toEqual([
      'Journal',
      'Notes',
    ]);
  });

  it('counts a shortcut and a packaged app of one name apart', async () => {
    const { counters, settle } = setup();
    await used(counters, settle, 'Notes', 3);
    const packaged = app('Notes', 'uwp');
    expect(counters.arrange([packaged, app('Notes')]).map((one) => one.app.kind)).toEqual([
      'shortcut',
      'uwp',
    ]);
  });

  it('keeps every order as it was while learning is off, and when what was learned cannot be opened', async () => {
    const { counters, mode, store, files, settle } = setup();
    await used(counters, settle, 'Notes', 3);
    const offered = [app('Journal'), app('Notes')];
    mode.enabled = false;
    expect(counters.arrange(offered).map((one) => one.app.name)).toEqual(['Journal', 'Notes']);
    mode.enabled = true;
    expect(counters.arrange(offered).map((one) => one.app.name)).toEqual(['Notes', 'Journal']);
    // A document that cannot be read puts nothing in another order: it is as if nothing was counted.
    files.stored.set('memory.bin', new Uint8Array([1, 2, 3]));
    const other = new UsageCounters({
      store: new SealedStore<LearnedFile>({
        file: new SealedFile({
          codec: learnedCodec,
          files,
          cipher: new FakeCipher(),
          random: new Draws(4).random,
        }),
        empty: emptyLearned,
        enabled: () => true,
        isPrivate: () => false,
      }),
      places: () => PLACES,
      logger: createFakeLogger(),
    });
    expect(other.arrange(offered).map((one) => one.app.name)).toEqual(['Journal', 'Notes']);
    expect(store.view().state).toBe('ready');
  });

  it('uses nothing that was learned in a private session: what it is given comes back as it was, and nothing is read or written', async () => {
    const { counters, mode, files, settle } = setup();
    await used(counters, settle, 'Notes', 3);
    const before = files.writes().length;
    const reads = files.reads();
    mode.isPrivate = true;
    expect(counters.arrange([app('Journal'), app('Notes')]).map((one) => one.app.name)).toEqual([
      'Journal',
      'Notes',
    ]);
    expect(files.writes().length).toBe(before);
    expect(files.reads()).toBe(reads);
    mode.isPrivate = false;
    expect(counters.arrange([app('Journal'), app('Notes')]).map((one) => one.app.name)).toEqual([
      'Notes',
      'Journal',
    ]);
  });

  it('gives back what it was given when the store cannot be looked at', () => {
    const { counters, store, logger } = setup();
    store.view = () => {
      throw new Error('the disk is gone');
    };
    const offered = [app('Journal'), app('Notes')];
    expect(counters.arrange(offered)).toEqual(offered);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('UsageCounters: the app that the user said to open for some words (ME-07)', () => {
  const CODE = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' } as const;

  async function kept(store: SealedStore<LearnedFile>, prefs: LearnedFile['prefs']): Promise<void> {
    await store.edit((file) => ({ kind: 'write', next: { ...file, prefs }, result: undefined }));
  }
  const on = (subject = 'code', state: 'on' | 'off' = 'on'): LearnedFile['prefs'][number] => ({
    kind: 'app',
    subject,
    state,
    app: CODE,
    at: 1,
  });
  const offered = [app('Code Blocks'), app('Visual Studio'), app('Visual Studio Code')];

  it('gives the choice that names the app that is kept, whatever place it has among the choices, and the very match that it was given', async () => {
    const { counters, store } = setup();
    await kept(store, [on()]);
    const chosen = counters.preferred('code', offered);
    expect(chosen?.app.name).toBe('Visual Studio Code');
    expect(chosen).toBe(offered[2]);
    expect(counters.preferred('Code', offered)).toBe(offered[2]);
  });

  it.each([
    ['nothing is kept', [] as LearnedFile['prefs'], 'code'],
    ['the user said no to it', [on('code', 'off')], 'code'],
    ['it is kept for other words', [on('mail')], 'code'],
    ['the words are no words that may be kept', [on()], 'open my secret project, please'],
  ])('gives none when %s', async (_why, prefs, words) => {
    const { counters, store } = setup();
    await kept(store, prefs);
    expect(counters.preferred(words, offered)).toBeNull();
  });

  it('gives none when the app that is kept is not among the choices: it is no app that the question offered', async () => {
    const { counters, store } = setup();
    await kept(store, [on()]);
    expect(counters.preferred('code', [app('Code Blocks'), app('Visual Studio')])).toBeNull();
    // Another kind of app with the same name is another app.
    expect(counters.preferred('code', [app('Visual Studio Code', 'uwp')])).toBeNull();
  });

  it('gives none when two programs among the choices are the app that is kept (they share its key and kind): there is no telling which one was kept, and the question is asked (c-cor F2)', async () => {
    const { counters, store } = setup();
    await kept(store, [on()]);
    const twin: AppMatch = {
      app: { ...app('Visual Studio Code').app, target: 'C:\\Other\\Visual Studio Code.lnk' },
      score: 0.8,
    };
    expect(counters.preferred('code', [...offered, twin])).toBeNull();
    expect(counters.preferred('code', [twin, ...offered])).toBeNull();
    // The same name of another kind is another app, and does not make the one that is kept two.
    expect(counters.preferred('code', [app('Visual Studio Code', 'uwp'), offered[2]!])).toBe(
      offered[2],
    );
  });

  it('asks again, through the real list of apps, once a shortcut of the same name as the kept one is added (c-win 001710 F1)', async () => {
    const { counters, store } = setup();
    await kept(store, [on()]);
    const common = 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs';
    const fs = createMemoryFs([
      `${common}\\Visual Studio Code.lnk`,
      `${common}\\Code Blocks.lnk`,
    ]);
    const index = new AppIndex({
      runner: fakeRunner(() => Promise.resolve([])).runner,
      fs,
      env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', ProgramData: 'C:\\ProgramData' },
      logger: createFakeLogger(),
      now: () => 0,
      sleep: () => Promise.resolve(),
    });
    const choices = async () => rankApps('code', await index.refresh(), 7);
    expect(counters.preferred('code', await choices())?.app.name).toBe('Visual Studio Code');
    // A shortcut of the user's own takes the place of the all-users one in the list: which of the two was kept is not known.
    await fs.writeNewFile(
      'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Visual Studio Code.lnk',
      new Uint8Array(),
    );
    const after = await choices();
    expect(after.map(({ app: { name } }) => name)).toContain('Visual Studio Code');
    expect(counters.preferred('code', after)).toBeNull();
  });

  it('gives none while learning is off or a private session is on (nothing that was learned is used there), and when what was learned cannot be had', async () => {
    const { counters, store, mode, files } = setup();
    await kept(store, [on()]);
    const before = files.writes().length;
    const reads = files.reads();
    mode.isPrivate = true;
    expect(counters.preferred('code', offered)).toBeNull();
    expect(files.writes().length).toBe(before);
    expect(files.reads()).toBe(reads);
    mode.isPrivate = false;
    expect(counters.preferred('code', offered)).toBe(offered[2]);
    mode.enabled = false;
    expect(counters.preferred('code', offered)).toBeNull();

    const locked = setup();
    locked.files.stored.set('memory.bin', new Uint8Array([1, 2, 3]));
    expect(locked.counters.preferred('code', offered)).toBeNull();
  });

  it('gives none, and says so in the log, when the store cannot be looked at', () => {
    const { counters, store, logger } = setup();
    store.view = () => {
      throw new Error('the disk is gone');
    };
    expect(counters.preferred('code', offered)).toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('gives the choice while the ticket of the request is good, and none after a private session that began and ended, a switch that was turned, or a forget since it was taken (c-adv 230132 F2)', async () => {
    const { counters, store, mode } = setup();
    await kept(store, [on()]);
    const ticket = counters.begin();
    expect(counters.preferred('code', offered, ticket)).toBe(offered[2]);
    // No ticket asks nothing of the epoch.
    expect(counters.preferred('code', offered)).toBe(offered[2]);

    // A private session that began and ended: nothing in the mode shows it any more, and whoever changes the mode says so.
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    expect(counters.preferred('code', offered, ticket)).toBeNull();
    // A request that begins after it is given the choice.
    const later = counters.begin();
    expect(counters.preferred('code', offered, later)).toBe(offered[2]);

    // The switch of learning turned off and on again.
    mode.enabled = false;
    store.modeChanged();
    mode.enabled = true;
    store.modeChanged();
    expect(counters.preferred('code', offered, later)).toBeNull();

    // A forget that is asked for.
    const third = counters.begin();
    expect(counters.preferred('code', offered, third)).toBe(offered[2]);
    void store.forgetSome((file) => ({ kind: 'same', result: file }));
    expect(counters.preferred('code', offered, third)).toBeNull();
  });

  it('gives none for the ticket of a request that was never admitted (a private task is no use of what was learned)', async () => {
    const { counters, store } = setup();
    await kept(store, [on()]);
    expect(counters.preferred('code', offered, -1)).toBeNull();
  });
});

describe('UsageCounters: nothing is read while learning is off', () => {
  it('does not open the files to put the choices of a question in order, or to look for what is kept', async () => {
    const first = setup();
    first.counters.appOpened(first.counters.begin(), app('Notepad').app);
    await first.settle();

    // The program is made again over the same files, and learning is off.
    const again = setup(PLACES, first.files);
    again.mode.enabled = false;
    again.files.log.length = 0;
    const offered = [app('Notepad++'), app('Notepad')];
    expect(again.counters.arrange(offered)).toEqual(offered);
    expect(again.counters.preferred('notepad', offered)).toBeNull();
    expect(again.files.reads()).toBe(0);
    expect(again.files.log).toEqual([]);

    // With learning on, the files are read as they always were.
    again.mode.enabled = true;
    again.counters.arrange(offered);
    expect(again.files.reads()).toBeGreaterThan(0);
  });
});
