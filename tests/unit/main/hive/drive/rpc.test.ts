import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeLogger } from '../../commands/helpers';
import { RpcClient, RpcError } from '@main/hive/drive/rpc';
import { FakeSidecar } from './fakeSidecar';

function setup(options: { timeoutMs?: number; maxLineChars?: number } = {}) {
  const proc = new FakeSidecar();
  const logger = createFakeLogger();
  const client = new RpcClient(proc, {
    timeoutMs: options.timeoutMs ?? 1000,
    maxLineChars: options.maxLineChars ?? 10_000,
    logger,
  });
  return { proc, client, logger };
}

async function failureOf(promise: Promise<unknown>): Promise<RpcError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RpcError) return error;
    throw error;
  }
  throw new Error('the request did not fail');
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a request', () => {
  it('goes out as one line of JSON-RPC and is answered by the reply with its id, in any order', async () => {
    const { proc, client } = setup();
    const first = client.request('ping', {});
    const second = client.request('tools/call', { name: 'session_status', arguments: {} });
    expect(
      proc.written.every((text) => text.endsWith('\n') && text.indexOf('\n') === text.length - 1),
    ).toBe(true);
    expect(proc.sent()).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'ping', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'session_status', arguments: {} },
      },
    ]);
    proc.reply(2, { state: 'ready' });
    proc.reply(1, {});
    await expect(second).resolves.toEqual({ state: 'ready' });
    await expect(first).resolves.toEqual({});
  });

  it('is told apart from the others even when the program answers in pieces, in bunches and with Windows line ends', async () => {
    const { proc, client } = setup();
    const a = client.request('a');
    const b = client.request('b');
    const c = client.request('c');
    const text = [1, 2, 3].map((id) => JSON.stringify({ jsonrpc: '2.0', id, result: id * 10 }));
    proc.say(text[0]?.slice(0, 15) ?? '');
    proc.say(`${text[0]?.slice(15) ?? ''}\r\n${text[1] ?? ''}\r\n${(text[2] ?? '').slice(0, 5)}`);
    proc.say(`${(text[2] ?? '').slice(5)}\n`);
    await expect(Promise.all([a, b, c])).resolves.toEqual([10, 20, 30]);
  });

  it('ignores what is not a reply to it: blank lines, noise, notifications, requests from the program, unknown ids', async () => {
    const { proc, client, logger } = setup();
    const pending = client.request('a');
    proc.say('\n\n   \n');
    proc.say('this is not json\n');
    proc.say('{"jsonrpc":"2.0","method":"notifications/message","params":{"x":1}}\n');
    proc.say('{"jsonrpc":"2.0","id":99,"method":"roots/list"}\n');
    proc.say('{"jsonrpc":"2.0","id":77,"result":"for nobody"}\n');
    proc.say('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}\n');
    proc.say('[1,2,3]\n');
    proc.reply(1, 'mine');
    await expect(pending).resolves.toBe('mine');
    // What the program wrote is not copied into the log: only that it was not understood.
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('for nobody');
  });

  it('fails with the code, the message and the data of an error reply', async () => {
    const { proc, client } = setup();
    const pending = client.request('tools/call', {});
    proc.fail(1, -32001, 'Action blocked', { state: 'paused' });
    const error = await failureOf(pending);
    expect(error).toMatchObject({
      kind: 'error',
      code: -32001,
      message: 'Action blocked',
      data: { state: 'paused' },
    });
  });

  it('fails when the reply is neither a result nor an error', async () => {
    const { proc, client } = setup();
    const pending = client.request('a');
    proc.sayJson({ jsonrpc: '2.0', id: 1 });
    expect(await failureOf(pending)).toMatchObject({ kind: 'protocol' });
  });
});

