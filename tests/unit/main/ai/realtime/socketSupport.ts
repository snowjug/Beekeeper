/** A socket of the Realtime protocol that says what the test tells it to, and keeps what it was sent. */
import type { RealtimeSocket } from '@main/ai/realtime/openai';

export type Json = Record<string, unknown>;

export class FakeSocket implements RealtimeSocket {
  readonly sent: Json[] = [];
  closed = 0;
  bufferedAmount = 0;
  private message: (data: unknown) => void = () => undefined;
  private gone: () => void = () => undefined;
  private failed: () => void = () => undefined;

  send(data: string): void {
    if (this.closed > 0) throw new Error('the socket is closed');
    this.sent.push(JSON.parse(data) as Json);
  }
  close(): void {
    this.closed += 1;
  }
  onOpen(): void {}
  onMessage(listener: (data: unknown) => void): void {
    this.message = listener;
  }
  onClose(listener: () => void): void {
    this.gone = listener;
  }
  onError(listener: () => void): void {
    this.failed = listener;
  }

  server(event: Json): void {
    this.message(JSON.stringify(event));
  }
  raw(data: unknown): void {
    this.message(data);
  }
  drop(): void {
    this.gone();
  }
  fail(): void {
    this.failed();
  }
  types(): unknown[] {
    return this.sent.map((message) => message['type']);
  }
  /** The server takes the session that the client asks for. */
  accept(): void {
    this.server({ type: 'session.created', session: {} });
    this.server({ type: 'session.updated', session: {} });
  }
}

/** Base64 of little-endian 16-bit samples, as the server sends them. */
export function pcm(samples: number[] | Int16Array): string {
  const bytes = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => bytes.writeInt16LE(value, index * 2));
  return bytes.toString('base64');
}

export const created = (id: string): Json => ({
  type: 'response.created',
  response: { id, object: 'realtime.response', status: 'in_progress', output: [] },
});
export const item = (responseId: string, id: string, type = 'message'): Json => ({
  type: 'response.output_item.added',
  response_id: responseId,
  output_index: 0,
  item: { id, object: 'realtime.item', type, status: 'in_progress', role: 'assistant' },
});
export const delta = (
  responseId: string,
  itemId: string,
  samples: number[] | Int16Array,
): Json => ({
  type: 'response.output_audio.delta',
  response_id: responseId,
  item_id: itemId,
  output_index: 0,
  content_index: 0,
  delta: pcm(samples),
});
export const done = (id: string, status = 'completed', extra: Json = {}): Json => ({
  type: 'response.done',
  response: { id, object: 'realtime.response', status, output: [], ...extra },
});
export const problem = (error: Json): Json => ({ type: 'error', event_id: 'event_1', error });

/** Silence of `milliseconds` at 24 kHz. */
export const silence = (milliseconds: number): Int16Array =>
  new Int16Array((milliseconds * 24_000) / 1000);
