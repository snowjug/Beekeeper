/** Reads a server-sent-events body, as streamed by the chat-completions endpoints of every provider. */
import { AiError, failureMessage } from './errors';

/**
 * The longest line of an answer that is read, in characters. A line is one piece of the answer: a few hundred characters,
 * a few thousand with a long call. The answer as a whole is not limited here, only what is held while waiting for a line
 * to end: a server that never sends a newline would otherwise be kept in memory for as long as it goes on.
 */
export const MAX_SSE_LINE_CHARS = 1_000_000;

/**
 * The longest event of an answer that is read, in characters: the data of its lines, joined. An event is held until its
 * blank line comes, so what the lines of one event add up to is held with them, and it is no more than one line may be:
 * many short lines cannot go past what no single line may hold.
 */
export const MAX_SSE_EVENT_CHARS = MAX_SSE_LINE_CHARS;

const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;
const DONE = '[DONE]';

/** Where the line that starts at `from` ends: at a line feed or a carriage return, or -1 when it has not ended yet. */
function endOfLine(text: string, from: number): number {
  for (let at = from; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === LINE_FEED || code === CARRIAGE_RETURN) return at;
  }
  return -1;
}

/** What a `data` line says, trimmed (a line that is only `data` says nothing), or null when the line is not one. */
const dataOf = (line: string): string | null =>
  line.startsWith('data:') ? line.slice(5).trim() : line === 'data' ? '' : null;

/**
 * Whether a line is a whole JSON object by itself. Nothing can go on after it, so it is not the first line of a frame that is
 * spread over several. Of a line that begins as an object the answer is only found out by trying it, which is why only the lines
 * that begin as an object are tried, and no line of a frame that is under way (see `readSseEvents`).
 */
function isWholeObject(text: string): boolean {
  if (!text.startsWith('{')) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Yields the events of a server-sent-events body until `[DONE]`, each as its data: what its `data` lines say, joined with a
 * line feed (the standard lets one frame be spread over several of them), given at the blank line that ends the event. A line
 * that is not data (a comment, `event`, `id`, `retry`) is not in it, and an event with no data is not given. A line ends with
 * a line feed, a carriage return and a line feed (one line end, also when the two are cut between two pieces of the body), or
 * a carriage return alone. `[DONE]` ends the stream wherever it stands, once what its own event had before it is given. A
 * stream that stops before the blank line of its last event, or before the end of its last line, gives that event all the
 * same (it gave the last line, before events were read): what is under way when the stream ends is the last event. A line
 * longer than `MAX_SSE_LINE_CHARS`, and an event whose data is longer than `MAX_SSE_EVENT_CHARS`, are a failure of the server
 * (`label` is what the message calls it), and the body is given up on.
 *
 * A server that leaves out the blank line between its records is read as they come, as it was before events were read: a line
 * that is a whole JSON object by itself is given at once, and the lines after it are the next event. A line that begins as an
 * object and is not whole is the start of a frame that goes on in the lines after it, and is held for the blank line with them,
 * whatever they are: a hostile event of many lines costs no more than one try, since a line that is tried is either given or
 * begins a frame, and the lines of a frame are not tried.
 * A line that does not begin as an object (a keep-alive, a banner, a JSON that is no object) can be no start of a frame, and is
 * held for the blank line when nothing follows it; but a line that begins an object ends what was held before it, which is
 * given first, in its order, as an event of its own: the records that come after a keep-alive are given as they come, as they
 * are without one, and the blank line that a server of this kind does not send is not waited for. A record that is given at
 * once is not held, so it does not count towards `MAX_SSE_EVENT_CHARS`.
 */
export async function* readSseEvents(
  body: ReadableStream<Uint8Array>,
  label = 'The language model',
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  // What the lines of the event under way said, each followed by a line feed, and how long that comes to joined.
  let held = '';
  let heldChars = 0;
  // The event under way began with a line that begins as an object and is not whole: the lines after it may be the rest of that frame,
  // and are held with it, whatever they are. Without that, what is held is no part of a frame (see `readSseEvents`).
  let frameUnderWay = false;
  // The last line read ended with a carriage return that was the last of what was read: a line feed that comes next is the
  // second half of that line end, and not an empty line, which would end the event.
  let pairOpen = false;
  const failure = (): AiError => new AiError('server', failureMessage('server', label));
  const hold = (said: string): void => {
    heldChars += said.length + (held === '' ? 0 : 1);
    if (heldChars > MAX_SSE_EVENT_CHARS) throw failure();
    held += `${said}\n`;
  };
  const release = (): string | null => {
    const event = held.trim();
    held = '';
    heldChars = 0;
    frameUnderWay = false;
    return event === '' ? null : event;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let from = 0;
      if (pairOpen && buffer !== '') {
        pairOpen = false;
        if (buffer.charCodeAt(0) === LINE_FEED) from = 1;
      }
      for (let end = endOfLine(buffer, from); end >= 0; end = endOfLine(buffer, from)) {
        if (end - from > MAX_SSE_LINE_CHARS) throw failure();
        const line = buffer.slice(from, end);
        from = end + 1;
        if (buffer.charCodeAt(end) === CARRIAGE_RETURN) {
          if (from < buffer.length) {
            if (buffer.charCodeAt(from) === LINE_FEED) from += 1;
          } else pairOpen = true;
        }
        const said = dataOf(line);
        if (line === '' || said === DONE) {
          const event = release();
          if (event !== null) yield event;
          if (said === DONE) return;
        } else if (said !== null) {
          if (!frameUnderWay) {
            // An empty line says nothing at the start of an event. A line that begins as an object is a record, or the start of one:
            // what was held before it is no part of it (a keep-alive, a banner), and is given first, in its order. A whole object needs
            // no blank line to be one, and is given at once; one that is not whole is held, and so are the lines after it.
            if (said === '' && held === '') continue;
            if (said.startsWith('{')) {
              const before = release();
              if (before !== null) yield before;
              if (isWholeObject(said)) {
                yield said;
                continue;
              }
              frameUnderWay = true;
            }
          }
          hold(said);
        }
      }
      buffer = buffer.slice(from);
      if (buffer.length > MAX_SSE_LINE_CHARS) throw failure();
    }
    const rest = dataOf(buffer.trim());
    if (rest !== null && rest !== DONE) hold(rest);
    const last = release();
    if (last !== null) yield last;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/**
 * Yields what every `data` line of a server-sent-events body says, a line at a time, until `[DONE]`: each line is a record
 * of its own, as the standard does not have it, for a reader that takes the lines so (the Azure client). A reader of frames
 * takes the events, as the standard has them (`readSseEvents`), which is what this is made of; the same limits hold.
 */
export async function* readSse(
  body: ReadableStream<Uint8Array>,
  label = 'The language model',
): AsyncGenerator<string> {
  for await (const event of readSseEvents(body, label)) {
    for (const line of event.split('\n')) if (line !== '') yield line;
  }
}
