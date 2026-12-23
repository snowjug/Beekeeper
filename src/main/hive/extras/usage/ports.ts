/**
 * What the commands and the file port may ask of the counters of use (ME-05): count an app that was opened, count a folder, and put the choices of a question in the order of use. Nothing here reads
 * what was counted but `arrange`, which only puts what it is given in order. The real one is `UsageCounters` (service.ts); a command that is given none counts nothing and keeps its own order.
 */

/** What the counters need to know of an app. It is said here and not taken from the adapters of this PC, which this layer does not import: an app of the adapters has all of it. */
export interface CountedApp {
  key: string;
  name: string;
  kind: string;
  /** The list of apps left out another of the same name and kind that leads elsewhere. */
  twin?: boolean;
}

export interface UsageService {
  /**
   * What a thing that will be counted takes before it begins (an app is started, a file is opened): a counter is made under the ticket that it was begun under, and a private session that began and
   * ended while it was under way, the switch of learning, or a forget, makes it stale, and it is not counted.
   */
  begin(): number;
  /**
   * An app was opened by the user, or by a task of theirs. `chosenFrom` is what the user had said when the app was one of a few that were offered and they chose it, and `offered` the keys of the apps that the
   * question offered (the app that was chosen among them): the words are kept with the app when they are words of the name of any of them. Never throws and waits for nothing.
   */
  appOpened(
    ticket: number,
    app: CountedApp,
    chosenFrom?: string,
    offered?: readonly string[],
  ): void;
  /** A folder of the user's documents holds a file that was opened or shown. `path` is the whole path of the folder, which is kept only below one of the places of the documents. Never throws. */
  folderUsed(ticket: number, folder: string): void;
  /**
   * The choices of a question that is put to the user, the app that they open most often first: the order of the rest is kept, an app that was opened once is not put before another, and nothing is
   * taken away or chosen. It is for the user's own request only: a step of a task is never given this, for a model must not learn what the user prefers from the order of what comes back.
   */
  arrange<T extends { app: CountedApp }>(choices: readonly T[]): T[];
  /**
   * The choice of a question that the user said to open, for the words of the request, without being asked (ME-07): the choice that names the app that they kept for those words, and only
   * while learning is on and only when that app is among the choices. It reads and writes nothing. For the user's own request only, as `arrange` is: a step of a task is never given this.
   * With the `ticket` that `begin` gave to the request, the choice is given only while no private session, switch or forget has come since: what was kept is asked again right before the app
   * is started, with the same ticket, and a no is the answer of an app that is not kept any more (c-adv 230132 F2).
   */
  preferred<T extends { app: CountedApp }>(
    query: string,
    choices: readonly T[],
    ticket?: number,
  ): T | null;
}
