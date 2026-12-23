/**
 * What is read of the body of a provider's response when it is not an answer to stream: what a server says about an
 * error, and the reply to a connection test. A server is not trusted with how much it says. A body is read up to a limit
 * and given up on after it, so that a server that never stops cannot fill the memory of the program, which is also the
 * memory of the emergency stop.
 */

/** What a server says about an error is only looked at for a few words (the name of a filter): this much is read. */
export const MAX_ERROR_BODY_BYTES = 8 * 1024;

/** The reply to the tiny question of a connection test is a few hundred bytes: nothing near this much is expected. */
export const MAX_REPLY_BODY_BYTES = 64 * 1024;

/** The text of the first `limit` bytes of a body. The rest is not read, and the body is given up on. */
export async function readLimitedText(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<string> {
  if (body === null) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (bytes < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.length > limit - bytes ? value.subarray(0, limit - bytes) : value;
      bytes += part.length;
      text += decoder.decode(part, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
