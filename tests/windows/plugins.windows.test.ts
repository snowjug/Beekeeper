/**
 * The plug-ins folder (AG-17) on the real file system of Windows: a junction is not a plug-in, and a plugin.json is read as a file only. Every check works in a folder of its own, which it removes.
 * Switched on by `npm run verify:windows`.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPluginFiles } from '@main/hive/plugins/files';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('the plug-ins folder, on the real file system of Windows', () => {
  let root = '';

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-plugins-'));
    mkdirSync(join(root, 'weather'));
    writeFileSync(join(root, 'weather', 'plugin.json'), '{"format":1}');
    mkdirSync(join(root, 'empty'));
    symlinkSync(join(root, 'weather'), join(root, 'jumped'), 'junction');
    mkdirSync(join(root, 'pointed'));
    symlinkSync(join(root, 'weather'), join(root, 'pointed', 'plugin.json'), 'junction');
  });

  afterAll(() => {
    if (root !== '')
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  it('[AG-17] takes the folders that are there for plug-ins, and no junction', async () => {
    expect((await createPluginFiles(root).folders(10)).sort()).toEqual([
      'empty',
      'pointed',
      'weather',
    ]);
  });

  it('[AG-17] reads a plugin.json that is a file, and nothing that is reached through a junction', async () => {
    const files = createPluginFiles(root);

    expect(await files.manifest('weather', 16_384)).toBe('{"format":1}');
    expect(await files.manifest('empty', 16_384)).toBeNull();
    await expect(files.manifest('pointed', 16_384)).rejects.toThrow('not a file');
  });
});
