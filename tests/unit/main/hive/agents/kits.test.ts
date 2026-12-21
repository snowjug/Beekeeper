import { describe, expect, it } from 'vitest';
import { PLANNER_TOOLS, TOOL_KITS, KITS, kitOfTool } from '@shared/hive/agents/kits';
import { createDriveTools, type DriveToolsDeps } from '@main/hive/drive/tools';
import { askUserTool } from '@main/hive/tools/askUser';
import { COMMAND_TOOLS } from '@main/hive/tools/commandTools';
import { createFileTools } from '@main/hive/tools/fileTools';

// Deny by default: a bee is given a tool only when a kit has it. A tool that the Queen has and that nobody put in a kit (or in the planner's own) fails here, so that whoever adds
// a tool says which bees may use it.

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
  return [...COMMAND_TOOLS, ...files.tools, ...drive.tools, askUserTool].map((tool) => tool.name);
}

describe('the tools of the Queen and the kits of the bees', () => {
  it('have every tool in a kit or in the planner’s own, so that no tool is open to a bee that nobody thought of', () => {
    const unclassed = everyTool().filter(
      (name) => kitOfTool(name) === null && !PLANNER_TOOLS.includes(name),
    );
    expect(unclassed).toEqual([]);
  });

  it('name no tool that does not exist: a kit with a tool that was renamed would give a bee nothing', () => {
    const real = new Set(everyTool());
    for (const kit of TOOL_KITS) {
      for (const tool of KITS[kit].tools) expect(real.has(tool), `${kit}: ${tool}`).toBe(true);
    }
  });

  it('leave the planner’s own tools to the planner: no kit has ask_user, and no tool of the commands is called delegate', () => {
    for (const own of PLANNER_TOOLS) expect(kitOfTool(own)).toBeNull();
    expect(everyTool().filter((name) => name === 'delegate')).toEqual([]);
  });
});
