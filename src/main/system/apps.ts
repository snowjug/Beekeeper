import { failureForLog } from '@shared/failure';
import { programNameOfFile } from '@shared/hive/tools/windows/program';
import type { Logger } from '@shared/logger';
import { aliasesRunningAs, displayNameFor, type AppAlias } from './appAliases';
import { AppIndex } from './appIndex';
import { MIN_APP_SCORE, compareMatches, rankApps, scoreForProgram } from './appRanking';
import { hidesWhatItRuns, programOfShortcutTarget } from './appPrograms';
import { isUriTarget, locateBuiltin } from './builtinApps';
import { toSystemError, type ExecFileFn, type SpawnDetachedFn, type SystemPaths } from './exec';
import { isRecord } from './guards';
import { plainKind } from './localPlace';
import type { PowerShellRunner } from './powershell';
import { NO_FORCE_PROCESSES, matchProcesses, parseWindowList } from './processes';
import type { SystemFs } from './systemFs';
import {
  SystemError,
  type AppMatch,
  type CloseAppResult,
  type InstalledApp,
  type LastLook,
  type ProcessIdentity,
  type RunningProcess,
  type SystemApi,
} from './types';

export type AppsApi = Pick<
  SystemApi,
  'findApps' | 'findAppsByProgram' | 'launchApp' | 'findOpenApps' | 'closeApp'
> & {
  /** Rescans the Start menu in the background-friendly way; resolves with the number of indexed apps. */
  refreshApps(): Promise<number>;
};

export interface AppsApiOptions {
  runner: PowerShellRunner;
  exec: ExecFileFn;
  spawnDetached: SpawnDetachedFn;
  fs: SystemFs;
  env: NodeJS.ProcessEnv;
  paths: SystemPaths;
  logger: Logger;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Process id of Beekeeper itself, which closeApp never touches. */
  selfPid: number;
  ttlMs?: number;
  /** How long a weak first match waits for the packaged apps to finish loading. Default 6 s. */
  uwpWaitMs?: number;
  /**
   * Where a shortcut leads, as Windows says it: the path of its target, or null when it cannot be told. Without it the
   * programs that shortcuts start are not looked into (an app is then given no `program`).
   */
  readShortcut?: (path: string) => string | null;
  /**
   * The program that Windows opens a file in, as the user set it for that kind of file (named as the rules for apps name
   * programs), or null when that cannot be told. A shortcut that leads to a file that is not a program is held to that
   * program, and without it that shortcut is one whose program is not known.
   */
  programForFile?: (path: string) => Promise<string | null>;
}

/** Scores from this value on are trusted without waiting for the slow packaged-app list. */
const STRONG_MATCH_SCORE = 0.9;
const DEFAULT_UWP_WAIT_MS = 6000;
const CLOSE_WAIT_MS = 3000;
const CLOSE_TIMEOUT_MS = 20_000;
const KILL_TIMEOUT_MS = 10_000;
/**
 * How long a launcher (cmd.exe running `start`) is waited for. It ends as soon as Windows has started the program, which
 * takes a moment; after this long it is taken to have started it (Windows may be waiting for an answer to a question).
 */
const LAUNCHER_WAIT_MS = 5000;

/**
 * What cmd reads as part of a command even inside quotes: `%` (a variable), `!` (a variable, where cmd is set to expand
 * them as it goes), and `"` itself (which no Windows path has). Quotes protect a command from every other character that a
 * path can have, `&` and `^` among them.
 */
