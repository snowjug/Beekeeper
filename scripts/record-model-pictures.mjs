#!/usr/bin/env node
/**
 * The pictures that a model is sent, for a check on Windows (docs/WINDOWS-VERIFICATION.md, GU-07): a server on this PC that passes each request on to a model server on this PC and writes every
 * picture of the request to a folder. Only the pictures are written: no words, no key and no header.
 *
 *   node scripts/record-model-pictures.mjs --out <folder> [--port 18789] [--to http://127.0.0.1:11434]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const PICTURE = /data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)/g;

/**
 * Writes the pictures of each request to `out` and passes the request on to `to`, which must be a server on this PC: what a model is sent stays on the PC.
 */
export function createRecorder({ out, to, log = () => {} }) {
  const target = new URL(to);
  if (target.protocol !== 'http:' || !LOOPBACK.has(target.hostname)) {
    throw new Error('The model server must be an http server on this PC.');
  }
  mkdirSync(out, { recursive: true });
  let count = 0;
  return createServer((incoming, outgoing) => {
    const chunks = [];
    incoming.on('data', (chunk) => chunks.push(chunk));
    incoming.on('end', () => {
      const body = Buffer.concat(chunks);
      for (const [, kind, data] of body.toString('utf8').matchAll(PICTURE)) {
        count += 1;
        const file = join(out, `picture-${count}.${kind === 'png' ? 'png' : 'jpg'}`);
        writeFileSync(file, Buffer.from(data, 'base64'));
        log(`wrote ${file}`);
      }
      // The host and the port are the server's own, whatever the request line says.
      const onward = request(
        {
          hostname: target.hostname.replace(/^\[|\]$/g, ''),
          port: target.port || 80,
          method: incoming.method,
          path: incoming.url,
          headers: { ...incoming.headers, host: target.host },
        },
        (answer) => {
          outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(outgoing);
        },
      );
      onward.on('error', () => {
        outgoing.writeHead(502);
        outgoing.end();
      });
      onward.end(body);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      port: { type: 'string', default: '18789' },
      to: { type: 'string', default: 'http://127.0.0.1:11434' },
    },
  });
  if (!values.out) {
    console.error(
      'usage: node scripts/record-model-pictures.mjs --out <folder> [--port 18789] [--to http://127.0.0.1:11434]',
    );
    process.exit(1);
  }
  createRecorder({ out: values.out, to: values.to, log: console.log }).listen(
    Number(values.port),
    '127.0.0.1',
    () => console.log(`Listening on http://127.0.0.1:${values.port}, passing to ${values.to}`),
  );
}
