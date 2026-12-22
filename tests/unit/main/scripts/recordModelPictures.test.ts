/**
 * `scripts/record-model-pictures.mjs`, with which the Windows checklist looks at the pictures that a model is sent (GU-07): against a model server of the test on this PC.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createRecorder } from '../../../../scripts/record-model-pictures.mjs';

const folder = mkdtempSync(join(tmpdir(), 'bk-recorder-'));
const servers: Server[] = [];
const listen = async (server: Server): Promise<string> => {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((done) => void server.close(() => done()))),
  );
  rmSync(folder, { recursive: true, force: true });
});

describe('the recorder of the pictures that a model is sent', () => {
  it('writes each picture of a request, and passes the request and the answer on', async () => {
    let got = '';
    const model = await listen(
      createServer((incoming, outgoing) => {
        incoming.on('data', (chunk) => (got += String(chunk)));
        incoming.on('end', () => outgoing.end(`answered ${incoming.url}`));
      }),
    );
    const out = join(folder, 'pictures');
    const recorder = await listen(createRecorder({ out, to: model }));
    const picture = Buffer.from('not really a png, but bytes are bytes');
    const body = JSON.stringify({
      messages: [
        { role: 'user', content: 'what is on my screen' },
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: { url: `data:image/png;base64,${picture.toString('base64')}` },
            },
          ],
        },
      ],
    });
    const answer = await fetch(`${recorder}/v1/chat/completions`, { method: 'POST', body });
    expect(await answer.text()).toBe('answered /v1/chat/completions');
    expect(got).toBe(body);
    expect(readdirSync(out)).toEqual(['picture-1.png']);
    expect(readFileSync(join(out, 'picture-1.png'))).toEqual(picture);
  });

  it.each(['http://example.com', 'https://127.0.0.1:11434', 'http://10.0.0.5:11434'])(
    'passes nothing on to %s, which is no model server of this PC',
    (to) => {
      expect(() => createRecorder({ out: join(folder, 'none'), to })).toThrow('on this PC');
    },
  );
});