const CMD_READS_INSIDE_QUOTES = /[%!"]/;
const MAX_QUERY_LENGTH = 100;
/** taskkill exit code for "the process was not found". */
const TASKKILL_NOT_FOUND = 128;

/** How long a shortcut whose program could not be told is left before it is read again: what stopped the read (a scanner that held the file, a drive that was not ready) may be over. */
const UNTOLD_RETRY_MS = 5000;

function parseRemainingPids(reply: unknown): Set<number> {
  if (!isRecord(reply) || !Array.isArray(reply.remaining)) {
    throw new SystemError('failed', 'The "close-windows" helper returned an unexpected reply.');
  }
  const pids = new Set<number>();
  for (const pid of reply.remaining as unknown[]) {
    if (typeof pid === 'number' && Number.isInteger(pid)) pids.add(pid);
  }
  return pids;
}

function isProcessGone(error: unknown): boolean {
  return isRecord(error) && error.code === TASKKILL_NOT_FOUND;
}

/** What a process is told by from another: the id alone is not enough, an id is used again by another program. */
const identityOf = (process: ProcessIdentity): string =>
  `${process.pid}:${process.name.toLowerCase()}`;

/** "WINWORD.EXE", " Winword " and "winword" name one program: the name of its file in lower case, without ".exe" (see `programNameOfFile`). */
const programKey = (text: string): string => programNameOfFile(text.trim().toLowerCase());

/** What a shortcut starts, as `leadOfShortcut` tells it. */
interface Lead {
  program: string | null;
  opaque: boolean;
  /** Whether the shortcut leads to the file of the program, and not to something that the program opens (a document, a folder). */
  own: boolean;
}

const UNTOLD: Lead = { program: null, opaque: false, own: false };

export function createAppsApi(options: AppsApiOptions): AppsApi {
  const { runner, exec, spawnDetached, fs, paths, logger, selfPid, readShortcut, programForFile } =
    options;
  const uwpWaitMs = options.uwpWaitMs ?? DEFAULT_UWP_WAIT_MS;
  const index = new AppIndex({
    runner,
    fs,
    env: options.env,
    logger,
    now: options.now,
    sleep: options.sleep,
    ttlMs: options.ttlMs,
  });

  /**
   * The program that Windows opens a file in, asked of Windows for the kind of file and never taken to be the one that is
   * usual for it: the user may have chosen an editor for the files of JavaScript. Null when that cannot be told.
   */
  async function programOfFile(target: string): Promise<string | null> {
    if (programForFile === undefined) return null;
    try {
      return await programForFile(target);
    } catch {
      return null;
    }
  }

  /**
   * The program that a shortcut starts, from where it leads and not from what it is called, and from what is there and
   * not from what the name of the target ends in: a folder that is called "notepad.exe" is opened by Explorer, as any
   * folder is. A program, or a batch file, says it itself; any other file opens in the program that Windows is set to open
   * it with. Null when that is not known: the shortcut cannot be read, or leads to something that is not looked at (a
   * share, a link, which may lead to a share, a path that leads nowhere, an address: nothing is looked at through them
   * before anyone was asked) or to something that Windows cannot say a program for. A program that is not known is asked
   * about, never allowed on the word of a name. A shortcut that does not tell what it runs (see `hidesWhatItRuns`: Explorer
   * itself, a script host, a shell, a batch file) is the program that it is, and is told apart as `opaque`: the arguments
   * of a shortcut are not read, so what it starts is not known either.
   */
  async function leadOfShortcut(path: string): Promise<Lead> {
    if (readShortcut === undefined) return UNTOLD;
    let target: string | null;
    try {
      target = readShortcut(path);
    } catch {
      return UNTOLD;
    }
    if (target === null) return UNTOLD;
    const kind = await plainKind(fs, target);
    if (kind === 'folder') return { program: 'explorer', opaque: false, own: false };
    if (kind !== 'file') return UNTOLD;
    const program = programOfShortcutTarget(target);
    if (program !== null) {
      return { program, opaque: hidesWhatItRuns(program, target), own: true };
    }
    // A file that opens in a script host or a shell is started by it, which does what the file says, as it does for a shortcut to the host
    // itself: the program that Windows names is held to the same.
    const opens = await programOfFile(target);
    const opaque = opens !== null && hidesWhatItRuns(opens, target);
    return { program: opens, opaque, own: false };
  }

  /** What `findApps` gives for a match: a shortcut is given the program that it starts. */
  async function withProgram(match: AppMatch): Promise<AppMatch> {
    if (readShortcut === undefined || match.app.kind !== 'shortcut') return match;
    const { program, opaque } = await leadOfShortcut(match.app.target);
    return { ...match, app: { ...match.app, program, ...(opaque ? { opaque: true } : {}) } };
  }

  /**
   * What each shortcut of the list starts, kept for as long as the shortcut is in the list that was scanned (a scan makes new entries, which are read again): the Start menu is read once for all the programs that
   * are asked about, and not once for each. A shortcut whose program could not be told is read again a little later.
   */
  const leads = new WeakMap<InstalledApp, { lead: Promise<Lead>; until: number }>();

  function leadOfListed(app: InstalledApp): Promise<Lead> {
    const kept = leads.get(app);
    if (kept !== undefined && options.now() < kept.until) return kept.lead;
    const entry = {
      // A read that failed for a cause that is not told (the drive did not answer) is one more read that told nothing.
      lead: leadOfShortcut(app.target).catch((): Lead => UNTOLD),
      until: Number.POSITIVE_INFINITY,
    };
    leads.set(app, entry);
    void entry.lead.then(({ program }) => {
      if (program === null) entry.until = options.now() + UNTOLD_RETRY_MS;
    });
    return entry.lead;
  }

  /**
   * Whether an app of the list starts this program, told by what it starts and never by what it is called: a shortcut by where it leads, a built-in app by the program that its entry says shows its windows, and a
   * packaged app, whose program is not read, by the programs that its name stands for (`aliases` are the ones whose apps show their windows as the program). A shortcut that does not tell what it runs is left out, and
   * one that leads to a document or a folder that the program opens, and, where Beekeeper knows what the app of the program is called, one that is not called so (a web app of a browser is not the browser).
   */
  async function starts(
    app: InstalledApp,
    program: string,
    aliases: readonly AppAlias[],
  ): Promise<boolean> {
    switch (app.kind) {
      case 'shortcut': {
        const lead = await leadOfListed(app);
        return (
          lead.program === program &&
          lead.own &&
          !lead.opaque &&
          (aliases.length === 0 || scoreForProgram(program, app) > 0)
        );
      }
      case 'builtin':
        return app.program === program;
      case 'uwp':
        return aliases.some((alias) => alias.names.includes(app.key));
    }
  }

  /** The apps of the list that start a program, the one that its own name fits best first (and none that nothing says it starts). */
  async function appsStarting(program: string, limit: number): Promise<AppMatch[]> {
    const aliases = aliasesRunningAs(program);
    const matches: AppMatch[] = [];
    for (const app of await index.snapshot()) {
      if (await starts(app, program, aliases)) {
        matches.push({ app, score: Math.max(MIN_APP_SCORE, scoreForProgram(program, app)) });
      }
    }
    return matches.sort(compareMatches).slice(0, limit);
  }

  /**
   * The last look before a program is started: a stop that came while the program was looked for is in time, and so is
   * the caller's no (read-only mode was switched on meanwhile), which is asked after the stop and before the program.
   */
  const start = (
    signal: AbortSignal | undefined,
    lastLook: LastLook | undefined,
    ...call: Parameters<SpawnDetachedFn>
  ): Promise<void> => {
    signal?.throwIfAborted();
    lastLook?.(false);
    return spawnDetached(...call);
  };

  async function startApp(
    app: InstalledApp,
    signal: AbortSignal | undefined,
    lastLook: LastLook | undefined,
  ): Promise<void> {
    switch (app.kind) {
      case 'shortcut':
        if (!(await fs.exists(app.target))) {
          throw new SystemError('not-found', `The shortcut for ${app.name} no longer exists.`);
        }
        // What was checked is what is started: a shortcut that leads to another program than it did when it was looked
        // at (it was changed meanwhile, or so was the program that Windows opens its file with), or that starts what it
        // is told when it did not, is not opened.
        if (readShortcut !== undefined && app.program !== undefined) {
          const lead = await leadOfShortcut(app.target);
          if (lead.program !== app.program || lead.opaque !== (app.opaque === true)) {
            throw new SystemError(
              'failed',
              `The shortcut for ${app.name} leads somewhere else than it did, so it was not opened.`,
            );
          }
        }
        await start(signal, lastLook, paths.explorer, [app.target]);
        return;
      case 'uwp':
        await start(signal, lastLook, paths.explorer, [`shell:AppsFolder\\${app.target}`]);
        return;
      case 'builtin':
        // Built-in targets are fixed names from builtinApps.ts (membership was checked by the caller).
        if (isUriTarget(app.target)) {
          await start(signal, lastLook, paths.explorer, [app.target]);
        } else {
          // What is started is the file that was found where Windows keeps its programs, whole: given the bare name, `start`
          // would look in the current folder of this process first, and a program put there would be started in its place.
          const program = await locateBuiltin(fs, options.env, app.target);
          if (program === null) {
            throw new SystemError(
              'not-found',
              `${app.name} is not where Windows keeps it, so it was not started.`,
            );
          }
          // `start` gives console programs (cmd, PowerShell) their own window. That cmd started says nothing of whether the
          // program did, so cmd is waited for and a program that did not start is told as one.
          if (CMD_READS_INSIDE_QUOTES.test(program)) {
            // The path has a character that cmd reads as part of a command even in quotes (a variable, `%` or `!`): cmd is
            // not given it. Explorer opens the file as a double click does, and reads no command, but its end says nothing
            // of whether the program started.
            await start(signal, lastLook, paths.explorer, [program]);
            return;
          }
          // The command is written out whole, for `cmd /s`, with the path in quotes: the arguments of a program are quoted
          // only when they have a space in them, and a path with `&` in it and no space would be left for cmd to read as
          // the end of the command, and the start of another.
          await start(signal, lastLook, paths.cmd, ['/d', '/s', '/c', `"start "" "${program}""`], {
            hidden: true,
            verbatimArguments: true,
            launcherWaitMs: LAUNCHER_WAIT_MS,
            // A stop ends the launcher while it is waited for: what it was still to start is then not started.
            ...(signal === undefined ? {} : { signal }),
          });
        }
    }
  }

  /** The name of an app to close, or an error when there is none or it is too long to be one. */
  function closableName(query: string): string {
    const text = query.trim();
    if (text === '' || text.length > MAX_QUERY_LENGTH) {
      throw new SystemError('invalid-argument', 'Tell me which app to close.');
    }
    return text;
  }

  /** The windows that are open. They are listed while the task could have been stopped: nothing is done after a stop. */
  async function openWindows(signal: AbortSignal | undefined): Promise<RunningProcess[]> {
    signal?.throwIfAborted();
    const windows = parseWindowList(
      await runner.run('windows', {}, signal === undefined ? {} : { signal }),
    );
    signal?.throwIfAborted();
    return windows;
  }

  async function gracefulClose(
    matches: CloseAppResult['processes'],
    signal?: AbortSignal,
    lastLook?: LastLook,
  ): Promise<CloseAppResult> {
    const targets = matches.map((match) => `${match.pid}:${match.name}`).join('|');
    // The caller's last look: the windows were listed a while ago, and nothing is closed once it says no.
    lastLook?.(false);
    // The helper is given the signal: a stop that comes while PowerShell starts (before the windows are asked to close)
    // ends it, and it closes nothing.
    const reply = await runner.run(
      'close-windows',
      { Targets: targets, WaitMs: CLOSE_WAIT_MS },
      { timeoutMs: CLOSE_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) },
    );
    const remaining = parseRemainingPids(reply);
    const stillOpen = matches.filter((match) => remaining.has(match.pid));
    return stillOpen.length === 0
      ? { status: 'closed', processes: matches }
      : { status: 'needs-force', processes: stillOpen };
  }

  async function forceClose(
    query: string,
    matches: CloseAppResult['processes'],
    signal?: AbortSignal,
    lastLook?: LastLook,
  ): Promise<CloseAppResult> {
    const killable = matches.filter((match) => !NO_FORCE_PROCESSES.has(match.name.toLowerCase()));
    if (killable.length === 0) {
      throw new SystemError(
        'unsupported',
        `${displayNameFor(query)} is part of Windows, so it can't be force closed.`,
      );
    }
    const failed: string[] = [];
    // Whether a program was ended already: the look is told, so that a no after that is the refusal that it is.
    let ended = false;
    for (const target of killable) {
      // Each program is a step of its own: a stop that came while the one before it was being ended is in time, and so is
      // the caller's no (read-only mode was switched on meanwhile).
      signal?.throwIfAborted();
      lastLook?.(ended);
      try {
        // The program is asked of Windows by its pid and by the name of its file: Windows reuses a pid, and a program that
        // has taken the pid of the one that was checked since the list was made is not the one to end (taskkill then finds
        // nothing, which is what a program that is gone is told as). Only that process and no child of it: what was
        // checked is that process, and a child is whatever it started.
        await exec(
          paths.taskkill,
          ['/F', '/FI', `PID eq ${target.pid}`, '/FI', `IMAGENAME eq ${target.name}.exe`],
          {
            timeout: KILL_TIMEOUT_MS,
            // taskkill is ended by the stop too: one that has not ended the program yet ends nothing.
            ...(signal === undefined ? {} : { signal }),
          },
        );
        ended = true;
      } catch (error) {
        // A helper that a stop ended is no failure of the program: the caller is told that it was the stop.
        signal?.throwIfAborted();
        if (!isProcessGone(error)) {
          // The name of the program is what the user asked about: the log says only which process, and what kind of failure.
          logger.warn(`taskkill failed for process ${target.pid}`, failureForLog(error));
          failed.push(target.name);
        }
      }
    }
    if (failed.length > 0) {
      throw new SystemError('failed', `Windows would not end ${failed.join(', ')}.`);
    }
    return { status: 'closed', processes: killable };
  }

  return {
    async findApps(query, limit = 5): Promise<AppMatch[]> {
      const text = query.trim();
      if (text === '') return [];
      let matches = rankApps(text, await index.snapshot(), limit);
      if (!index.isUwpLoaded && (matches[0]?.score ?? 0) < STRONG_MATCH_SCORE) {
        await index.waitForUwp(uwpWaitMs);
        matches = rankApps(text, await index.snapshot(), limit);
      }
      return Promise.all(matches.map(withProgram));
    },

    async findAppsByProgram(program, limit = 5): Promise<AppMatch[]> {
      const wanted = programKey(program);
      if (wanted === '' || wanted.length > MAX_QUERY_LENGTH) return [];
      const most = Math.max(1, Math.min(limit, 25));
      let matches = await appsStarting(wanted, most);
      // The packaged apps are listed after the others: they are waited for only when nothing else starts the program.
      if (matches.length === 0) {
        await index.waitForUwp(uwpWaitMs);
        matches = await appsStarting(wanted, most);
      }
      // As `findApps` does, each shortcut is read again as it is handed out: one that leads somewhere else by now is left out.
      const handed = await Promise.all(matches.map(withProgram));
      return handed.filter(
        ({ app }) => app.kind !== 'shortcut' || (app.program === wanted && app.opaque !== true),
      );
    },

    async launchApp(app, signal, lastLook) {
      await index.snapshot();
      if (!index.contains(app)) {
        throw new SystemError('not-found', `${app.name} is not in the list of installed apps.`);
      }
      // What the caller's look threw, to hand it back as it was: its no is no failure of the program.
      const said: { error?: unknown; given: boolean } = { given: false };
      const look: LastLook | undefined =
        lastLook === undefined
          ? undefined
          : (changed) => {
              try {
                lastLook(changed);
              } catch (error) {
                said.error = error;
                said.given = true;
                throw error;
              }
            };
      try {
        await startApp(app, signal, look);
      } catch (error) {
        if (said.given && error === said.error) throw error;
        // A stop is no failure of the program: it was not started, and that is what the caller is told.
        if (signal?.aborted === true && error === signal.reason) throw error;
        throw toSystemError(error, `Starting ${app.name}`);
      }
    },

    async findOpenApps(query, signal) {
      const text = closableName(query);
      const windows = await openWindows(signal);
      return { processes: matchProcesses(text, windows, selfPid).matches };
    },

    async closeApp(query, closeOptions = {}) {
      const text = closableName(query);
      const windows = await openWindows(closeOptions.signal);
      const { matches, protectedName } = matchProcesses(text, windows, selfPid);
      if (matches.length === 0) {
        if (protectedName !== null) {
          throw new SystemError(
            'unsupported',
            `${displayNameFor(text)} is part of Windows, so I won't close it.`,
          );
        }
        return { status: 'not-running', processes: [] };
      }
      // What was checked is what is closed: the name may come to mean another process between the check and the closing
      // (a window of another program that carries the same title, an id that another program has taken over).
      if (closeOptions.only !== undefined) {
        const checked = new Set(closeOptions.only.map(identityOf));
        if (matches.some((match) => !checked.has(identityOf(match)))) {
          throw new SystemError(
            'failed',
            'Something else than what was checked would have been closed, so nothing was closed.',
          );
        }
      }
      return closeOptions.force === true
        ? forceClose(text, matches, closeOptions.signal, closeOptions.lastLook)
        : gracefulClose(matches, closeOptions.signal, closeOptions.lastLook);
    },

    async refreshApps() {
      return (await index.refresh()).length;
    },
  };
}
