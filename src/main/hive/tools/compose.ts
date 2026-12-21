/**
 * The everyday tools of this PC (HiveTools), put together: the services that the commands of the bar use, and the family of tools that the Queen is
 * given. Each feature has its own switch in Settings > Tools (all off), which its service looks at for every call, and which decides whether its
 * tools are offered to a task at all. Nothing here reaches past a port: `app.ts` hands in the ports that touch the PC.
 */
import type { Settings } from '@shared/settings';
import type { ToolsSettings } from '@shared/hive/tools/settings';
import { createFileSearchTools } from './files/tools';
import { createFileToolsService } from './files/service';
import type { ToolFamily } from './family';
import type { FileSearchPort } from './ports';
import type { ToolsServices } from './services';

export interface HiveToolsDeps {
  files: FileSearchPort;
  /** The settings as they are right now: asked at every look, so that a switch takes effect on the very next call. */
  settings: () => Settings;
}

export interface HiveTools {
  /** What the commands of the bar use: `CommandServices.tools`. */
  services: ToolsServices;
  /** What the Queen is given: `QueenDeps.families`. */
  family: ToolFamily;
}

export function createHiveTools(deps: HiveToolsDeps): HiveTools {
  const files = createFileToolsService({
    files: deps.files,
    enabled: () => deps.settings().tools.files,
    fileAccess: () => deps.settings().guardian.fileAccess,
  });
  const fileTools = createFileSearchTools(files);

  // The switch that decides whether a tool is offered: a tool that is on no list is never offered.
  const switchOf = new Map<string, keyof ToolsSettings>(
    fileTools.tools.map((tool): [string, keyof ToolsSettings] => [tool.name, 'files']),
  );

  return {
    services: { files },
    family: {
      id: 'tools',
      tools: [...fileTools.tools],
      modules: [...fileTools.modules],
      visible: (tool) => {
        const feature = switchOf.get(tool.name);
        return feature !== undefined && deps.settings().tools[feature];
      },
    },
  };
}
