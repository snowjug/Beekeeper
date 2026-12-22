import { StoreLockedError } from '@shared/storeLocked';
import type { ArrangeRequest } from '@shared/hive/tools/windows/types';
import type { Workspace, WorkspaceItem, WorkspacesFile } from '@shared/hive/tools/workspaces/model';
import type { BeforeHandoff } from '@main/commands/types';
import type { WindowArranger } from '@main/hive/tools/windows/service';
import type { FileOpened, OpenPorts, WorkspaceStorePort } from '@main/hive/tools/workspaces/ports';
import {
  createWorkspaces,
  type Workspaces,
  type WorkspacesPolicy,
} from '@main/hive/tools/workspaces/service';
import type { AppMatch, InstalledApp, LastLook } from '@main/system/types';
import { windowsWorld, type WindowsWorld } from '../windows/support';
import type { ProbedWindow } from '@main/hive/drive/windows';

/** An id that is one, from a number. */
export const idOf = (number: number): string =>
  `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

export function workspace(name: string, items: readonly WorkspaceItem[], number = 1): Workspace {
  return { id: idOf(number), name, items: [...items] };
}

/** The documents of the user, in memory, that can be locked as a file that a program holds is. */
export class FakeStore implements WorkspaceStorePort {
  file: WorkspacesFile = { version: 1, workspaces: [] };
  locked = false;
  writes = 0;

  constructor(workspaces: readonly Workspace[] = []) {
    this.file = { version: 1, workspaces: [...workspaces] };
  }

  read(): WorkspacesFile {
    return this.locked ? { version: 1, workspaces: [] } : this.file;
  }

  ready(): boolean {
    return !this.locked;
  }

  write(next: WorkspacesFile): void {
    if (this.locked) throw new StoreLockedError();
    this.file = next;
    this.writes += 1;
  }

  /** Whether what was written is on the disk when it is asked: a file that cannot be written says no. */
  flushes = 0;
  onDisk = true;

  flush(): Promise<boolean> {
    this.flushes += 1;
    return Promise.resolve(this.onDisk && !this.locked);
  }
}

export const shortcut = (name: string, program?: string | null): InstalledApp => ({
  name,
  key: name.toLowerCase(),
  kind: 'shortcut',
  target: `C:\\Start Menu\\${name}.lnk`,
  ...(program === undefined ? {} : { program }),
});

export const found = (app: InstalledApp, score = 0.95): AppMatch => ({ app, score });

/** The PC as a workspace starts things on it: which apps there are, what happened to each thing that was opened, and the calls that were made. */
export class FakeOpen implements OpenPorts {
  /** What a name comes to, by the name in lower case. */
  readonly apps = new Map<string, AppMatch[]>();
  /** The apps that start a program, by the program in lower case. */
  readonly programs = new Map<string, AppMatch[]>();
  readonly queries: string[] = [];
  readonly programQueries: string[] = [];
  readonly launched: string[] = [];
  readonly files: string[] = [];
  readonly urls: string[] = [];
  /** The signal that each launch was given, in order. */
  readonly signals: AbortSignal[] = [];
  failLaunch = new Set<string>();
  fileAnswers = new Map<string, FileOpened>();
  urlAnswer = true;
  /** Run inside a launch, before the last look: the time that it takes. */
  beforeLaunch: ((name: string) => void) | null = null;
  /** Whether a launch asks the last look that it was given. The guard of read-only mode puts a look of its own in its place, and the service is then never asked. */
  asksLastLook = true;
  /** Holds the look for apps until it is released. */
  findGate: Promise<void> | null = null;

  async findApps(query: string): Promise<readonly AppMatch[]> {
    this.queries.push(query);
    if (this.findGate !== null) await this.findGate;
    return this.apps.get(query.toLowerCase()) ?? [];
  }

  async findAppsByProgram(program: string): Promise<readonly AppMatch[]> {
    this.programQueries.push(program);
    if (this.findGate !== null) await this.findGate;
    return this.programs.get(program.toLowerCase()) ?? [];
  }

  /** An app of the Start menu that is installed: it comes to its name, and to the program that its shortcut leads to. */
  install(name: string, program: string, score = 0.95): InstalledApp {
    const app = shortcut(name, program);
    this.apps.set(app.key, [found(app, score)]);
    this.programs.set(program, [...(this.programs.get(program) ?? []), found(app, score)]);
    return app;
  }

  launchApp(app: InstalledApp, signal: AbortSignal, lastLook: LastLook): Promise<void> {
    this.signals.push(signal);
    this.beforeLaunch?.(app.name);
    try {
      if (this.asksLastLook) lastLook(false);
      if (signal.aborted) throw new Error('Stopped.');
      if (this.failLaunch.has(app.name)) throw new Error('The program would not start.');
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('failed'));
    }
    this.launched.push(app.name);
    return Promise.resolve();
  }

  async openFile(
    path: string,
    _signal: AbortSignal,
    beforeHandoff: BeforeHandoff,
  ): Promise<FileOpened> {
    const answer = this.fileAnswers.get(path);
    if (answer !== undefined) return answer;
    if (!(await beforeHandoff())) return { ok: true, value: false };
    this.files.push(path);
    return { ok: true, value: true };
  }

  openUrl(url: string): Promise<boolean> {
    if (this.urlAnswer) this.urls.push(url);
    return Promise.resolve(this.urlAnswer);
  }
}

export interface WorkspacesWorld {
  service: Workspaces;
  store: FakeStore;
  open: FakeOpen;
  policy: WorkspacesPolicy;
  /** The windows that the workspaces arrange, when there are any: the same PC as the arrangement of windows is tested on. */
  windows: WindowsWorld | undefined;
  /** What the waits for a window were, in milliseconds. */
  sleeps: number[];
  /** Run at each wait: the time in which a program opens its window. */
  onSleep: { run: ((count: number) => void) | null };
  /** Whether a private session is on, as the service is told. */
  privateSession: { on: boolean };
  /** What the workspaces asked the arranging of windows to do, in order: the programs that they gave it to find the windows by. */
  arranged: ArrangeRequest[];
  signal: AbortSignal;
}

export function workspacesWorld(
  options: {
    workspaces?: readonly Workspace[];
    windows?: readonly ProbedWindow[] | false;
    policy?: Partial<WorkspacesPolicy>;
  } = {},
): WorkspacesWorld {
  const store = new FakeStore(options.workspaces);
  const open = new FakeOpen();
  const policy: WorkspacesPolicy = { enabled: true, readOnly: false, ...options.policy };
  const windows =
    options.windows === false || options.windows === undefined
      ? undefined
      : windowsWorld(options.windows);
  const sleeps: number[] = [];
  const onSleep: WorkspacesWorld['onSleep'] = { run: null };
  const privateSession = { on: false };
  const arranged: ArrangeRequest[] = [];
  // The real arranger, which a test can look over the shoulder of: it is asked as it is, and what it is asked is kept.
  const watched: WindowArranger | undefined =
    windows === undefined
      ? undefined
      : {
          ...windows.arranger,
          arrange: (request, signal, arrangeOptions) => {
            arranged.push(request);
            return windows.arranger.arrange(request, signal, arrangeOptions);
          },
        };
  let serial = 100;
  const service = createWorkspaces({
    store,
    ...(watched === undefined ? {} : { windows: watched }),
    policy: () => policy,
    isPrivate: () => privateSession.on,
    newId: () => idOf((serial += 1)),
    sleep: (ms) => {
      sleeps.push(ms);
      onSleep.run?.(sleeps.length);
      return Promise.resolve();
    },
  });
  return {
    service,
    store,
    open,
    policy,
    windows,
    sleeps,
    onSleep,
    privateSession,
    arranged,
    signal: new AbortController().signal,
  };
}
