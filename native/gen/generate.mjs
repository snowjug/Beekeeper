// Writes crates/beekeeper-core/generated/*.json from gen/contract.ts. Run from the repository root:
// node native/gen/generate.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const { module } = await runnerImport(join(here, 'contract.ts'), {
  configFile: false,
  resolve: { alias: { '@shared': join(here, '..', '..', 'src', 'shared') } },
});
const out = join(here, '..', 'crates', 'beekeeper-core', 'generated');
mkdirSync(out, { recursive: true });
for (const [name, value] of Object.entries(module.default)) {
  writeFileSync(join(out, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
}
