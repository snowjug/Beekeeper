/**
 * The platform's WebSocket as the adapter asks for one (LV-02), against a server on this PC that does the handshake by hand:
 * the key goes in a header (a browser's WebSocket cannot set one; Node's can), text goes both ways and a refusal closes it.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { connectRealtimeSocket } from '@main/ai/realtime/socket';

const servers: Server[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

/** A text frame of the server: short, not masked. */
const frame = (text: string): Buffer =>
  Buffer.concat([Buffer.from([0x81, Buffer.byteLength(text)]), Buffer.from(text)]);

/** The text of one short masked frame of the client. */
function unframe(data: Buffer): string {
  const length = (data[1] ?? 0) & 0x7f;
  const mask = data.subarray(2, 6);
  const body = data.subarray(6, 6 + length);
  return Buffer.from(body.map((byte, i) => byte ^ (mask[i % 4] ?? 0))).toString('utf8');
}

async function listen(accept: boolean) {
  const seen: { headers: Record<string, unknown>; received: string[] } = {
    headers: {},
    received: [],
  };
  const server = createServer();
  server.on('upgrade', (request, socket: Socket) => {
    sockets.push(socket);
    seen.headers = request.headers;
    if (!accept) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    const answer = createHash('sha1')
      .update(`${String(request.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${answer}\r\n\r\n`,
    );
    socket.write(frame('{"type":"session.created"}'));
    socket.on('data', (data: Buffer) => seen.received.push(unframe(data)));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { seen, url: `ws://127.0.0.1:${port}/realtime?model=m` };
}

describe('the socket of a live conversation', () => {
  it('sends its headers, and text goes both ways', async () => {
    const { seen, url } = await listen(true);
    const socket = connectRealtimeSocket(url, { 'api-key': 'k-1' });
    const got: unknown[] = [];
    await new Promise<void>((done) => {
      socket.onOpen(() => undefined);
      socket.onMessage((data) => {
        got.push(data);
        done();
      });
    });
    expect(seen.headers['api-key']).toBe('k-1');
    expect(got).toEqual(['{"type":"session.created"}']);
    socket.send('{"type":"x"}');
    await expect.poll(() => seen.received).toEqual(['{"type":"x"}']);
    expect(socket.bufferedAmount).toBe(0);
    socket.close();
  });

  it('closes when the server refuses it', async () => {
    const { url } = await listen(false);
    const socket = connectRealtimeSocket(url, {});
    const ends: string[] = [];
    await new Promise<void>((done) => {
      socket.onError(() => ends.push('error'));
      socket.onClose(() => {
        ends.push('close');
        done();
      });
    });
    expect(ends).toContain('close');
  });
});
