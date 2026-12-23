/**
 * What the tools that are not commands need from the outside: files, the mail app and the user. Each is a port, so
 * that the tools are tested with fakes and the real thing is a thin adapter that `app.ts` hands in. Nothing in
 * `src/main/hive` imports an adapter.
 */
import type { BeforeHandoff } from '../../commands/types';
import type { FileQuery } from '@shared/hive/tools/fileQuery';

export interface FoundFile {
  /** The full path, as the file port can open it again. */
  path: string;
  name: string;
  /** The folder it is in, shown to the user. */
  folder: string;
  /** Epoch milliseconds. */
  modifiedAt: number;
  sizeBytes: number;
  /** A search that is for files and folders says which each is; a search for files by name only does not say, and it is a file. */
  kind?: 'file' | 'folder';
}

/**
 * A folder of the user under the name that Windows knows it by. One that was moved elsewhere ("Documents" on D:\Work) keeps that name: the words of a
 * request, the lists and the buttons go by it, whatever its directory is called.
 */
export interface UserFolder {
  name: string;
  path: string;
}

export interface FilePort {
  /**
   * The folders `find` looks in, as full Windows paths: the places the user keeps their documents. They are the
   * adapter's choice and never the model's, and none of them is a place Guardian protects.
   */
  roots(): readonly string[];
  /**
   * Files whose name contains all the words, in those folders, newest first. Never anywhere else.
   */
  find(query: string, limit: number, signal: AbortSignal): Promise<FoundFile[]>;
  /**
   * Opens a file with the app Windows uses for it. False when it could not, when the path is not a file the
   * port may open (it checks the folder and the kind of file again, whatever it was told), or when the signal was
   * aborted before the file was handed to Windows: after a cancel or the emergency stop nothing is opened. When the
   * caller has a last word to say (`beforeHandoff`), it is asked after the port has looked at everything that it looks
   * at, as the last thing before the file is handed over, and a no opens nothing.
   */
  open(path: string, signal: AbortSignal, beforeHandoff?: BeforeHandoff): Promise<boolean>;
}

/** What a search found, and how far it looked. */
export interface FileSearchResult {
  /** Best match first. At most the limit that was asked for. */
  found: FoundFile[];
  /** It stopped before it had looked at everything: too many entries in the folders, or too many matches to rank. */
  truncated: boolean;
  /** The names of the folders that were looked in (none, when the request names a folder that is not one of those). */
  searched: string[];
}

/** The files port with the search of a request in plain words, and a way to show a result where it is. */
export interface FileSearchPort extends FilePort {
  /** The folders of `roots`, each under its name. Without it each goes by the name of its directory. */
  folders?(): readonly UserFolder[];
  /**
   * Files and folders that the request asks for, in the folders `roots` names and nowhere else: never a place that Guardian protects,
   * never one that Windows keeps out of sight, never through a link. A request that asks for nothing (no word, kind, time or size)
   * finds nothing and asks the disk nothing.
   */
  search(query: FileQuery, limit: number, signal: AbortSignal): Promise<FileSearchResult>;
  /**
   * Shows a file or a folder in File Explorer, selected. False when the path is not inside the folders that are searched (it checks
   * the folder, the links and the places that Guardian protects again, whatever it was told), when it is not there, when the
   * signal was aborted before it was shown, or when the caller's last word (`beforeHandoff`, asked as the last thing before it is
   * shown, after everything that was awaited) was no.
   */
  reveal(path: string, signal: AbortSignal, beforeHandoff?: BeforeHandoff): Promise<boolean>;
}

export interface MailDraft {
  to: string;
  subject: string;
  body: string;
}

export interface MailPort {
  /**
   * Opens a draft in the mail app of the user. It never sends. False when no mail app took it, when a stop came (the
   * `signal` was aborted, before or while the caller was asked for the last word: nothing is handed over after that), or
   * when the caller's last word (`beforeHandoff`, asked as the last thing before the draft is handed over) was no.
   */
  compose(draft: MailDraft, signal: AbortSignal, beforeHandoff?: BeforeHandoff): Promise<boolean>;
}

/** What a step hands to Windows, to be opened in the program that the user chose for it. */
export type HandedOver =
  { kind: 'address'; scheme: 'http' | 'https' | 'mailto' } | { kind: 'file'; path: string };

export interface HandlerPort {
  /**
   * The program that Windows starts for it, named as the rules for apps name programs (the file without its folder and
   * ".exe", lower case), or null when that cannot be told: it never guesses, and a program that only hands the thing on
   * to another one is no answer. Never rejects.
   */
  programFor(what: HandedOver): Promise<string | null>;
}

export interface UserQuestions {
  /**
   * Asks the user something in the bar and returns what they typed, or null when they dismissed the question or
   * stopped the task. Never rejects.
   */
  ask(question: string, signal: AbortSignal): Promise<string | null>;
}
