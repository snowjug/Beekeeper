/**
 * The adapter of the OpenAI Realtime protocol (LV-02), against a socket that says what the test tells it to. The server's
 * events are written as the reference of the protocol writes them; nothing here has met a real service.
 */
import { describe, expect, it } from 'vitest';
import type { Logger } from '@shared/logger';
import {
  createOpenAiRealtimeProvider,
  LIVE_INSTRUCTIONS,
  MAX_IGNORED_ERRORS,
  MAX_MESSAGE_CHARS,
  MAX_SOCKET_BUFFER_BYTES,
  OPEN_TIMEOUT_MS,
  type RealtimeSocket,
} from '@main/ai/realtime/openai';
import { createRealtimeSession, type RealtimeSessionEvent } from '@main/ai/realtime/session';
import {
  DEFAULT_AUDIO_FORMAT,
  type RealtimeConnection,
  type RealtimeEvent,
} from '@main/ai/realtime/types';
import { FakeClock, LEAK, settle } from './support';

type Json = Record<string, unknown>;

class FakeSocket implements RealtimeSocket {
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
}

function world(options: { local?: boolean } = {}) {
  const clock = new FakeClock();
  const sockets: FakeSocket[] = [];
  const connects: Array<{ url: string; headers: Readonly<Record<string, string>> }> = [];
  const log: unknown[][] = [];
  const record = (...args: unknown[]): void => {
    log.push(args);
  };
  const logger: Logger = { debug: record, info: record, warn: record, error: record };
  const provider = createOpenAiRealtimeProvider(
    {
      url: 'wss://api.example.com/v1/realtime?model=gpt-realtime',
      headers: { Authorization: 'Bearer secret-key-123' },
      local: options.local ?? false,
    },
    {
      connect: (url, headers) => {
        connects.push({ url, headers });
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      clock,
      logger,
    },
  );
  const socket = (): FakeSocket => {
    const last = sockets.at(-1);
    if (last === undefined) throw new Error('nothing connected');
    return last;
  };
  return { clock, provider, sockets, socket, connects, log };
}

async function opened(options: { local?: boolean } = {}) {
  const w = world(options);
  const pending = w.provider.open({ format: DEFAULT_AUDIO_FORMAT }, new AbortController().signal);
  w.socket().server({ type: 'session.created', session: {} });
  w.socket().server({ type: 'session.updated', session: {} });
  const connection = await pending;
  const events: RealtimeEvent[] = [];
  connection.onEvent((event) => events.push(event));
  return { ...w, connection, events };
}

/** Base64 of little-endian 16-bit samples, as the server sends them. */
function pcm(samples: number[] | Int16Array): string {
  const bytes = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => bytes.writeInt16LE(value, index * 2));
  return bytes.toString('base64');
}

const created = (id: string): Json => ({
  type: 'response.created',
  response: { id, object: 'realtime.response', status: 'in_progress', output: [] },
});
const item = (responseId: string, id: string, type = 'message'): Json => ({
  type: 'response.output_item.added',
  response_id: responseId,
  output_index: 0,
  item: { id, object: 'realtime.item', type, status: 'in_progress', role: 'assistant' },
});
const delta = (responseId: string, itemId: string, samples: number[] | Int16Array): Json => ({
  type: 'response.output_audio.delta',
  response_id: responseId,
  item_id: itemId,
  output_index: 0,
  content_index: 0,
  delta: pcm(samples),
});
const done = (id: string, status = 'completed', extra: Json = {}): Json => ({
  type: 'response.done',
  response: { id, object: 'realtime.response', status, output: [], ...extra },
});
const problem = (error: Json): Json => ({ type: 'error', event_id: 'event_1', error });

const ms = (milliseconds: number): Int16Array => new Int16Array((milliseconds * 24_000) / 1000);

const audioEvents = (events: RealtimeEvent[]) =>
  events.filter(
    (event): event is Extract<RealtimeEvent, { type: 'audio' }> => event.type === 'audio',
  );

