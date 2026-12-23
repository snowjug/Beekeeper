// Writes crates/beekeeper-core/generated/*.json from gen/contract.ts. Run from the repository root:
// node native/gen/generate.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
// The command cases read times of day: in one time zone, whatever the machine's.
process.env.TZ = 'UTC';
const { module } = await runnerImport(join(here, 'contract.ts'), {
  configFile: false,
  resolve: { alias: { '@shared': join(here, '..', '..', 'src', 'shared') } },
});
const out = join(here, '..', 'crates', 'beekeeper-core', 'generated');
mkdirSync(out, { recursive: true });
for (const [name, value] of Object.entries(module.default)) {
  // Thousands of cases, one a line.
  const lines = (cases) => `[\n${cases.map((c) => JSON.stringify(c)).join(',\n')}\n]`;
  const text =
    name === 'command-cases'
      ? `{"now":${value.now},"cases":${lines(value.cases)}}`
      : name === 'keeps-cases'
        ? lines(value)
        : name === 'calc-cases'
          ? `{"now":${value.now},"sentences":${lines(value.sentences)},"slots":${lines(value.slots)}}`
          : JSON.stringify(value, null, 2);
  writeFileSync(join(out, `${name}.json`), `${text}\n`);
}
