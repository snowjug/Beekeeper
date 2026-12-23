/**
 * What the workspaces (TO-11) ask of the PC, as ports, so that all of it is tested against fakes that can fail at every step. Where they are kept is a document of the user data folder; what starting one asks
 * is what the commands of the bar already have (the apps that are installed and a way to start one, the files service, the browser), handed in with each call and not held: a request of a task gets the
 * same services, held to the stop and to read-only mode as the services of a task are, and nothing is closed by any of them.
 */
import type { WorkspacesFile } from '@shared/hive/tools/workspaces/model';
import type { BeforeHandoff } from '../../../commands/types';

/**
 * An app that is installed, as a workspace looks at it: what the PC's `findApps` tells (the shape that `system/types` gives it; a program of the hive does not import the adapters, so it is said again here, and
 * the services of a command that hand in the real ones must fit it: a change of that shape is told by the compiler). `program` is the program that a shortcut starts or that a built-in app shows its windows as, in lower
 * case without ".exe", when it is known.
 */
export interface InstalledAppRef {
  name: string;
  key: string;
  kind: 'shortcut' | 'uwp' | 'builtin';
  target: string;
  program?: string | null;
  opaque?: boolean;
  opensContent?: boolean;
}

export interface AppMatchRef {
  app: InstalledAppRef;
  score: number;
  /** A shortcut that only starts a program of the name and is not that app (a web app of a browser for "chrome"). */
  substitute?: boolean;
}

/** The caller's last look before a program is started: it throws to say no. */
export type LastLookRef = (changedAlready: boolean) => void;

/** Where the workspaces are kept: a document that is read when it is asked for and written when it changes. */
export interface WorkspaceStorePort {
  /** The document as it is; no workspace while the file cannot be read. */
  read(): WorkspacesFile;
  /** False while the file is there and cannot be read: nothing is changed then, and nothing is said to be empty. */
  ready(): boolean;
  /** Writes the whole document. Throws `StoreLockedError` while `ready()` is false. */
  write(next: WorkspacesFile): void;
  /** Whether what was written is on the disk when it returns: the write follows a change within a moment. False when it could not be done. */
  flush(): Promise<boolean>;
}

/** What the files service says to a file that is asked to be opened: that it was, or why it could not be. */
export type FileOpened = { ok: true; value: boolean } | { ok: false; reason: string };

export interface OpenPorts {
  /** The installed apps that a name comes to (Start Menu shortcuts, packaged apps), best first. */
  findApps(query: string, limit: number): Promise<readonly AppMatchRef[]>;
  /**
   * The installed apps that start a program, told by what each starts and not by what it is called, the one whose name also fits best first: the name of the program that a window has ("winword") is no name of an app
   * ("Word"), and `findApps` does not find an app by it. A shortcut that does not tell what it runs (a batch file, a shell with arguments of its own), one that opens a document, a folder or a web app, and, for a program whose
   * app Beekeeper knows by name, one that is not called exactly so are not among them.
   */
  findAppsByProgram(program: string, limit: number): Promise<readonly AppMatchRef[]>;
  /** Starts an app that `findApps` gave. `lastLook` is asked right before it is started and throws to say no. */
  launchApp(app: InstalledAppRef, signal: AbortSignal, lastLook: LastLookRef): Promise<void>;
  /** Opens a file in the program that Windows has for it: only inside the folders of the user, and only while the tools for files are on. */
  openFile(path: string, signal: AbortSignal, beforeHandoff: BeforeHandoff): Promise<FileOpened>;
  /** Opens a web address in the browser of the user. */
  openUrl(url: string): Promise<boolean>;
}