describe('opening a connection of the protocol', () => {
  it('asks for the session that it wants once the server says that there is one, and waits for the answer', async () => {
    const w = world();
    let settled = false;
    const pending = w.provider
      .open({ format: DEFAULT_AUDIO_FORMAT }, new AbortController().signal)
      .finally(() => (settled = true));
    expect(w.connects).toEqual([
      {
        url: 'wss://api.example.com/v1/realtime?model=gpt-realtime',
        headers: { Authorization: 'Bearer secret-key-123' },
      },
    ]);
    expect(w.socket().sent).toEqual([]);
    // Nothing that was not asked for opens it.
    w.socket().server({ type: 'session.updated', session: {} });
    await settle();
    expect(settled).toBe(false);
    w.socket().server({ type: 'session.created', session: {} });
    expect(w.socket().sent).toEqual([
      {
        type: 'session.update',
        event_id: 'bk-session',
        session: {
          type: 'realtime',
          instructions: LIVE_INSTRUCTIONS,
          output_modalities: ['audio'],
          max_output_tokens: 4096,
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: 24_000 },
              turn_detection: {
                type: 'server_vad',
                create_response: true,
                interrupt_response: true,
              },
            },
            output: { format: { type: 'audio/pcm', rate: 24_000 } },
          },
          tools: [],
          tool_choice: 'none',
        },
      },
    ]);
    await settle();
    expect(settled).toBe(false);
    // A second created must not configure the session twice.
    w.socket().server({ type: 'session.created', session: {} });
    expect(w.socket().sent).toHaveLength(1);
    w.socket().server({ type: 'session.updated', session: {} });
    const connection = await pending;
    expect(connection.format).toEqual(DEFAULT_AUDIO_FORMAT);
    expect(w.socket().closed).toBe(0);
  });

  it('asks for no tool and says that it can do nothing on the PC', () => {
    expect(LIVE_INSTRUCTIONS).toMatch(/cannot see the screen/i);
    expect(LIVE_INSTRUCTIONS).toMatch(/or do anything on the PC/i);
  });

  it.each([
    [{ type: 'invalid_request_error', code: 'invalid_api_key' }, 'auth'],
    [{ type: 'authentication_error' }, 'auth'],
    [{ type: 'invalid_request_error', code: 'insufficient_quota' }, 'policy'],
    [{ type: 'invalid_request_error', code: 'model_not_found' }, 'protocol'],
    [{ type: 'invalid_request_error', event_id: 'bk-session' }, 'protocol'],
  ])('fails to open on an error %j as %s', async (error, kind) => {
    const w = world();
    const pending = w.provider.open({ format: DEFAULT_AUDIO_FORMAT }, new AbortController().signal);
    w.socket().server({ type: 'session.created', session: {} });
    w.socket().server(problem({ ...error, message: `no ${LEAK}` }));
    await expect(pending).rejects.toMatchObject({ kind });
    expect(w.socket().closed).toBe(1);
    expect(JSON.stringify(w.log)).not.toContain(LEAK);
  });

  it('fails as a network failure when the socket fails, closes, or never answers', async () => {
    for (const end of [
      (socket: FakeSocket) => socket.fail(),
      (socket: FakeSocket) => socket.drop(),
    ]) {
      const w = world();
      const pending = w.provider.open(
        { format: DEFAULT_AUDIO_FORMAT },
        new AbortController().signal,
      );
      end(w.socket());
      await expect(pending).rejects.toMatchObject({ kind: 'network' });
      expect(w.socket().closed).toBe(1);
    }
    const w = world();
    const pending = w.provider.open({ format: DEFAULT_AUDIO_FORMAT }, new AbortController().signal);
    w.socket().server({ type: 'session.created', session: {} });
    w.clock.advance(OPEN_TIMEOUT_MS);
    await expect(pending).rejects.toMatchObject({ kind: 'network' });
    expect(w.socket().closed).toBe(1);
  });

  it('gives up at once when the signal is aborted, and connects nothing when it already was', async () => {
    const w = world();
    const abort = new AbortController();
    const pending = w.provider.open({ format: DEFAULT_AUDIO_FORMAT }, abort.signal);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'network' });
    expect(w.socket().closed).toBe(1);
    // A late answer of the server changes nothing.
    w.socket().server({ type: 'session.created', session: {} });
    expect(w.socket().sent).toEqual([]);

    const later = world();
    await expect(
      later.provider.open({ format: DEFAULT_AUDIO_FORMAT }, abort.signal),
    ).rejects.toMatchObject({ kind: 'network' });
    expect(later.connects).toEqual([]);
  });

  it('fails, and does not hang, when the socket ends before anyone waits, or cannot be written', async () => {
    const early = createOpenAiRealtimeProvider(
      { url: 'wss://x.invalid/v1/realtime', headers: {}, local: false },
      {
        connect: () => {
          const socket = new FakeSocket();
          socket.onClose = (listener) => listener();
          return socket;
        },
        clock: new FakeClock(),
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      },
    );
    await expect(
      early.open({ format: DEFAULT_AUDIO_FORMAT }, new AbortController().signal),
    ).rejects.toMatchObject({ kind: 'network' });

    const w = world();
    const pending = w.provider.open({ format: DEFAULT_AUDIO_FORMAT }, new AbortController().signal);
    w.socket().send = () => {
      throw new Error(LEAK);
    };
    w.socket().server({ type: 'session.created', session: {} });
    await expect(pending).rejects.toMatchObject({ kind: 'network' });
    expect(JSON.stringify(w.log)).not.toContain(LEAK);
  });

  it('fails as a network failure when the socket cannot even be made', async () => {
    const provider = createOpenAiRealtimeProvider(
      { url: 'wss://x.invalid/v1/realtime', headers: {}, local: false },
      {
        connect: () => {
          throw new TypeError(`bad ${LEAK}`);
        },
        clock: new FakeClock(),
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      },
    );
    await expect(
      provider.open({ format: DEFAULT_AUDIO_FORMAT }, new AbortController().signal),
    ).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('what the server says', () => {
  it('begins and ends an answer, gives its audio in order and its words once', async () => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().server(item('resp_1', 'msg_1'));
    w.socket().server(delta('resp_1', 'msg_1', [1, -2, 32_767, -32_768]));
    w.socket().server({
      type: 'response.output_audio_transcript.delta',
      response_id: 'resp_1',
      item_id: 'msg_1',
      delta: 'Hel',
    });
    w.socket().server({
      type: 'response.output_audio_transcript.done',
      response_id: 'resp_1',
      item_id: 'msg_1',
      transcript: 'Hello.',
    });
    w.socket().server(delta('resp_1', 'msg_1', [5]));
    w.socket().server(done('resp_1'));
    expect(w.events).toEqual([
      { type: 'turn', phase: 'started', responseId: 'resp_1' },
      {
        type: 'audio',
        responseId: 'resp_1',
        sequence: 0,
        samples: Int16Array.from([1, -2, 32_767, -32_768]),
        durationMs: 4 / 24,
      },
      { type: 'transcript', speaker: 'model', text: 'Hello.', final: true, untrusted: true },
      {
        type: 'audio',
        responseId: 'resp_1',
        sequence: 1,
        samples: Int16Array.from([5]),
        durationMs: 1 / 24,
      },
      { type: 'turn', phase: 'ended', responseId: 'resp_1' },
    ]);
  });

  it('cuts a long piece of audio into pieces of half a second, in order', async () => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    const long = new Int16Array(24_000 + 100);
    long.forEach((_, index) => (long[index] = index % 1000));
    w.socket().server(delta('resp_1', 'msg_1', long));
    const pieces = audioEvents(w.events);
    expect(pieces.map((piece) => [piece.sequence, piece.samples.length])).toEqual([
      [0, 12_000],
      [1, 12_000],
      [2, 100],
    ]);
    expect(Int16Array.from(pieces.flatMap((piece) => [...piece.samples]))).toEqual(long);
  });

  it('tells nothing of an answer that it did not see begin, or that is over', async () => {
    const w = await opened();
    w.socket().server(delta('resp_x', 'msg_1', [1]));
    w.socket().server(done('resp_x'));
    w.socket().server(created('resp_1'));
    w.socket().server(done('resp_1'));
    w.socket().server(done('resp_1'));
    w.socket().server(delta('resp_1', 'msg_1', [1]));
    w.socket().server(created('resp_1'));
    expect(w.events.map((event) => event.type)).toEqual(['turn', 'turn']);
  });

  it.each(['function_call', 'mcp_call', 'mcp_approval_request'])(
    'tells that a tool was asked for when an item is a %s',
    async (type) => {
      const w = await opened();
      w.socket().server(created('resp_1'));
      w.socket().server(item('resp_1', 'item_1', type));
      expect(w.events.at(-1)).toEqual({ type: 'tool-call' });
    },
  );

  it('tells of a tool that the end of an answer holds, although no item told of it', async () => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().server(done('resp_1', 'completed', { output: [{ type: 'function_call' }] }));
    expect(w.events.at(-1)).toEqual({ type: 'tool-call' });
  });

  it.each([
    [{ type: 'server_error' }, 'network'],
    [{ type: 'invalid_request_error', code: 'rate_limit_exceeded' }, 'network'],
    [{ type: 'invalid_request_error', code: 'insufficient_quota' }, 'policy'],
    [undefined, 'protocol'],
  ])('tells a failed answer with %j as a %s error', async (error, kind) => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().server(done('resp_1', 'failed', { status_details: { type: 'failed', error } }));
    expect(w.events.at(-1)).toEqual({ type: 'error', kind });
  });

  it.each(['cancelled', 'incomplete'])('ends a %s answer as any other', async (status) => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().server(done('resp_1', status));
    expect(w.events.at(-1)).toEqual({ type: 'turn', phase: 'ended', responseId: 'resp_1' });
  });

  it('says that every answer that it remembers was spoken over, newest first, with audio or not', async () => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().server(delta('resp_1', 'msg_1', [1]));
    w.socket().server(done('resp_1'));
    w.socket().server(created('resp_2'));
    w.socket().server({ type: 'input_audio_buffer.speech_started', audio_start_ms: 10 });
    expect(w.events.filter((event) => event.type === 'interrupted')).toEqual([
      { type: 'interrupted', responseId: 'resp_2' },
      { type: 'interrupted', responseId: 'resp_1' },
    ]);
  });

  it('remembers eight answers, and no more', async () => {
    const w = await opened();
    for (let n = 1; n <= 10; n += 1) {
      w.socket().server(created(`resp_${n}`));
      w.socket().server(done(`resp_${n}`));
    }
    w.socket().server({ type: 'input_audio_buffer.speech_started' });
    const cut = w.events.filter((event) => event.type === 'interrupted');
    expect(cut).toHaveLength(8);
    expect(cut.at(-1)).toEqual({ type: 'interrupted', responseId: 'resp_3' });
  });

  it('ignores an error that answers one of its own cuts, and most others', async () => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().server(delta('resp_1', 'msg_1', ms(100)));
    w.connection.truncate('resp_1', 0);
    const id = w.socket().sent.at(-1)?.['event_id'];
    expect(id).toEqual(expect.stringMatching(/^bk-cut-/));
    const before = w.events.length;
    w.socket().server(problem({ type: 'invalid_request_error', event_id: id }));
    for (let n = 0; n < MAX_IGNORED_ERRORS; n += 1) {
      w.socket().server(problem({ type: 'invalid_request_error', message: LEAK }));
    }
    expect(w.events).toHaveLength(before);
    w.socket().server(problem({ type: 'invalid_request_error' }));
    expect(w.events.at(-1)).toEqual({ type: 'error', kind: 'protocol' });
    expect(JSON.stringify(w.log)).not.toContain(LEAK);
  });

  it.each([
    [{ code: 'invalid_api_key' }, 'auth'],
    [{ code: 'session_expired' }, 'network'],
    [{ type: 'permission_error' }, 'auth'],
  ])('tells a fatal error %j at once', async (error, kind) => {
    const w = await opened();
    w.socket().server(problem(error));
    expect(w.events).toEqual([{ type: 'error', kind }]);
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['a JSON that is not an event', '[1,2]'],
    ['an event with no type', '{"a":1}'],
    ['binary data', new Uint8Array(3)],
    ['a message past the cap', `{"type":"x","pad":"${'a'.repeat(MAX_MESSAGE_CHARS)}"}`],
  ])('fails on %s as a protocol error', async (_name, data) => {
    const w = await opened();
    w.socket().raw(data);
    expect(w.events).toEqual([{ type: 'error', kind: 'protocol' }]);
  });

  it('ignores an event that it does not know', async () => {
    const w = await opened();
    w.socket().server({ type: 'rate_limits.updated', rate_limits: [] });
    w.socket().server({ type: 'something.new' });
    expect(w.events).toEqual([]);
  });

  it('cuts the words of an answer to what an event may carry', async () => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().server({
      type: 'response.output_audio_transcript.done',
      response_id: 'resp_1',
      transcript: `${'a'.repeat(3_999)}😀 and the rest`,
    });
    const said = w.events.at(-1);
    expect(said?.type === 'transcript' && said.text).toBe('a'.repeat(3_999));
    const before = w.events.length;
    w.socket().server({
      type: 'response.output_audio_transcript.done',
      response_id: 'resp_1',
      transcript: '',
    });
    expect(w.events).toHaveLength(before);
  });

  it('says once that the server closed the connection, and nothing after', async () => {
    const w = await opened();
    w.socket().drop();
    w.socket().drop();
    w.socket().server(created('resp_1'));
    expect(w.events).toEqual([{ type: 'closed' }]);
    expect(w.connection.sendAudio(ms(100))).toBe(false);
  });

  it('holds what comes before the first listener and gives it in order', async () => {
    const w = world();
    const pending = w.provider.open({ format: DEFAULT_AUDIO_FORMAT }, new AbortController().signal);
    w.socket().server({ type: 'session.created', session: {} });
    w.socket().server({ type: 'session.updated', session: {} });
    const connection: RealtimeConnection = await pending;
    w.socket().server(created('resp_1'));
    w.socket().drop();
    const events: RealtimeEvent[] = [];
    connection.onEvent((event) => events.push(event));
    expect(events.map((event) => event.type)).toEqual(['turn', 'closed']);
  });
});

