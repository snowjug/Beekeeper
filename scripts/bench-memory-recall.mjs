#!/usr/bin/env node
// `node scripts/bench-memory-recall.mjs`: how long the recall of the memory (src/main/memory/recall.ts) takes when the memory is as large as
// it may be: 500 memories of 300 characters, and 200 requests. The memories and the requests come from a seeded generator (the seed is printed,
// and --seed replays it). It runs the real source, which TypeScript turns into JavaScript in memory: recall.ts has no runtime import, and this
// stops with a message if that changes. It prints p50, p95 and max of one recall in milliseconds, and the machine they were measured on: the
// numbers are of that machine at that moment, with whatever else it was doing, and say nothing of another.
//
//   node scripts/bench-memory-recall.mjs [--items 500] [--queries 200] [--seed N] [--warmup 20]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch, cpus, loadavg, platform, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = resolve(ROOT, 'src', 'main', 'memory', 'recall.ts');
const TEXT_CHARS = 300;
const KEYS = [
  ['default_browser', 'Edge'],
  ['default_editor', 'Notepad'],
  ['home_city', 'Pune'],
  ['music_player', 'Spotify'],
  ['work_folder', 'Projects'],
];
const USAGE =
  'Usage: node scripts/bench-memory-recall.mjs [--items 500] [--queries 200] [--seed N] [--warmup 20]';

function options(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    process.exit(0);
  }
  const found = {
    items: 500,
    queries: 200,
    warmup: 20,
    seed: Math.floor(Math.random() * 2 ** 31),
  };
  for (let index = 0; index < args.length; index += 2) {
    const name = (args[index] ?? '').replace(/^--/, '');
    const value = Number(args[index + 1]);
    if (!(name in found) || !Number.isInteger(value) || value < 0) {
      console.error(USAGE);
      process.exit(2);
    }
    found[name] = value;
  }
  return found;
}

/** mulberry32: a few lines, and the same seed always gives the same numbers. */
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function loadRecall() {
  const require = createRequire(import.meta.url);
  let typescript;
  try {
    typescript = require('typescript');
  } catch {
    console.error(
      'TypeScript is not installed (npm ci): the benchmark needs it to read recall.ts.',
    );
    process.exit(2);
  }
  const { outputText } = typescript.transpileModule(readFileSync(SOURCE, 'utf8'), {
    compilerOptions: {
      module: typescript.ModuleKind.ESNext,
      target: typescript.ScriptTarget.ES2023,
    },
  });
  if (/^\s*import\s/m.test(outputText)) {
    console.error(
      'recall.ts imports a module at run time: this benchmark runs it alone, so it cannot.',
    );
    process.exit(2);
  }
  const loaded = await import(
    `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
  );
  return loaded.recall;
}

/** Words made of syllables, and a few that are all over the memory (as "browser" and "prefer" are), by how often they are picked. */
function vocabulary(next) {
  const syllables = [
    'ba',
    'ke',
    'li',
    'mo',
    'nu',
    'ra',
    'sti',
    'to',
    've',
    'zu',
    'pla',
    'gre',
    'dro',
    'fin',
  ];
  const words = new Set([
    'browser',
    'prefer',
    'default',
    'folder',
    'music',
    'edge',
    'notepad',
    'home',
    'work',
  ]);
  while (words.size < 3000) {
    const parts = 1 + Math.floor(next() * 3);
    let word = '';
    for (let part = 0; part < parts; part += 1)
      word += syllables[Math.floor(next() * syllables.length)];
    words.add(word + (next() < 0.5 ? '' : syllables[Math.floor(next() * syllables.length)]));
  }
  return [...words];
}

/** An index that favours the first words, as the words of a person's own sentences do. */
const skewed = (next, length) => Math.floor(length * next() ** 3);

function sentence(next, words, chars) {
  let text = '';
  while (text.length < chars) text += `${words[skewed(next, words.length)]} `;
  return text.slice(0, chars).trimEnd().padEnd(chars, 'x');
}

function memories(next, words, count) {
  return Array.from({ length: count }, (_unused, index) => {
    const keyed = next() < 0.15 ? KEYS[Math.floor(next() * KEYS.length)] : undefined;
    return {
      id: `bench-${String(index).padStart(6, '0')}`,
      version: 1,
      kind: keyed === undefined ? 'note' : 'preference',
      text: sentence(next, words, TEXT_CHARS),
      ...(keyed === undefined ? {} : { key: keyed[0], value: keyed[1] }),
      createdAt: 0,
      updatedAt: 0,
    };
  });
}

/** Half of them share words with many memories, a quarter name a key as "open my default browser" does, a quarter match nothing. */
function requests(next, words, count) {
  return Array.from({ length: count }, (_unused, index) => {
    const kind = index % 4;
    if (kind === 3) return `please find zz${index} and qq${index} for the yy${index}`;
    const picked = Array.from(
      { length: 3 + Math.floor(next() * 5) },
      () => words[skewed(next, words.length)],
    );
    if (kind !== 2) return picked.join(' ');
    const [key] = KEYS[Math.floor(next() * KEYS.length)];
    return `open my ${key.replace(/_/g, ' ')} and ${picked.slice(0, 2).join(' ')}`;
  });
}

/** The value at the rank p of the sorted times (the nearest rank). */
function percentile(sorted, p) {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

async function main() {
  const { items: itemCount, queries: queryCount, warmup, seed } = options(process.argv.slice(2));
  const recall = await loadRecall();
  const next = generator(seed);
  const words = vocabulary(next);
  const stored = memories(next, words, itemCount);
  const asked = requests(next, words, queryCount);
  const time = (query) => {
    const cpuBefore = process.cpuUsage();
    const started = performance.now();
    const result = recall(stored, query);
    const ms = performance.now() - started;
    const used = process.cpuUsage(cpuBefore);
    return { ms, cpu: (used.user + used.system) / 1000, given: result.items.length };
  };

  console.log(
    `bench-memory-recall: ${itemCount} memories of ${TEXT_CHARS} characters, ${queryCount} requests, seed ${seed}`,
  );
  const model = cpus()[0]?.model ?? 'unknown processor';
  const load =
    platform() === 'win32'
      ? ''
      : `, load average ${loadavg()
          .map((one) => one.toFixed(2))
          .join(' ')}`;
  console.log(
    `machine: ${platform()} ${release()} (${arch()}), ${cpus().length} x ${model}, node ${process.version}${load}`,
  );
  if (asked.length === 0) return;

  const cold = time(asked[0] ?? '');
  for (let index = 0; index < warmup; index += 1) time(asked[index % asked.length] ?? '');
  const runs = asked.map(time);
  const given = runs.reduce((sum, run) => sum + run.given, 0) / runs.length;
  const row = (label, values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const ms = (value) => `${value.toFixed(2)} ms`;
    return `${label}: p50 ${ms(percentile(sorted, 0.5))}, p95 ${ms(percentile(sorted, 0.95))}, max ${ms(sorted.at(-1) ?? 0)}`;
  };
  console.log(`cold first call: ${cold.ms.toFixed(2)} ms (${cold.cpu.toFixed(2)} ms of processor)`);
  console.log(
    `${row(
      'recall',
      runs.map((run) => run.ms),
    )} (after ${warmup} warm-up calls; ${given.toFixed(1)} memories given per request)`,
  );
  console.log(
    `${row(
      'processor time',
      runs.map((run) => run.cpu),
    )} (what a loaded machine does not add to)`,
  );
}

await main();
