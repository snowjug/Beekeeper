/**
 * Areas whose errors are closed: what the router tells a window of a payload that was refused, and of a handler that threw, is ONE fixed sentence for the whole area, and never the sentence that the
 * validator or the handler made. Those can hold what was sent (a name, a value) or what the handler met (a path, a word of a file), and a window that was taken over would read them. The log has
 * the failure by its kind (`failureForLog`), as for every channel; the window is told the sentence below, and nothing else.
 */
const CLOSED_AREAS: ReadonlyArray<{ readonly prefix: string; readonly message: string }> = [
  { prefix: 'workflows:', message: 'The workflows could not do that.' },
  { prefix: 'learned:', message: 'What Beekeeper learned could not do that.' },
  { prefix: 'palette:', message: 'That did not work.' },
];

/** The sentence that a window is told of a failure on this channel, or null for a channel that tells what went wrong as it always did. */
export function closedMessageFor(channel: string): string | null {
  return CLOSED_AREAS.find((area) => channel.startsWith(area.prefix))?.message ?? null;
}
