import { describe, expect, it } from 'vitest';
import { GuardianSchema } from '@shared/guardian/policy';
import { limitsOf, roleOf, toolNamesOf, BUILTIN_ROLES } from '@shared/hive/agents/roles';
import { SettingsSchema } from '@shared/settings';
import { allCommands } from '@main/commands';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { createProjectReader } from '@main/hive/developer/project';
import { createDeveloperTools } from '@main/hive/developer/tools';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { createDriveTools } from '@main/hive/drive/tools';
import { createWebTools } from '@main/hive/web/tools';
import { createToolRunner, type StepOutcome } from '@main/hive/tools/executor';
import { COMMAND_TOOLS } from '@main/hive/tools/commandTools';
import { createHiveTools } from '@main/hive/tools/compose';
import { createFileTools } from '@main/hive/tools/fileTools';
import { Toolbox } from '@main/hive/tools/toolbox';
import { createFakeLogger, createFakeServices, NOW } from '../../commands/helpers';
import { FakeApprovals } from '../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../guardian/support';
import { FakeDisk, fakeDrives } from '../developer/support/fakeDisk';
import { setup as doctorSetup } from '../doctor/support';
import { fakeScreenText } from '../drive/fakeScreenText';
import { FakeWindows, SCREEN_BOUNDS, win } from '../drive/fakeWindows';
import { fakeSearchPort } from '../tools/support/fakeSearchPort';

// What a bee may do is what its role says and no more, and what its role says works: every tool that a role is given runs under the limits of the role (the real gate, the real
// runner and the real commands, over a PC that is only a fake), and with every tool of the Queen in the toolbox the gate alone keeps a bee to its role.

const PATH = 'C:\\Users\\me\\Documents\\plan.txt';
const PROJECT = 'C:\\Users\\me\\code\\shop';
const LATER = '2026-11-11T07:30:00';

/** Arguments that a model could give each tool of the commands, one step each. */
const SAMPLES: Readonly<Record<string, unknown>> = {
  calculate: { expression: '15% of 2400' },
  convert_units: { value: 5, from: 'km', to: 'mi' },
  get_time: {},
  get_weather: { place: 'Paris' },
  define_word: { word: 'bee' },
  get_battery: {},
  get_system_info: {},
  daily_briefing: {},
  list_timers: { kind: 'timer' },
  list_notes: {},
  find_files: { query: 'plan' },
  open_app: { name: 'notepad' },
  open_website: { address: 'https://example.com' },
  search_web: { query: 'bees' },
  play_youtube: { query: 'relaxing music' },
  open_windows_settings: { page: 'display' },
  open_file: { path: PATH },
  close_app: { name: 'notepad' },
  start_timer: { seconds: 60, label: 'tea' },
  set_alarm: { at: LATER },
  set_reminder: { text: 'call mum', at: LATER },
  cancel_timers: { kind: 'timer', which: 'all' },
  add_note: { text: 'milk' },
  delete_last_note: {},
  clear_notes: {},
  set_volume: { action: 'set', percent: 40 },
  set_brightness: { action: 'set', percent: 60 },
  set_dark_mode: { mode: 'dark' },
  lock_pc: {},
  power: { action: 'sleep' },
  empty_recycle_bin: {},
  compose_email: { to: 'mum@example.com', subject: 'Hello', body: 'Hi mum' },
  // What the families of the app bring: the tools of this PC, the PC doctor, the reading of a page and of the project folder.
  search_files: { query: 'plan' },
  check_pc: {},
  apply_fix: { fix: 'f1' },
  fetch_page: { url: 'https://example.com/page' },
  project_list: {},
  project_read: { path: 'readme.md' },
  project_search: { text: 'shop' },
  // The screen and its windows, of which the Vision Bee has the looking.
  use_screen: { reason: 'read the dialog' },
  look_at_screen: {},
  read_window: {},
  highlight_control: { control: 'r1.1' },
  wait_for_change: { seconds: 1 },
};

/** The screen tools over a screen with one window, Notepad with a Save button, that nothing on it changes. */
function screenTools() {
  const notepad = win('notepad', 'Untitled - Notepad');
  const clock = { now: 0 };
  return createDriveTools({
    desktop: {
      observe: () =>
        Promise.resolve({
          png: 'one',
          width: 1280,
          height: 720,
          monitor: 'screen',
          monitors: [{ id: 'screen', primary: true }],
          shown: null,
          activeWindow: { title: notepad.title, app: notepad.app },
          bounds: SCREEN_BOUNDS,
        }),
      act: () => Promise.resolve('done'),
      show: () => Promise.resolve(),
      state: () => Promise.resolve('ready'),
      resume: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    },
    windows: new FakeWindows([notepad]),
    screenText: fakeScreenText(),
    ui: {
      reader: {
        read: (target) =>
          Promise.resolve({
            handle: target.id,
            pid: target.pid,
            title: notepad.title,
            app: 'notepad',
            rect: target.bounds,
            controls: [
              {
                id: '7.1',
                name: 'Save',
                kind: 'button',
                rect: { x: 200, y: 300, width: 80, height: 24 },
                enabled: true,
                focused: false,
                state: '',
              },
            ],
            texts: [],
            concealed: '',
            truncated: false,
            failed: false,
            textCut: false,
            unreadable: false,
          }),
      },
      now: () => clock.now,
    },
    sleep: (milliseconds) => {
      clock.now += milliseconds;
      return Promise.resolve();
    },
  });
}

