/** Reads a server-sent-events body, as streamed by the chat-completions endpoints of every provider. */

/** Yields the payload of every `data:` line of a server-sent-events body until `[DONE]`. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const payloadOf = (line: string): string | null =>
    line.startsWith('data:') ? line.slice(5).trim() : null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const payload = payloadOf(buffer.slice(0, end).replace(/\r$/, ''));
        buffer = buffer.slice(end + 1);
        if (payload === '[DONE]') return;
        if (payload) yield payload;
      }
    }
    const rest = payloadOf(buffer.trim());
    if (rest && rest !== '[DONE]') yield rest;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
