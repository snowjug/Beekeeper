// The Rust mirror of the structs of sherpa-onnx's C API that speech uses, from its header, so that no layout is typed by
// hand: `node native/gen/sherpa.mjs <path to sherpa-onnx/c-api/c-api.h of the version below>`. The version must be the
// Electron app's (`sherpa-onnx-node` in package.json), whose library the Rust app loads.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '2.0.1';
const ROOTS = [
  'SherpaOnnxOfflineRecognizerConfig',
  'SherpaOnnxOfflineRecognizerResult',
  'SherpaOnnxOfflineTtsConfig',
  'SherpaOnnxGenerationConfig',
  'SherpaOnnxGeneratedAudio',
];
const TYPES = {
  'const char *': '*const c_char',
  'const char *const *': '*const *const c_char',
  'const float *': '*const f32',
  'const int32_t *': '*const i32',
  'float *': '*mut f32',
  float: 'f32',
  int32_t: 'i32',
};
const KEYWORDS = new Set(['type', 'use', 'ref', 'mod', 'loop', 'match', 'move', 'box']);

const header = process.argv[2];
if (!header) throw new Error('usage: node native/gen/sherpa.mjs <c-api.h>');
const source = readFileSync(header, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/[^\n]*/g, '');
const structs = new Map(
  [...source.matchAll(/typedef struct (SherpaOnnx\w+) \{([\s\S]*?)\}\s*\1;/g)].map((m) => [
    m[1],
    m[2],
  ]),
);

/** "SherpaOnnxOfflineTtsConfig" -> "OfflineTtsConfig". */
const rustName = (name) => name.replace(/^SherpaOnnx/, '');

function fields(name) {
  const body = structs.get(name);
  if (body === undefined) throw new Error(`no struct ${name}`);
  return body
    .split(';')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^([\s\S]*?)(\w+)$/);
      if (!match) throw new Error(`cannot read "${line}" of ${name}`);
      const type = match[1].replace(/\s+/g, ' ').trim();
      const rust = structs.has(type) ? rustName(type) : TYPES[type];
      if (!rust) throw new Error(`unknown type "${type}" in ${name}`);
      const field = KEYWORDS.has(match[2]) ? `r#${match[2]}` : match[2];
      return { field, rust, nested: structs.has(type) ? type : null };
    });
}

const done = new Set();
const order = [];
const visit = (name) => {
  if (done.has(name)) return;
  done.add(name);
  for (const { nested } of fields(name)) if (nested) visit(nested);
  order.push(name);
};
ROOTS.forEach(visit);

const out = [
  `//! The structs of sherpa-onnx ${VERSION}'s C API (Apache-2.0, k2-fsa/sherpa-onnx) that speech uses, written by`,
  '//! `native/gen/sherpa.mjs` from its header. Zeroed, every pointer is null and every number 0, which the library reads as',
  '//! its defaults; `Default` is that.',
  '',
  'use std::ffi::c_char;',
  '',
  `pub const VERSION: &str = "${VERSION}";`,
  '',
];
for (const name of order) {
  out.push('#[repr(C)]', '#[derive(Debug, Clone, Copy)]', `pub struct ${rustName(name)} {`);
  for (const { field, rust } of fields(name)) out.push(`    pub ${field}: ${rust},`);
  out.push(
    '}',
    '',
    `impl Default for ${rustName(name)} {`,
    '    fn default() -> Self {',
    '        // SAFETY: pointers, numbers and structs of them, all of which may be zero.',
    '        unsafe { std::mem::zeroed() }',
    '    }',
    '}',
    '',
  );
}

const target = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'crates',
  'beekeeper-speech',
  'src',
  'sherpa_ffi.rs',
);
writeFileSync(target, out.join('\n'));
console.log(`${order.length} structs written to ${target}`);
