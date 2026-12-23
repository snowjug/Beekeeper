/**
 * AG-17: where `app.ts` puts the plug-ins: the folder and the pins in the data of the app, the family in the Queen's list, the switch, and the pins written at the end of the session.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const app = readFileSync(
  join(resolve(__dirname, '..', '..', '..', '..', '..'), 'src/main/app.ts'),
  'utf8',
).replace(/\s+/g, ' ');

describe('app.ts', () => {
  it('reads the plug-ins of the data folder of the app, with the pins of its own file, and gives the Queen their tool', () => {
    expect(app).toContain("const pluginsFolder = join(paths.userData, 'plugins');");
    expect(app).toContain('files: createPluginFiles(pluginsFolder),');
    expect(app).toContain("filePath: join(paths.userData, 'plugin-pins.json'),");
    expect(app).toContain('parse: parsePinsFile,');
    expect(app).toContain(
      'families: [hiveTools.family, doctor.family, pageReader, projectFiles, pluginTools],',
    );
    expect(app).toContain('enabled: () => settings.get().ai.agentPlugins,');
    expect(app).toContain('pluginPins.flushSync();');
  });

  it('gives Settings the plug-ins of that folder, with the one native window of the app and the pins written before the page is told', () => {
    expect(app).toContain(
      "registerPluginHandlers({ router, store: pluginStore, folder: pluginsFolder, enabled: () => settings.get().ai.agentPlugins, confirm: (pages) => workflows.confirm(pages, 'settings'), saved: () => pluginPins.flush(),",
    );
  });

  it('reads the folder when plug-ins are switched on, and stops what is under way when they are switched off', () => {
    expect(app).toContain('if (!settings.get().ai.agentPlugins) return; pluginStore.scan()');
    expect(app).toContain(
      'if (next.ai.agentPlugins !== previous.ai.agentPlugins) { if (next.ai.agentPlugins) lookForPlugins(); else pluginStore.stopAll(); }',
    );
  });
});