describe('what is sent', () => {
  it('sends the audio of the microphone as base64, and not while the socket is full', async () => {
    const w = await opened();
    w.socket().sent.length = 0;
    expect(w.connection.sendAudio(Int16Array.from([1, -2]))).toBe(true);
    expect(w.socket().sent).toEqual([{ type: 'input_audio_buffer.append', audio: pcm([1, -2]) }]);
    w.socket().bufferedAmount = MAX_SOCKET_BUFFER_BYTES + 1;
    expect(w.connection.sendAudio(Int16Array.from([3]))).toBe(false);
    w.socket().bufferedAmount = MAX_SOCKET_BUFFER_BYTES;
    expect(w.connection.sendAudio(Int16Array.from([3]))).toBe(true);
    expect(w.socket().sent).toHaveLength(2);
  });

  it('cancels only an answer that is still being made', async () => {
    const w = await opened();
    w.socket().sent.length = 0;
    w.socket().server(created('resp_1'));
    w.connection.cancelResponse('resp_1');
    w.socket().server(done('resp_1', 'cancelled'));
    w.connection.cancelResponse('resp_1');
    w.connection.cancelResponse('resp_9');
    expect(w.socket().sent).toEqual([
      { type: 'response.cancel', response_id: 'resp_1', event_id: 'bk-cut-1' },
    ]);
  });

  it('tells how much of each item was played, as its audio is long', async () => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().server(delta('resp_1', 'msg_a', ms(300)));
    w.socket().server(delta('resp_1', 'msg_a', ms(200)));
    w.socket().server(delta('resp_1', 'msg_b', ms(400)));
    w.socket().server(delta('resp_1', 'msg_c', ms(400)));
    w.socket().sent.length = 0;
    w.connection.truncate('resp_1', 700);
    expect(w.socket().sent).toEqual([
      {
        type: 'conversation.item.truncate',
        item_id: 'msg_b',
        content_index: 0,
        audio_end_ms: 200,
        event_id: 'bk-cut-1',
      },
      {
        type: 'conversation.item.truncate',
        item_id: 'msg_c',
        content_index: 0,
        audio_end_ms: 0,
        event_id: 'bk-cut-2',
      },
    ]);
    w.socket().sent.length = 0;
    w.connection.truncate('resp_1', 5_000);
    w.connection.truncate('resp_9', 0);
    expect(w.socket().sent).toEqual([]);
  });

  it('closes the socket once, and sends and says nothing after', async () => {
    const w = await opened();
    w.socket().server(created('resp_1'));
    w.socket().sent.length = 0;
    w.connection.close('ended');
    w.connection.close('ended');
    expect(w.socket().closed).toBe(1);
    w.socket().server(done('resp_1'));
    w.socket().drop();
    expect(w.connection.sendAudio(ms(100))).toBe(false);
    w.connection.cancelResponse('resp_1');
    w.connection.truncate('resp_1', 0);
    expect(w.socket().sent).toEqual([]);
    expect(w.events.map((event) => event.type)).toEqual(['turn']);
  });
});

