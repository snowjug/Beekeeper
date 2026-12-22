/**
 * A language-model server of the tests on this PC that speaks the OpenAI-compatible streaming protocol of chat completions:
 * it keeps what it was asked and answers each request with what the test says.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Asked {
  messages: Array<{ role: string; content: string }>;
}

export async function startModel(
  answer: (asked: Asked) => string,
): Promise<{ url: string; asked: string[]; close: () => void }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (part: string) => (body += part));
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(404).end();
        return;
      }
      asked.push(body);
      const content = answer(JSON.parse(body) as Asked);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const choice of [
        { index: 0, delta: { content }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: 'stop' },
      ]) {
        response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
      }
      response.end('data: [DONE]\n\n');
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
