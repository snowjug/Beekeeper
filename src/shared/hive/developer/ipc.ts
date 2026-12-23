/** What choosing the project folder of agents (Settings > AI) came to, as the page is told it. */
export type ProjectFolderChoice =
  { state: 'chosen' } | { state: 'cancelled' } | { state: 'refused'; message: string };
