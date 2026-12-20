/** Reads a server-sent-events body, as streamed by the chat-completions endpoints of every provider. */
import { AiError, failureMessage } from './errors';

/**
 * The longest line of an answer that is read, in characters. A line is one piece of the answer: a few hundred characters,
 * a few thousand with a long call. The answer as a whole is not limited here, only what is held while waiting for a line
 * to end: a server that never sends a newline would otherwise be kept in memory for as long as it goes on.
 */
export const MAX_SSE_LINE_CHARS = 1_000_000;

/** Where a line ends: a line feed or a carriage return, which is also the first half of a pair of the two. */
const LINE_END = /[\r\n]/;

/**
 * Yields the payload of every `data:` line of a server-sent-events body until `[DONE]`. A line ends the way the standard
 * allows, with a line feed, a carriage return and a line feed, or a carriage return alone; when a carriage return and a
 * line feed come together, the second ends an empty line, which says nothing, so a pair that is cut between two pieces
 * of the body is read like any other. A line longer than `MAX_SSE_LINE_CHARS` is a failure of the server (`label` is
 * what the message calls it), and the body is given up on.
 */
export async function* readSse(
  body: ReadableStream<Uint8Array>,
  label = 'The language model',
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const payloadOf = (line: string): string | null =>
    line.startsWith('data:') ? line.slice(5).trim() : null;
  const tooLong = (): AiError => new AiError('server', failureMessage('server', label));
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.search(LINE_END); end >= 0; end = buffer.search(LINE_END)) {
        if (end > MAX_SSE_LINE_CHARS) throw tooLong();
        const payload = payloadOf(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (payload === '[DONE]') return;
        if (payload) yield payload;
      }
      if (buffer.length > MAX_SSE_LINE_CHARS) throw tooLong();
    }
    const rest = payloadOf(buffer.trim());
    if (rest && rest !== '[DONE]') yield rest;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