describe('a request that gets no answer', () => {
  it('fails after the time it was given, and a late reply changes nothing', async () => {
    const { proc, client } = setup({ timeoutMs: 1000 });
    const pending = client.request('a');
    const failed = failureOf(pending);
    await vi.advanceTimersByTimeAsync(999);
    proc.say('');
    await vi.advanceTimersByTimeAsync(2);
    expect(await failed).toMatchObject({ kind: 'timeout' });
    proc.reply(1, 'too late');
    const next = client.request('b');
    proc.reply(2, 'on time');
    await expect(next).resolves.toBe('on time');
  });

  it('takes the time of the call over the time of the client', async () => {
    const { proc, client } = setup({ timeoutMs: 1000 });
    const pending = client.request('a', undefined, { timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(4000);
    proc.reply(1, 'late but in time');
    await expect(pending).resolves.toBe('late but in time');
  });

  it('fails at once when the signal was aborted already, and writes nothing', async () => {
    const { proc, client } = setup();
    const controller = new AbortController();
    controller.abort();
    expect(await failureOf(client.request('a', {}, { signal: controller.signal }))).toMatchObject({
      kind: 'aborted',
    });
    expect(proc.written).toEqual([]);
  });

  it('fails when the signal is aborted while it waits, and a reply that comes after changes nothing', async () => {
    const { proc, client } = setup();
    const controller = new AbortController();
    const pending = client.request('a', {}, { signal: controller.signal });
    const failed = failureOf(pending);
    controller.abort();
    expect(await failed).toMatchObject({ kind: 'aborted' });
    proc.reply(1, 'late');
    const next = client.request('b');
    proc.reply(2, 'fine');
    await expect(next).resolves.toBe('fine');
  });

  it('lets go of the signal once it is answered, so nothing builds up on a long-lived one', async () => {
    const { proc, client } = setup();
    const controller = new AbortController();
    const added = vi.spyOn(controller.signal, 'addEventListener');
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const pending = client.request('a', {}, { signal: controller.signal });
    proc.reply(1, 'ok');
    await pending;
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledTimes(1);
  });
});

describe('a program that goes away', () => {
  it('fails every request that waits, and every request after it, with the reason', async () => {
    const { proc, client } = setup();
    const a = failureOf(client.request('a'));
    const b = failureOf(client.request('b'));
    proc.exit('exited with code 1');
    expect(await a).toMatchObject({
      kind: 'closed',
      message: expect.stringContaining('code 1') as string,
    });
    expect(await b).toMatchObject({ kind: 'closed' });
    expect(client.closed).toBe(true);
    expect(client.closedReason).toBe('exited with code 1');
    expect(await failureOf(client.request('c'))).toMatchObject({ kind: 'closed' });
  });

  it('fails the request when the pipe cannot be written to', async () => {
    const { proc, client } = setup();
    proc.breakPipe = true;
    expect(await failureOf(client.request('a'))).toMatchObject({ kind: 'closed' });
    expect(client.closed).toBe(true);
  });

  it('ends the program when the client is closed, and fails what waits', async () => {
    const { proc, client } = setup();
    const pending = failureOf(client.request('a'));
    client.close();
    expect(proc.killed).toBe(true);
    expect(await pending).toMatchObject({ kind: 'closed' });
    client.close();
  });

  it('is ended when the program writes a line that is too long for any reply, and says why', async () => {
    const { proc, client } = setup({ maxLineChars: 100 });
    const pending = failureOf(client.request('a'));
    proc.say('x'.repeat(60));
    proc.say('y'.repeat(60));
    expect(await pending).toMatchObject({ kind: 'protocol' });
    expect(proc.killed).toBe(true);
    expect(client.closed).toBe(true);
  });

  it('writes only how much the program wrote to its error output, never what it said, which can name a window or a control', () => {
    const { proc, logger } = setup();
    const text = 'WARN could not click "Divorce papers - Notepad" (Edit, "Priya")\n';
    proc.log(text);
    expect(logger.debug).toHaveBeenCalledWith(
      `DeskDive wrote ${text.length} characters to its error output`,
    );
    expect(JSON.stringify(logger.debug.mock.calls)).not.toMatch(/Divorce|Notepad|Priya|click/);
  });
});

describe('a notification', () => {
  it('goes out without an id, and does nothing once the program is gone', () => {
    const { proc, client } = setup();
    client.notify('notifications/initialized');
    expect(proc.sent()).toEqual([{ jsonrpc: '2.0', method: 'notifications/initialized' }]);
    proc.exit('gone');
    expect(() => client.notify('notifications/initialized')).not.toThrow();
    expect(proc.sent()).toHaveLength(1);
  });
});
