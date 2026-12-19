/**
 * What the tools that are not commands need from the outside: files, the mail app and the user. Each is a port, so
 * that the tools are tested with fakes and the real thing is a thin adapter that `app.ts` hands in. Nothing in
 * `src/main/hive` imports an adapter.
 */

export interface FoundFile {
  /** The full path, as the file port can open it again. */
  path: string;
  name: string;
  /** The folder it is in, shown to the user. */
  folder: string;
  /** Epoch milliseconds. */
  modifiedAt: number;
  sizeBytes: number;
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
   * aborted before the file was handed to Windows: after a cancel or the emergency stop nothing is opened.
   */
  open(path: string, signal: AbortSignal): Promise<boolean>;
}

export interface MailDraft {
  to: string;
  subject: string;
  body: string;
}

export interface MailPort {
  /** Opens a draft in the mail app of the user. It never sends. False when no mail app took it. */
  compose(draft: MailDraft): Promise<boolean>;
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
