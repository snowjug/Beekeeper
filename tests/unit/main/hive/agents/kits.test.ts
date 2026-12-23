import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import {
  BEE_FIRST_TOOLS,
  KITS,
  PLANNER_TOOLS,
  QUEEN_ONLY_TOOLS,
  TOOL_KITS,
  kitOfTool,
} from '@shared/hive/agents/kits';
import { createDoctorTools } from '@main/hive/doctor/tools';
import type { ReportStore } from '@main/hive/doctor/ports';
import type { DoctorService } from '@main/hive/doctor/service';
import type { ProjectReader } from '@main/hive/developer/project';
import { createDeveloperTools } from '@main/hive/developer/tools';
import { createDriveTools, type DriveToolsDeps } from '@main/hive/drive/tools';
import { askUserTool } from '@main/hive/tools/askUser';
import { COMMAND_TOOLS } from '@main/hive/tools/commandTools';
import { createFileTools } from '@main/hive/tools/fileTools';
import { createHiveTools } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import type { PageFetcher } from '@main/hive/web/ports';
import { createWebTools } from '@main/hive/web/tools';
import { createPluginTools } from '@main/hive/plugins/tools';
import type { PluginStore } from '@main/hive/plugins/store';

// Deny by default: a bee is given a tool only when a kit has it. A tool that the Queen has and that nobody put in a kit (or in the planner's own, or the Queen's alone) fails here, so
// that whoever adds a tool says which bees may use it.

/** Only what it takes to make the tools: none of the ports is called. */
function everyTool(): string[] {
  const files = createFileTools({
    files: { roots: () => [], find: () => Promise.resolve([]), open: () => Promise.resolve(false) },
    mail: { compose: () => Promise.resolve(false) },
  });
  const drive = createDriveTools({
    desktop: {} as DriveToolsDeps['desktop'],
    windows: {} as NonNullable<DriveToolsDeps['windows']>,
    screenText: {} as DriveToolsDeps['screenText'],
    ui: { reader: {} as NonNullable<DriveToolsDeps['ui']>['reader'] },
    sleep: () => Promise.resolve(),
  });
  // The families that the app hands to the Queen: what the tools of this PC, the PC doctor and the project folder bring.
  const doctor = createDoctorTools({
    service: {} as DoctorService,
    enabled: () => true,
    reports: {} as ReportStore,
  });
  const web = createWebTools({ fetcher: {} as PageFetcher, enabled: () => true });
  const developer = createDeveloperTools({
    reader: {} as ProjectReader,
    enabled: () => true,
    folder: () => '',
    hide: () => true,
    permitted: () => true,
    editable: () => true,
    readOnly: () => false,
  });
  const tools = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => SettingsSchema.parse({}),
  });
  const plugins = createPluginTools({
    store: { approved: () => [] } as unknown as PluginStore,
    fetcher: {} as PageFetcher,
    enabled: () => true,
  });
  return [
    ...COMMAND_TOOLS,
    ...files.tools,
    ...drive.tools,
    askUserTool,
    ...doctor.tools,
    ...web.tools,
    ...developer.tools,
    ...tools.family.tools,
    ...plugins.tools,
  ].map((tool) => tool.name);
}

describe('the tools of the Queen and the kits of the bees', () => {
  it('have every tool in a kit, in the planner’s own or in the Queen’s alone, so that no tool is open to a bee that nobody thought of', () => {
    const unclassed = everyTool().filter(
      (name) =>
        kitOfTool(name) === null &&
        !PLANNER_TOOLS.includes(name) &&
        !QUEEN_ONLY_TOOLS.includes(name),
    );
    expect(unclassed).toEqual([]);
  });

  it('name no tool that does not exist: a kit with a tool that was renamed would give a bee nothing', () => {
    const real = new Set(everyTool());
    for (const kit of TOOL_KITS) {
      for (const tool of KITS[kit].tools) expect(real.has(tool), `${kit}: ${tool}`).toBe(true);
    }
    for (const tool of QUEEN_ONLY_TOOLS) expect(real.has(tool), tool).toBe(true);
  });

  it('leave the planner’s own tools to the planner, and the Queen’s alone to her: no kit has either', () => {
    for (const own of [...PLANNER_TOOLS, ...QUEEN_ONLY_TOOLS]) expect(kitOfTool(own)).toBeNull();
    expect(everyTool().filter((name) => name === 'delegate')).toEqual([]);
    expect(PLANNER_TOOLS.filter((name) => QUEEN_ONLY_TOOLS.includes(name))).toEqual([]);
  });

  it('keep the fix of the PC doctor out of every kit: the bee that finds a fault looks, and the Queen puts the fix to the user', () => {
    expect(kitOfTool('check_pc')).toBe('doctor');
    expect(kitOfTool('apply_fix')).toBeNull();
    expect(QUEEN_ONLY_TOOLS).toContain('apply_fix');
  });

  it('give the reading of a page to a kit, and to the planner only while no bee that is asked for has it', () => {
    expect(kitOfTool('fetch_page')).toBe('web');
    expect(KITS.web.kinds).toEqual(['net.fetch']);
    expect(BEE_FIRST_TOOLS).toEqual([
      'fetch_page',
      'project_list',
      'project_read',
      'project_search',
    ]);
    for (const tool of BEE_FIRST_TOOLS) expect(kitOfTool(tool), tool).not.toBeNull();
    expect(QUEEN_ONLY_TOOLS).not.toContain('fetch_page');
  });
});