describe('a session on the adapter', () => {
  it('plays an answer, is talked over, and goes on to the next one', async () => {
    const w = world();
    const muted: string[] = [];
    const session = createRealtimeSession({
      provider: w.provider,
      allowed: () => ({ consent: true, localOnly: false }),
      clock: w.clock,
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      onInterrupt: (id) => muted.push(id),
    });
    const events: RealtimeSessionEvent[] = [];
    session.onEvent((event) => events.push(event));
    const pending = session.open();
    w.socket().server({ type: 'session.created', session: {} });
    w.socket().server({ type: 'session.updated', session: {} });
    expect(await pending).toEqual({ ok: true, format: DEFAULT_AUDIO_FORMAT });

    w.socket().server(created('resp_1'));
    w.socket().server(item('resp_1', 'msg_1'));
    w.socket().server(delta('resp_1', 'msg_1', ms(400)));
    w.socket().server(delta('resp_1', 'msg_1', ms(400)));
    w.socket().server(done('resp_1'));
    const first = session.takeAudio();
    expect(first?.samples.length).toBe(9_600);
    session.ackPlayed('resp_1', 250);
    w.socket().sent.length = 0;

    // The user speaks while the answer plays: what is queued goes, and the server is told what was heard.
    w.socket().server({ type: 'input_audio_buffer.speech_started' });
    expect(muted).toEqual(['resp_1']);
    expect(session.takeAudio()).toBeNull();
    expect(w.socket().sent).toEqual([
      {
        type: 'conversation.item.truncate',
        item_id: 'msg_1',
        content_index: 0,
        audio_end_ms: 250,
        event_id: 'bk-cut-1',
      },
    ]);
    w.socket().server({
      type: 'error',
      error: { type: 'invalid_request_error', event_id: 'bk-cut-1' },
    });

    w.socket().server(created('resp_2'));
    w.socket().server(delta('resp_2', 'msg_2', ms(100)));
    w.socket().server(done('resp_2'));
    expect(session.takeAudio()?.responseId).toBe('resp_2');
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(session.stats().state).toBe('live');
    session.close();
    expect(w.socket().closed).toBe(1);
  });

  it('is interrupted before any audio came, and hears none of what comes late', async () => {
    const w = world();
    const session = createRealtimeSession({
      provider: w.provider,
      allowed: () => ({ consent: true, localOnly: false }),
      clock: w.clock,
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      onInterrupt: () => undefined,
    });
    const pending = session.open();
    w.socket().server({ type: 'session.created', session: {} });
    w.socket().server({ type: 'session.updated', session: {} });
    await pending;
    w.socket().server(created('resp_1'));
    w.socket().server({ type: 'input_audio_buffer.speech_started' });
    w.socket().server(delta('resp_1', 'msg_1', ms(400)));
    w.socket().server(done('resp_1', 'cancelled'));
    expect(session.takeAudio()).toBeNull();
    expect(session.stats().state).toBe('live');
  });
});
