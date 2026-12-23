/**
 * A live conversation (LV-02) in the built app, with the microphone of Chromium's fake device and a real-time service of the
 * test on this PC that speaks the OpenAI Realtime protocol over a WebSocket: the session is asked for without tools, the
 * microphone reaches it, its words are shown, and both the button and the bar going away end it.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { expect, launchApp, openAssistant, test } from './fixtures';

const TEXT = 0x1;
const CLOSE = 0x8;
const SAID = 'Hello from the test service.';

/** A text frame of a server (unmasked). */
function frame(text: string): Buffer {
  const body = Buffer.from(text, 'utf8');
  const length =
    body.length < 126
      ? Buffer.from([body.length])
      : Buffer.from([126, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([0x80 | TEXT]), length, body]);
}

/** The first whole frame of a client (masked) at the start of `data`, and what follows it. */
function read(data: Buffer): { opcode: number; payload: Buffer; rest: Buffer } | null {
  if (data.length < 2) return null;
  const opcode = data[0]! & 0x0f;
  let length = data[1]! & 0x7f;
  let start = 2;
  if (length === 126) {
    if (data.length < 4) return null;
    length = data.readUInt16BE(2);
    start = 4;
  } else if (length === 127) {
    if (data.length < 10) return null;
    length = Number(data.readBigUInt64BE(2));
    start = 10;
  }
  if (data.length < start + 4 + length) return null;
  const mask = data.subarray(start, start + 4);
  const payload = Buffer.from(data.subarray(start + 4, start + 4 + length));
  for (let index = 0; index < payload.length; index += 1) payload[index]! ^= mask[index % 4]!;
  return { opcode, payload, rest: data.subarray(start + 4 + length) };
}

interface Conversation {
  session: Record<string, unknown> | null;
  pieces: number;
  closed: boolean;
}

/** One conversation per connection; it answers once it has heard a few pieces of the microphone. */
function converse(socket: Duplex, conversation: Conversation): void {
  const say = (message: Record<string, unknown>): void => {
    socket.write(frame(JSON.stringify(message)));
  };
  const receive = (message: { type?: string; session?: Record<string, unknown> }): void => {
    if (message.type === 'session.update') {
      conversation.session = message.session ?? null;
      say({ type: 'session.updated' });
      return;
    }
    if (message.type !== 'input_audio_buffer.append') return;
    conversation.pieces += 1;
    if (conversation.pieces !== 3) return;
    say({ type: 'response.created', response: { id: 'r1' } });
    // Half a second of silence at 24 kHz.
    const audio = Buffer.alloc(24_000).toString('base64');
    say({ type: 'response.output_audio.delta', response_id: 'r1', item_id: 'i1', delta: audio });
    say({ type: 'response.output_audio_transcript.done', response_id: 'r1', transcript: SAID });
    say({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
  };
  let data: Buffer = Buffer.alloc(0);
  socket.on('data', (part: Buffer) => {
    data = Buffer.concat([data, part]);
    for (let next = read(data); next !== null; next = read(data)) {
      data = next.rest;
      if (next.opcode === CLOSE) {
        socket.end(Buffer.from([0x80 | CLOSE, 0]));
      } else if (next.opcode === TEXT) {
        receive(JSON.parse(next.payload.toString('utf8')) as { type?: string });
      }
    }
  });
  socket.on('close', () => (conversation.closed = true));
  socket.on('error', () => socket.destroy());
  say({ type: 'session.created' });
}

async function startService(): Promise<{
  url: string;
  conversations: Conversation[];
  close: () => void;
}> {
  const conversations: Conversation[] = [];
  const sockets: Duplex[] = [];
  const server = createServer((_request, response) => response.writeHead(404).end());
  server.on('upgrade', (request, socket) => {
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'),
    );
    const conversation: Conversation = { session: null, pieces: 0, closed: false };
    conversations.push(conversation);
    sockets.push(socket);
    converse(socket, conversation);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    conversations,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

test.describe('A live conversation', () => {
  test.setTimeout(120_000);

  test('streams the microphone to a service on this PC, shows its words, and ends with its button or with the bar', async () => {
    const service = await startService();
    const launched = await launchApp({
      settings: {
        voice: {
          ttsEnabled: false,
          earcons: false,
          liveConversation: true,
          liveService: 'test',
          liveModel: 'test-realtime',
        },
        ai: {
          llmProviders: [
            { id: 'test', label: 'Test service', baseUrl: service.url, model: 'test-chat' },
          ],
        },
      },
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    });
    try {
      const page = await openAssistant(launched.app);
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('button', { name: 'Start a voice conversation' }).click();
      await expect(page.getByText(SAID)).toBeVisible({ timeout: 30_000 });
      const [first] = service.conversations;
      expect(first?.session).toMatchObject({ tools: [], tool_choice: 'none' });
      expect(first?.pieces).toBeGreaterThanOrEqual(3);

      await page.getByRole('button', { name: 'End the live conversation' }).click();
      await expect(page.getByText(SAID)).toHaveCount(0);
      await expect.poll(() => first?.closed).toBe(true);

      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('button', { name: 'Start a voice conversation' }).click();
      await expect.poll(() => service.conversations[1]?.pieces ?? 0).toBeGreaterThan(0);
      await launched.app.evaluate(() => {
        const hooks = globalThis as unknown as {
          __beekeeper: { ctx: { assistant: { hide: (reason: string) => void } } };
        };
        hooks.__beekeeper.ctx.assistant.hide('api');
      });
      await expect.poll(() => service.conversations[1]?.closed).toBe(true);

      // Typing ends it: the field is below the words, and a real click reaches it (c-cor 111105 F1).
      await openAssistant(launched.app);
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('button', { name: 'Start a voice conversation' }).click();
      await expect.poll(() => service.conversations[2]?.pieces ?? 0).toBeGreaterThan(0);
      await page.getByRole('textbox', { name: 'Ask Beekeeper' }).click();
      await page.keyboard.type('h');
      await expect.poll(() => service.conversations[2]?.closed).toBe(true);
    } finally {
      await launched.close();
      service.close();
    }
  });
});