function world() {
  const audit = new AuditLog({ storage: new MemoryAuditStorage(), now: () => NOW.getTime() });
  const approvals = new FakeApprovals();
  approvals.autoAnswer = 'approved';
  const guardian = new Guardian({
    settings: () => GuardianSchema.parse({ autonomy: 'ask', fileAccess: 'allow' }),
    audit,
    stop: new EmergencyStop(),
    approvals,
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const files = createFileTools({
    files: {
      roots: () => ['C:\\Users\\me\\Documents'],
      find: () => Promise.resolve([]),
      open: () => Promise.resolve(true),
    },
    mail: { compose: () => Promise.resolve(true) },
  });
  // The families that the app hands to the Queen, over a PC that is a fake.
  const pc = doctorSetup();
  const doctor = createDoctorTools({ service: pc.service, enabled: () => true });
  const hive = createHiveTools({
    files: fakeSearchPort().port,
    settings: () => SettingsSchema.parse({ tools: { files: true } }),
  });
  const web = createWebTools({
    fetcher: {
      fetch: (url) =>
        Promise.resolve({
          ok: true,
          url,
          status: 200,
          contentType: 'text/plain',
          body: 'A short page.',
          truncated: false,
        }),
    },
    enabled: () => true,
  });
  const disk = new FakeDisk();
  disk.file(`${PROJECT}\\readme.md`, 'The shop.\n');
  const developer = createDeveloperTools({
    reader: createProjectReader({
      disk,
      drives: fakeDrives(),
      protectedRoots: () => [],
      profile: () => 'C:\\Users\\me',
    }),
    enabled: () => true,
    folder: () => PROJECT,
    editable: () => false,
    readOnly: () => false,
    hide: () => true,
    permitted: () => true,
  });
  const screen = screenTools();
  const tools = [
    ...COMMAND_TOOLS,
    ...files.tools,
    ...doctor.tools,
    ...web.tools,
    ...developer.tools,
    ...hive.family.tools,
    ...screen.tools,
  ];
  const services = createFakeServices(allCommands);
  let counter = 0;
  const runnerFor = (toolbox: Toolbox) =>
    createToolRunner({
      toolbox,
      modules: [
        ...allCommands,
        ...files.modules,
        ...doctor.modules,
        ...web.modules,
        ...developer.modules,
        ...hive.family.modules,
        ...screen.modules,
      ],
      services: () => services,
      settings: () => ({
        units: 'metric',
        weatherLocation: { mode: 'auto', city: '' },
        aiConfigured: false,
      }),
      readOnly: () => false,
      turns: () => [],
      logger: createFakeLogger(),
      newId: () => `id-${(counter += 1)}`,
      now: () => NOW,
    });
  const asRole = (id: string) => {
    const role = roleOf(id);
    if (role === undefined) throw new Error(`no role ${id}`);
    const task = guardian.beginTask({
      taskId: `root/${id}-1`,
      actor: id,
      agent: limitsOf(role),
    });
    return { role, task };
  };
  const call = (name: string) => ({
    id: `call-${name}`,
    name,
    arguments: JSON.stringify(SAMPLES[name] ?? {}),
  });
  return { guardian, approvals, tools, runnerFor, asRole, call, audit, pc };
}

describe('the tools that a bee is given', () => {
  const toolful = BUILTIN_ROLES.filter((role) => toolNamesOf(role).length > 0);

  it.each(toolful.map((role) => [role.id] as const))(
    'all work under the limits of the %s: none is refused for being beyond them, and each does its step',
    async (id) => {
      const { tools, runnerFor, asRole, call } = world();
      const { role, task } = asRole(id);
      const names = toolNamesOf(role);
      // The toolbox of the bee is the tools of its role and no others.
      const toolbox = new Toolbox(tools.filter((tool) => names.includes(tool.name)));
      expect([...toolbox.names()].sort()).toEqual([...names].sort());
      const run = runnerFor(toolbox);

      const outcomes: Record<string, StepOutcome['status']> = {};
      for (const name of names) outcomes[name] = (await run(call(name), task)).status;

      // A step that ran and did not work (the fake PC has no Notepad, the fake dictionary knows no word) was let through: it is not one that was refused.
      const ran = Object.entries(outcomes).filter(
        ([, status]) => status === 'done' || status === 'failed',
      );
      expect(Object.fromEntries(ran)).toEqual(outcomes);
      expect(Object.keys(outcomes).sort()).toEqual([...names].sort());
      expect(Object.values(outcomes).filter((status) => status === 'done').length).toBeGreaterThan(
        names.length - 3,
      );
    },
  );

  it('have a sample for each tool of each of their roles, so that this test covers every one', () => {
    for (const role of toolful) {
      for (const name of toolNamesOf(role)) expect(SAMPLES, name).toHaveProperty(name);
    }
  });
});

describe('the limits of a bee, with every tool of the Queen in its toolbox', () => {
  // The list of kinds is the first line of defence and the ceiling the second: a role whose tools are cut by kit asks for no kind that is above its ceiling, so the first is
  // what refuses (the ceiling is for a bee that is given any kind, and is tried in `agentLimits.test.ts`).
  it.each([
    ['worker', 'close_app'],
    ['worker', 'clear_notes'],
    ['worker', 'lock_pc'],
    ['worker', 'get_weather'],
    ['scout', 'open_app'],
    ['scout', 'add_note'],
    ['scout', 'set_volume'],
    ['scout', 'find_files'],
    ['scout', 'search_files'],
    ['scout', 'check_pc'],
    ['worker', 'fetch_page'],
    ['doctor', 'fetch_page'],
    ['memory', 'fetch_page'],
    ['scout', 'get_battery'],
    ['worker', 'check_pc'],
    ['doctor', 'close_app'],
    ['doctor', 'get_system_info'],
    ['doctor', 'get_weather'],
    ['memory', 'check_pc'],
    ['memory', 'calculate'],
    ['memory', 'get_weather'],
    ['worker', 'use_screen'],
    ['scout', 'look_at_screen'],
    ['doctor', 'read_window'],
  ] as const)('keep the %s from %s alone: not allowed, and nobody is asked', async (id, tool) => {
    const { tools, runnerFor, asRole, call, approvals, audit } = world();
    const { task } = asRole(id);
    const run = runnerFor(new Toolbox(tools));

    const outcome = await run(call(tool), task);

    expect(outcome.status).toBe('denied');
    expect(approvals.asked).toHaveLength(0);
    expect(JSON.stringify(audit.recent(20))).toContain('not-for-this-agent');
  });

  it('keep the Vision Bee from clicking and typing on what it saw even if the tools were in its hands: the gate holds it to looking', async () => {
    const { tools, runnerFor, asRole, call, approvals, audit } = world();
    const { task } = asRole('vision');
    const run = runnerFor(new Toolbox(tools));
    expect((await run(call('use_screen'), task)).status).toBe('done');
    expect((await run(call('look_at_screen'), task)).status).toBe('done');
    const asked = approvals.asked.length;

    for (const [name, args] of [
      ['click', { x: 0.2, y: 0.4, what: 'the Save button' }],
      ['type_text', { text: 'hello' }],
    ] as const) {
      const outcome = await run({ id: name, name, arguments: JSON.stringify(args) }, task);
      expect(outcome.status, name).toBe('denied');
    }
    expect(approvals.asked).toHaveLength(asked);
    expect(JSON.stringify(audit.recent(20))).toContain('not-for-this-agent');
  });

  it('let the Queen, who has no limits but the policy’s, do each of those steps', async () => {
    const { tools, runnerFor, guardian, call } = world();
    const run = runnerFor(new Toolbox(tools));
    const queen = guardian.beginTask({ taskId: 'root', actor: 'queen' });
    for (const tool of ['close_app', 'clear_notes', 'lock_pc', 'get_weather', 'find_files']) {
      expect((await run(call(tool), queen)).status, tool).toBe('done');
    }
  });

  it('keep the Doctor Bee from the fix that it found even if the tool were in its hands: the offer is the request’s and the gate is the bee’s limits, so nobody is asked and nothing is closed', async () => {
    const { tools, runnerFor, guardian, asRole, call, approvals, audit, pc } = world();
    const run = runnerFor(new Toolbox(tools));
    const queen = guardian.beginTask({ taskId: 'root', actor: 'queen' });
    expect((await run(call('check_pc'), queen)).status).toBe('done');
    expect(approvals.asked).toHaveLength(1);

    const { task } = asRole('doctor');
    const outcome = await run(call('apply_fix'), task);

    expect(outcome.status).toBe('denied');
    expect(approvals.asked).toHaveLength(1);
    expect(pc.world.closes).toEqual([]);
    expect(JSON.stringify(audit.recent(20))).toContain('not-for-this-agent');
    // The offer stood all the while: the Queen, asked about it, takes it up.
    expect((await run(call('apply_fix'), queen)).status).toBe('done');
    expect(approvals.asked).toHaveLength(2);
    expect(pc.world.closes).toHaveLength(1);
  });
});
