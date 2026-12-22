/**
 * What the tool that reads a web page needs of the connection, as a port: the real one makes the connection (`src/main/net/pageFetch.ts`), the tests' one is a few lines of fake. Nothing in
 * `src/main/hive` opens a socket: it asks the port, after the gate has allowed it.
 */

/** Why a page was not read, in a word that the tool puts in words of its own. */
export const PAGE_FAILURES = [
  /** The address is not one that may be read (see `checkPageUrl`). */
  'address',
  /** The name of the site could not be turned into an address. */
  'dns',
  /** The name of the site leads to an address of this PC or of a network, which is never connected to. */
  'private-address',
  /** The connection could not be made, or broke. */
  'connect',
  /** The certificate of the site could not be checked. */
  'tls',
  /** The site did not answer in time. */
  'timeout',
  /** The task was stopped. */
  'stopped',
  /** The site answered that the page is somewhere else: it is told where (`moved`), and nothing is followed. */
  'moved',
  /** The site answered with a status that is not a page (not found, not allowed, a failure). */
  'status',
  /** The page is not text (a picture, a PDF, a program). */
  'type',
  /** The page is packed in a way that is not read. */
  'encoding',
] as const;
export type PageFailure = (typeof PAGE_FAILURES)[number];

export type PageFetchResult =
  | {
      ok: true;
      /** The address that was read, as it was sent. */
      url: string;
      status: number;
      /** What the site said that it is: `text/html`, with no parameters. */
      contentType: string;
      /** The page as text, decoded: not yet made into the words of it (see `htmlToText`). */
      body: string;
      /** The page was longer than what is read of one, and the rest was not. */
      truncated: boolean;
    }
  | {
      ok: false;
      reason: PageFailure;
      /** The status that the site answered, for `status` and `moved`. */
      status?: number;
      /** Where the site said that the page is, as an address that may be read in its turn: for `moved`, when it is one. */
      moved?: string;
    };

export interface PageFetcher {
  /** Reads the page at an address that was checked by `checkPageUrl`. Never throws. */
  fetch(url: string, signal: AbortSignal): Promise<PageFetchResult>;
}
