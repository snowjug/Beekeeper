/**
 * A language-model server of the tests on this PC that speaks the OpenAI-compatible streaming protocol of chat completions:
 * it keeps what it was asked and answers each request with what the test says.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Asked {
  messages: Array<{ role: string; content: string }>;
}

/** What the model says: words, or a call of a tool, with no arguments unless they are given. */
export type Said = string | { tool: string; args?: Record<string, unknown> };

export async function startModel(
  answer: (asked: Asked) => Said | Promise<Said>,
): Promise<{ url: string; asked: string[]; close: () => void }> {
  const asked: string[] = [];
  let calls = 0;
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (part: string) => (body += part));
    const reply = (said: Said): void => {
      const delta =
        typeof said === 'string'
          ? { content: said }
          : {
              tool_calls: [
                {
                  index: 0,
                  id: `call-${(calls += 1)}`,
                  type: 'function',
                  function: { name: said.tool, arguments: JSON.stringify(said.args ?? {}) },
                },
              ],
            };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const choice of [
        { index: 0, delta, finish_reason: null },
        { index: 0, delta: {}, finish_reason: typeof said === 'string' ? 'stop' : 'tool_calls' },
      ]) {
        response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
      }
      response.end('data: [DONE]\n\n');
    };
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(404).end();
        return;
      }
      asked.push(body);
      // A test may hold its answer back, to see what is asked meanwhile.
      void Promise.resolve(answer(JSON.parse(body) as Asked)).then(reply);
    });
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    asked,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
