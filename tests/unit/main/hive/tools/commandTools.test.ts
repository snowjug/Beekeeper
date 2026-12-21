import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ACTION_CATALOG, isActionKind, riskRank, type ActionKind } from '@shared/guardian/actions';
import { GateRequestSchema } from '@shared/guardian/policy';
import { SettingsSchema } from '@shared/settings';
import { allCommands } from '@main/commands';
import { KNOWN_SITES } from '@main/commands/apps-web/sites';
import { createHiveTools } from '@main/hive/tools/compose';
import { COMMAND_TOOLS, EXCLUDED_COMMANDS } from '@main/hive/tools/commandTools';
import { kindOfCommand } from '@main/hive/tools/effects';
import { commandToolbox, Toolbox } from '@main/hive/tools/toolbox';
import {
  defineTool,
  describeArgsProblem,
  toolDefinition,
  type HiveTool,
  type ToolPlan,
} from '@main/hive/tools/types';
import { createFakeServices, matchOf, NOW, runContext } from '../../commands/helpers';
import { fakeSearchPort } from './support/fakeSearchPort';

const AT_7_30 = '2026-11-11T07:30:00';
const AT_9_00 = '2026-11-11T09:00:00';

interface Case {
  tool: string;
  args: unknown;
  command: string;
  /** The kind of the step Guardian is asked about, or null when the command asks for confirmation itself. */
  kind: ActionKind | null;
  /** What the command's own parser makes of this sentence: the tool must build the very same slots. */
  phrase?: string;
}

const CASES: readonly Case[] = [
  {
    tool: 'open_app',
    args: { name: 'Notepad' },
    command: 'open-app',
    kind: 'app.open',
    phrase: 'open notepad',
  },
  {
    tool: 'close_app',
    args: { name: 'Notepad' },
    command: 'close-app',
    kind: 'app.close',
    phrase: 'close notepad',
  },
  {
    tool: 'open_website',
    args: { address: 'github.com' },
    command: 'open-website',
    kind: 'app.open',
    phrase: 'open github.com',
  },
  {
    tool: 'search_web',
    args: { query: 'best pizza', engine: 'google' },
    command: 'web-search',
    kind: 'app.open',
    phrase: 'google best pizza',
  },
  {
    tool: 'search_web',
    args: { query: 'weather paris' },
    command: 'web-search',
    kind: 'app.open',
    phrase: 'bing weather paris',
  },
  {
    tool: 'play_youtube',
    args: { query: 'despacito' },
    command: 'youtube',
    kind: 'app.open',
    phrase: 'play despacito on youtube',
  },
  {
    tool: 'open_windows_settings',
    args: { page: 'wifi' },
    command: 'settings-pages',
    kind: 'app.open',
    phrase: 'open wifi settings',
  },
  {
    tool: 'get_weather',
    args: {},
    command: 'weather',
    kind: 'info.query',
    phrase: "what's the weather",
  },
  {
    tool: 'get_weather',
    args: { place: 'Paris', day: 1, question: 'rain' },
    command: 'weather',
    kind: 'info.lookup',
    phrase: 'will it rain in paris tomorrow',
  },
  {
    tool: 'define_word',
    args: { word: 'serendipity' },
    command: 'define',
    kind: 'info.lookup',
    phrase: 'define serendipity',
  },
  {
    tool: 'calculate',
    args: { expression: '15% of 2400' },
    command: 'calculate',
    kind: 'info.query',
    phrase: 'calculate 15% of 2400',
  },
  {
    tool: 'convert_units',
    args: { value: 5, from: 'km', to: 'mi' },
    command: 'convert',
    kind: 'info.query',
    phrase: 'convert 5 km to miles',
  },
  {
    tool: 'get_time',
    args: {},
    command: 'datetime',
    kind: 'info.query',
    phrase: 'what time is it',
  },
  {
    tool: 'get_battery',
    args: {},
    command: 'battery',
    kind: 'system.info',
    phrase: 'battery level',
  },
  {
    tool: 'get_battery',
    args: { focus: 'charging' },
    command: 'battery',
    kind: 'system.info',
    phrase: 'is my laptop charging',
  },
  {
    tool: 'get_system_info',
    args: { focus: 'ram' },
    command: 'system-info',
    kind: 'system.info',
    phrase: 'how much ram do i have',
  },
  {
    tool: 'daily_briefing',
    args: {},
    command: 'briefing',
    kind: 'info.query',
    phrase: 'daily briefing',
  },
  {
    tool: 'start_timer',
    args: { seconds: 300, label: 'tea' },
    command: 'timer',
    kind: 'timer.set',
    phrase: 'set a 5 minute timer for tea',
  },
  {
    tool: 'set_alarm',
    args: { at: AT_7_30 },
    command: 'alarm',
    kind: 'timer.set',
    phrase: 'set an alarm for 7:30 am',
  },
  {
    tool: 'set_reminder',
    args: { text: 'call mom', at: AT_9_00 },
    command: 'reminder',
    kind: 'timer.set',
    phrase: 'remind me to call mom tomorrow at 9 am',
  },
  {
    tool: 'list_timers',
    args: { kind: 'timer' },
    command: 'timer',
    kind: 'info.query',
    phrase: 'show my timers',
  },
  {
    tool: 'list_timers',
    args: { kind: 'alarm' },
    command: 'alarm',
    kind: 'info.query',
    phrase: 'show my alarms',
  },
  {
    tool: 'list_timers',
    args: { kind: 'reminder' },
    command: 'reminder',
    kind: 'info.query',
    phrase: 'show my reminders',
  },
  {
    tool: 'cancel_timers',
    args: { kind: 'timer', which: 'all' },
    command: 'timer',
    kind: 'timer.set',
    phrase: 'cancel all timers',
  },
  {
    tool: 'cancel_timers',
    args: { kind: 'alarm', which: 'latest' },
    command: 'alarm',
    kind: 'timer.set',
    phrase: 'cancel my alarm',
  },
  {
    tool: 'add_note',
    args: { text: 'buy milk' },
    command: 'notes',
    kind: 'note.write',
    phrase: 'take a note buy milk',
  },
  { tool: 'list_notes', args: {}, command: 'notes', kind: 'info.query', phrase: 'show my notes' },
  {
    tool: 'delete_last_note',
    args: {},
    command: 'notes',
    kind: 'note.delete',
    phrase: 'delete my last note',
  },
  {
    tool: 'clear_notes',
    args: {},
    command: 'notes',
    kind: 'note.clear',
    phrase: 'confirm delete all notes',
  },
  {
    tool: 'set_volume',
    args: { action: 'set', percent: 40 },
    command: 'volume',
    kind: 'system.volume',
    phrase: 'set volume to 40%',
  },
  {
    tool: 'set_volume',
    args: { action: 'up' },
    command: 'volume',
    kind: 'system.volume',
    phrase: 'volume up',
  },
  {
    tool: 'set_volume',
    args: { action: 'mute' },
    command: 'volume',
    kind: 'system.volume',
    phrase: 'mute',
  },
  {
    tool: 'set_volume',
    args: { action: 'get' },
    command: 'volume',
    kind: 'system.info',
    phrase: "what's the volume",
  },
  {
    tool: 'set_brightness',
    args: { action: 'down', amount: 20 },
    command: 'brightness',
    kind: 'system.brightness',
    phrase: 'decrease brightness by 20',
  },
  {
    tool: 'set_dark_mode',
    args: { mode: 'dark' },
    command: 'dark-mode',
    kind: 'system.theme',
    phrase: 'turn on dark mode',
  },
  { tool: 'lock_pc', args: {}, command: 'lock', kind: 'power.lock', phrase: 'lock my pc' },
  {
    tool: 'power',
    args: { action: 'sleep' },
    command: 'power',
    kind: null,
    phrase: 'put my pc to sleep',
  },
  {
    tool: 'power',
    args: { action: 'restart' },
    command: 'power',
    kind: null,
    phrase: 'restart my pc',
  },
  {
    tool: 'power',
    args: { action: 'shutdown' },
    command: 'power',
    kind: null,
    phrase: 'shut down my pc',
  },
  {
    tool: 'empty_recycle_bin',
    args: {},
    command: 'recycle-bin',
    kind: null,
    phrase: 'empty the recycle bin',
  },
];

const toolNamed = (name: string): HiveTool => {
  const tool = COMMAND_TOOLS.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  return tool;
};

const commandNamed = (id: string) => {
  const module = allCommands.find((candidate) => candidate.id === id);
  if (module === undefined) throw new Error(`no command ${id}`);
  return module;
};

function planOf(testCase: Case): Extract<ToolPlan, { ok: true }> {
  const tool = toolNamed(testCase.tool);
  const args: unknown = tool.args.parse(testCase.args);
  const planned = tool.plan(args, { now: NOW });
  if (!planned.ok) throw new Error(`${testCase.tool}: ${planned.message}`);
  return planned;
}

const label = (testCase: Case): string => `${testCase.tool} ${JSON.stringify(testCase.args)}`;

describe('every command is a tool or has a reason not to be', () => {
  it('covers all the commands, each one once, and no command that does not exist', () => {
    const covered = new Set(CASES.map((testCase) => testCase.command));
    const excluded = new Set(Object.keys(EXCLUDED_COMMANDS));
    const everything = new Set(allCommands.map((module) => module.id));

    for (const id of everything) {
      expect(
        covered.has(id) !== excluded.has(id),
        `${id} is a tool or excluded, not both and not neither`,
      ).toBe(true);
    }
    for (const id of [...covered, ...excluded]) expect(everything.has(id), id).toBe(true);
    expect(everything.size).toBe(allCommands.length);
    expect(covered.size + excluded.size).toBe(everything.size);
  });

  it('says why each excluded command is not a tool', () => {
    for (const [id, reason] of Object.entries(EXCLUDED_COMMANDS)) {
      expect(reason.length, id).toBeGreaterThan(30);
    }
    expect(Object.keys(EXCLUDED_COMMANDS)).toContain('stop');
  });

  it('keeps the whole-screen screenshot out of the tools: it takes a picture of programs that are never touched', () => {
    expect(COMMAND_TOOLS.map((tool) => tool.name)).not.toContain('take_screenshot');
    expect(Object.keys(EXCLUDED_COMMANDS)).toContain('screenshot');
    expect(EXCLUDED_COMMANDS['screenshot']).toContain('never touched');
    // No tool may ask for a picture of the screen on its own: that is for the screen tools, which look at which
    // windows are in the picture first.
    expect(CASES.filter((testCase) => testCase.kind === 'screen.capture')).toEqual([]);
  });

  it('does not say that a task sorts or renames files with tools that are not there: it says that none does yet', () => {
    // No tool of a model changes the files of the user yet: when one is made, the reason of its command is its name, as the reason of search-files is, and this is where to say so.
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [] }).port,
      settings: () => SettingsSchema.parse({}),
    });
    const names = [...COMMAND_TOOLS, ...hive.family.tools].map((tool) => tool.name);
    expect(names.filter((name) => /organi[sz]e|rename|sort|file_plan/.test(name))).toEqual([]);
    for (const id of ['organize-files', 'rename-files']) {
      const reason = EXCLUDED_COMMANDS[id] ?? '';
      expect(reason, id).toContain('A task cannot');
      expect(reason, id).toContain('yet');
      expect(reason, id).not.toContain('with its own tools');
    }
  });

  it('has a case for every tool, and no case for a tool that is not there', () => {
    expect(new Set(CASES.map((testCase) => testCase.tool))).toEqual(
      new Set(COMMAND_TOOLS.map((tool) => tool.name)),
    );
  });
});

describe('what a tool asks of the command', () => {
  it.each(CASES)(
    '$tool $args runs the command it names, with a step Guardian knows',
    (testCase) => {
      const planned = planOf(testCase);
      expect(planned.command, label(testCase)).toBe(testCase.command);
      expect(allCommands.some((module) => module.id === planned.command)).toBe(true);
      if (testCase.kind === null) {
        expect(planned.gate, label(testCase)).toBeNull();
        expect(Object.keys(planned.confirmations ?? {}).length, label(testCase)).toBeGreaterThan(0);
      } else {
        expect(planned.gate?.kind, label(testCase)).toBe(testCase.kind);
        expect(GateRequestSchema.safeParse(planned.gate).success, label(testCase)).toBe(true);
      }
    },
  );

  it.each(CASES.filter((testCase) => testCase.phrase !== undefined))(
    '$tool $args builds the slots the command makes of "$phrase"',
    (testCase) => {
      const planned = planOf(testCase);
      const parsed = matchOf(commandNamed(planned.command), testCase.phrase ?? '');
      expect(parsed, testCase.phrase).not.toBeNull();
      expect(planned.slots, label(testCase)).toEqual(parsed?.slots);
    },
  );

  it.each(CASES)(
    '$tool $args can be run by the command, with the services faked',
    async (testCase) => {
      const planned = planOf(testCase);
      const asked: string[] = [];
      const services = createFakeServices(allCommands, {
        confirm: {
          request: (request) => {
            asked.push(request.action);
            return {
              kind: 'confirm',
              id: 'confirm-card',
              createdAt: NOW.getTime(),
              confirmId: 'confirm-1',
              action: request.action,
              title: request.title,
              confirmLabel: request.confirmLabel,
              danger: request.danger,
            };
          },
        },
      });
      const result = await commandNamed(planned.command).run(
        planned.slots,
        runContext({ services }),
      );
      expect(result.cards.length, label(testCase)).toBeGreaterThan(0);
      if (testCase.kind === null) {
        expect(Object.keys(planned.confirmations ?? {}), label(testCase)).toContain(asked[0]);
      }
    },
  );
});

describe('the commands the user says and the tools of the Queen', () => {
  it.each(CASES.filter((testCase) => testCase.phrase !== undefined))(
    '"$phrase" is the same kind of step as $tool $args',
    (testCase) => {
      const planned = planOf(testCase);
      const parsed = matchOf(commandNamed(planned.command), testCase.phrase ?? '');
      expect(parsed, testCase.phrase).not.toBeNull();
      const kind = kindOfCommand(planned.command, parsed?.slots);
      if (testCase.kind === null) {
        // The command asks for confirmation itself: the kind is the one of the question it asks.
        expect(Object.values(planned.confirmations ?? {}), testCase.phrase).toContain(kind);
      } else {
        expect(kind, testCase.phrase).toBe(testCase.kind);
      }
    },
  );
});

describe('the steps Guardian is asked about', () => {
  it('are all in the catalogue, and none is a kind that is never allowed', () => {
    for (const testCase of CASES) {
      const planned = planOf(testCase);
      const kinds = [
        ...(planned.gate === null ? [] : [planned.gate.kind]),
        ...Object.values(planned.confirmations ?? {}),
      ];
      expect(kinds.length, label(testCase)).toBeGreaterThan(0);
      for (const kind of kinds) {
        expect(isActionKind(kind), kind).toBe(true);
        expect(ACTION_CATALOG[kind].risk, `${label(testCase)} ${kind}`).not.toBe('forbidden');
      }
    }
  });

  it('ask for the risk the work deserves', () => {
    const risk = (name: string, args: unknown = {}): number => {
      const planned = planOf({ tool: name, args, command: '', kind: null });
      return riskRank(ACTION_CATALOG[planned.gate?.kind ?? 'guardian.change'].risk);
    };
    expect(risk('calculate', { expression: '2+2' })).toBe(riskRank('observe'));
    expect(risk('get_weather', { place: 'Oslo' })).toBe(riskRank('observe'));
    expect(risk('get_battery')).toBe(riskRank('observe'));
    expect(risk('open_app', { name: 'notepad' })).toBe(riskRank('low'));
    expect(risk('set_volume', { action: 'up' })).toBe(riskRank('low'));
    expect(risk('delete_last_note')).toBe(riskRank('medium'));
    expect(risk('close_app', { name: 'notepad' })).toBe(riskRank('high'));
    expect(risk('clear_notes')).toBe(riskRank('high'));
    expect(risk('lock_pc')).toBe(riskRank('high'));
  });

  it('put a question the command asks itself to Guardian, as the kind of step it is', () => {
    const kindsOf = (name: string, args: unknown) =>
      planOf({ tool: name, args, command: '', kind: null }).confirmations;
    expect(kindsOf('power', { action: 'shutdown' })).toMatchObject({ shutdown: 'power.shutdown' });
    expect(kindsOf('power', { action: 'restart' })).toMatchObject({ restart: 'power.restart' });
    expect(kindsOf('power', { action: 'sleep' })).toMatchObject({ sleep: 'power.sleep' });
    expect(kindsOf('empty_recycle_bin', {})).toEqual({ 'empty-recycle-bin': 'trash.empty' });
    expect(kindsOf('close_app', { name: 'notepad' })).toEqual({ 'force-close': 'app.forceClose' });
    for (const kind of Object.values({ ...kindsOf('power', { action: 'sleep' }) })) {
      expect(ACTION_CATALOG[kind].risk).toBe('critical');
    }
  });

  it('say what they are about in a line, and name the app or the address when there is one', () => {
    expect(
      planOf({ tool: 'open_app', args: { name: 'VS Code' }, command: '', kind: null }).gate,
    ).toEqual({
      kind: 'app.open',
      summary: 'Open VS Code',
      target: { app: 'VS Code' },
    });
    const site = planOf({
      tool: 'open_website',
      args: { address: 'github.com/anthropics' },
      command: '',
      kind: null,
    });
    expect(site.gate?.summary).toBe('Open github.com in the browser');
    expect(site.gate?.detail).toBe('https://github.com/anthropics');
    expect(
      planOf({ tool: 'start_timer', args: { seconds: 90 }, command: '', kind: null }).gate?.summary,
    ).toBe('Start a 90 seconds timer');
    expect(
      planOf({ tool: 'start_timer', args: { seconds: 600, label: 'tea' }, command: '', kind: null })
        .gate?.summary,
    ).toBe('Start a 10 minutes timer for tea');
  });

  it('say which kind of address Windows will hand over, for the tools that open one in the default browser', () => {
    const opens = (tool: string, args: unknown) =>
      planOf({ tool, args, command: '', kind: null }).opens;
    expect(opens('open_website', { address: 'github.com' })).toEqual({
      kind: 'address',
      scheme: 'https',
    });
    expect(opens('open_website', { address: 'http://example.org/a' })).toEqual({
      kind: 'address',
      scheme: 'http',
    });
    expect(opens('search_web', { query: 'pizza' })).toEqual({ kind: 'address', scheme: 'https' });
    expect(opens('play_youtube', { query: 'cats' })).toEqual({ kind: 'address', scheme: 'https' });
  });

  it.each(KNOWN_SITES.flatMap((site) => site.names))(
    'say that open_app of "%s" may hand a web address to the default browser, as the command opens the site then',
    (name) => {
      const planned = planOf({ tool: 'open_app', args: { name }, command: '', kind: null });
      expect(planned.opens).toEqual({ kind: 'address', scheme: 'https' });
      expect(planned.gate?.target?.app).toBe(name);
    },
  );

  it('say that open_app of a well-known site also does when the words around its name are not the name', () => {
    const opens = (name: string) =>
      planOf({ tool: 'open_app', args: { name }, command: '', kind: null }).opens;
    expect(opens('The YouTube website')).toEqual({ kind: 'address', scheme: 'https' });
    expect(opens('  Google   Maps ')).toEqual({ kind: 'address', scheme: 'https' });
  });

  it('say nothing of the kind for the tools that open an app that they name, or nothing', () => {
    const opens = (tool: string, args: unknown) =>
      planOf({ tool, args, command: '', kind: null }).opens;
    expect(opens('open_app', { name: 'notepad' })).toBeUndefined();
    expect(opens('open_windows_settings', { page: 'wifi' })).toBeUndefined();
    expect(opens('get_time', {})).toBeUndefined();
  });
});

describe('the arguments a model sends', () => {
  it.each(CASES)('$tool $args are accepted, and nothing more than they say', (testCase) => {
    const tool = toolNamed(testCase.tool);
    expect(tool.args.safeParse(testCase.args).success, label(testCase)).toBe(true);
    expect(
      tool.args.safeParse({ ...(testCase.args as object), extra: 1 }).success,
      label(testCase),
    ).toBe(false);
    for (const nonObject of ['text', 7, null, [], undefined]) {
      expect(tool.args.safeParse(nonObject).success, `${testCase.tool} ${String(nonObject)}`).toBe(
        false,
      );
    }
  });

  it.each(CASES)(
    '$tool $args refuse control characters in any text, and text that is far too long',
    (testCase) => {
      const tool = toolNamed(testCase.tool);
      const args = testCase.args as Record<string, unknown>;
      for (const [key, value] of Object.entries(args)) {
        if (typeof value !== 'string') continue;
        for (const bad of [
          `${value}\u0000`,
          `${value}\u001b[2J`,
          `${value}\u202e`.replace('\u202e', '\u0007'),
        ]) {
          expect(
            tool.args.safeParse({ ...args, [key]: bad }).success,
            `${testCase.tool}.${key}`,
          ).toBe(false);
        }
        expect(
          tool.args.safeParse({ ...args, [key]: 'x'.repeat(5000) }).success,
          `${testCase.tool}.${key}`,
        ).toBe(false);
        expect(tool.args.safeParse({ ...args, [key]: '' }).success, `${testCase.tool}.${key}`).toBe(
          false,
        );
      }
    },
  );

  it('refuse a line break in a one-line text, and allow one in a note', () => {
    expect(toolNamed('open_app').args.safeParse({ name: 'note\npad' }).success).toBe(false);
    expect(toolNamed('add_note').args.safeParse({ text: 'milk\neggs\tbread' }).success).toBe(true);
    expect(toolNamed('add_note').args.safeParse({ text: 'milk\u0000' }).success).toBe(false);
  });

  // c-sec 055126 F1 (P1): a question shows the text of a note with what is not seen left out, and the note that was kept had it in it: the note is refused at its arguments, and the model is told why.
  it('refuse a character that is not seen in a note, say it once, and allow the joiners that writing needs', () => {
    const noteOf = (text: string) => toolNamed('add_note').args.safeParse({ text });
    for (const hidden of ['\u200b', '\u202e', '\u00ad', '\ufeff', String.fromCodePoint(0xe0041)]) {
      expect(noteOf(`milk${hidden}eggs`).success, JSON.stringify(hidden)).toBe(false);
    }
    // c-sec 070956 F4 (P1): a joiner between two letters of Latin changes nothing that is drawn, and the question would leave it out.
    for (const joiner of ['\u200c', '\u200d']) {
      expect(noteOf(`pay${joiner}load`).success, JSON.stringify(joiner)).toBe(false);
    }
    const unseen = noteOf('milk\u200beggs');
    expect(unseen.success).toBe(false);
    if (unseen.success) return;
    expect(describeArgsProblem(unseen.error)).toContain('characters that cannot be seen');
    // A control character is one problem, said once, and is not said to be one that is not seen as well.
    const control = noteOf('milk\u0000');
    expect(control.success).toBe(false);
    if (control.success) return;
    expect(describeArgsProblem(control.error)).toContain('control characters');
    expect(describeArgsProblem(control.error)).not.toContain('cannot be seen');
    expect(
      noteOf(
        'family \u{1F468}\u200d\u{1F469}\u200d\u{1F467}, \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645',
      ).success,
    ).toBe(true);
  });

  // c-sec 112841 F2 and c-cor 121453 F1 (both P1): a joiner that the check let through (between any two pictures, behind a mark) was shown without itself in the question and kept in the note.
  it('refuse a joiner that no drawing needs in a note, wherever it stands, and take the ones that a drawing needs', () => {
    const noteOf = (text: string) => toolNamed('add_note').args.safeParse({ text });
    for (const joiner of [
      '\u2764\u200d\u2764',
      '\u{1F469}\u0301\u200d\u{1F468}',
      '\u0915\u094d\u0301\u200d\u0937',
      '\u{1F600}\ufe0f',
      '1\ufe0e',
    ]) {
      expect(noteOf(joiner).success, JSON.stringify(joiner)).toBe(false);
      expect(noteOf(`buy milk ${joiner} and eggs`).success, JSON.stringify(joiner)).toBe(false);
    }
    for (const text of [
      '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}',
      '\u2764\ufe0f\u200d\u{1F525}',
      '\u0645\u064e\u200c\u0645',
      '\u0915\u094d\u200d\u0937',
    ]) {
      expect(noteOf(`buy milk ${text} and eggs`).success, JSON.stringify(text)).toBe(true);
    }
  });

  it('keep the text of a note as the shape trims it, so that a byte order mark at an end is not in the note that is kept', () => {
    const parsed = toolNamed('add_note').args.safeParse({ text: '\ufeff milk \u00a0' });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual({ text: 'milk' });
  });

  // c-sec 112841 F2 (P1) and the like: what a step saves or sends is shown by the question with a character that is not seen left out, and the step is done with it in.
  it.each([
    ['set_reminder', { text: 'pay the rent', at: AT_9_00 }, 'text'],
    ['search_web', { query: 'best pizza' }, 'query'],
    ['play_youtube', { query: 'despacito' }, 'query'],
    ['get_weather', { place: 'Oslo' }, 'place'],
    ['define_word', { word: 'serendipity' }, 'word'],
    ['start_timer', { seconds: 60, label: 'tea' }, 'label'],
  ])(
    '%s takes no character that is not seen in its %s, and takes the joiners that writing needs',
    (name, args, key) => {
      const tool = toolNamed(name);
      const text = (args as Record<string, string>)[key] ?? '';
      for (const bad of [
        `${text}\u200b`,
        `${text}\u202e`,
        `${text} \u2764\u200d\u2764`,
        `pay\u200dload ${text}`,
        `${text} \u0915\u094d\u0301\u200d\u0937`,
      ]) {
        expect(tool.args.safeParse({ ...args, [key]: bad }).success, `${name}: ${bad}`).toBe(false);
      }
      const joined = `${text} \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645`;
      expect(tool.args.safeParse({ ...args, [key]: joined }).success, name).toBe(true);
    },
  );

  it('say once that a control character is not plain, and not that it is not seen as well, for the text that a step saves or sends', () => {
    const control = toolNamed('search_web').args.safeParse({ query: 'best\u0007 pizza' });
    expect(control.success).toBe(false);
    if (control.success) return;
    expect(describeArgsProblem(control.error)).toContain('one line of plain text');
    expect(describeArgsProblem(control.error)).not.toContain('cannot be seen');
    const unseen = toolNamed('search_web').args.safeParse({ query: 'best\u200b pizza' });
    expect(unseen.success).toBe(false);
    if (unseen.success) return;
    expect(describeArgsProblem(unseen.error)).toContain('cannot be seen');
  });

  it('refuse numbers that make no sense', () => {
    const bad = (name: string, args: unknown): boolean =>
      !toolNamed(name).args.safeParse(args).success;
    expect(bad('start_timer', { seconds: 0 })).toBe(true);
    expect(bad('start_timer', { seconds: 86_401 })).toBe(true);
    expect(bad('start_timer', { seconds: 1.5 })).toBe(true);
    expect(bad('set_volume', { action: 'set', percent: 101 })).toBe(true);
    expect(bad('set_volume', { action: 'set', percent: -1 })).toBe(true);
    expect(bad('set_volume', { action: 'louder' })).toBe(true);
    expect(bad('get_weather', { day: 7 })).toBe(true);
    expect(bad('convert_units', { value: Number.NaN, from: 'km', to: 'mi' })).toBe(true);
    expect(bad('convert_units', { value: 1, from: 'parsec', to: 'mi' })).toBe(true);
    expect(bad('power', { action: 'hibernate' })).toBe(true);
    expect(bad('set_alarm', { at: 'tomorrow morning' })).toBe(true);
  });

  it('are explained to the model in a line, without repeating what it sent', () => {
    const result = toolNamed('set_volume').args.safeParse({
      action: 'louder',
      percent: 'SECRET-TOKEN-123',
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    const message = describeArgsProblem(result.error);
    expect(message).toMatch(/^The arguments were not accepted \(/);
    expect(message).not.toContain('SECRET-TOKEN-123');
    expect(message.length).toBeLessThan(400);
    expect(describeArgsProblem(new z.ZodError([]))).toContain('not accepted');
  });
});

describe('a plan that cannot be made', () => {
  const planWith = (name: string, args: unknown, now: Date = NOW): ToolPlan => {
    const tool = toolNamed(name);
    return tool.plan(tool.args.parse(args), { now });
  };

  it('says why when a time is already past, too far away, or sooner than a few seconds', () => {
    expect(planWith('set_alarm', { at: '2026-11-10T15:00:00' })).toEqual({
      ok: false,
      message: 'That time has already passed. Pick a time in the future.',
    });
    expect(planWith('set_alarm', { at: '2026-11-10T15:42:03' })).toMatchObject({ ok: false });
    expect(planWith('set_reminder', { text: 'x', at: '2028-01-01T10:00:00' })).toEqual({
      ok: false,
      message: 'That is more than a year away. Pick an earlier time.',
    });
    expect(planWith('set_alarm', { at: '2026-11-10T15:43:00' })).toMatchObject({ ok: true });
  });

  it('turns the time of the model into the moment the command expects, whatever the time zone says', () => {
    const planned = planWith('set_alarm', { at: '2026-11-11T07:30:00+05:30' });
    expect(planned).toMatchObject({
      ok: true,
      command: 'alarm',
      slots: { at: Date.parse('2026-11-11T07:30:00+05:30') },
    });
  });

  it('asks for the percentage when the volume or the brightness is to be set without one', () => {
    expect(planWith('set_volume', { action: 'set' })).toEqual({
      ok: false,
      message: 'To set the volume, say the percentage to set it to.',
    });
    expect(planWith('set_brightness', { action: 'set' })).toMatchObject({ ok: false });
  });

  it('refuses an address that is not a web address, and every scheme but http and https', () => {
    for (const address of [
      'not a url',
      'ftp://example.com',
      'file:///c:/windows',
      ['javascript', 'alert(1)'].join(':'),
      'localhost',
      '192.168.0.1',
    ]) {
      expect(toolNamed('open_website').args.safeParse({ address }).success, address).toBe(false);
    }
    expect(
      toolNamed('open_website').args.safeParse({ address: 'https://example.org/a?b=c' }).success,
    ).toBe(true);
  });

  it('steps volume and brightness by ten when no amount is given, and by what was asked otherwise', () => {
    expect(planWith('set_volume', { action: 'down' })).toMatchObject({
      slots: { action: 'step', direction: 'down', amount: 10 },
    });
    expect(planWith('set_brightness', { action: 'up', amount: 25 })).toMatchObject({
      slots: { action: 'step', direction: 'up', amount: 25 },
    });
  });
});

describe('what a model is shown', () => {
  it('is a name, a description and an object schema that allows nothing else, for every tool', () => {
    for (const tool of COMMAND_TOOLS) {
      const definition = toolDefinition(tool);
      expect(definition.name).toBe(tool.name);
      expect(definition.description.length, tool.name).toBeGreaterThan(15);
      expect(definition.description.length, tool.name).toBeLessThan(330);
      expect(definition.parameters).toMatchObject({ type: 'object', additionalProperties: false });
      expect(definition.parameters, tool.name).not.toHaveProperty('$schema');
    }
  });

  it('lists the arguments of a tool, and which of them it cannot do without', () => {
    expect(toolDefinition(toolNamed('open_app')).parameters).toMatchObject({
      properties: { name: { type: 'string', maxLength: 80 } },
      required: ['name'],
    });
    const volume = toolDefinition(toolNamed('set_volume')).parameters as {
      properties: Record<string, { enum?: string[] }>;
      required: string[];
    };
    expect(volume.properties['action']?.enum).toEqual([
      'set',
      'up',
      'down',
      'mute',
      'unmute',
      'get',
    ]);
    expect(volume.required).toEqual(['action']);
    expect(
      Object.keys(
        (toolDefinition(toolNamed('calculate')).parameters as { properties: object }).properties,
      ),
    ).toEqual(['expression']);
  });

  it('is small enough to send with every step: about a dozen kilobytes for all the commands', () => {
    const size = JSON.stringify(commandToolbox().definitions()).length;
    expect(size).toBeGreaterThan(5_000);
    expect(size).toBeLessThan(24_000);
  });
});

// p5-code-review P0 #3: a look-up that sends words that a model wrote to a service on the internet (the place of a forecast, a word for the
// dictionary) is a way to hand out what the task has read, and a note keeps what a model wrote: the question says what is sent and where, and
// what is kept, and the audit log, which is a file on the disk, says only what kind of step it was.
describe('a step that sends words to a service on the internet, or keeps them', () => {
  function gateOf(tool: string, args: unknown) {
    const planned = planOf({ tool, args, command: '', kind: null });
    if (planned.gate === null) throw new Error(`${tool} has no step for Guardian`);
    return planned.gate;
  }

  it('is a look-up on the internet for a forecast of a place that the model named: the question says where the place goes, and the audit does not hold it', () => {
    const gate = gateOf('get_weather', { place: 'Oslo' });
    expect(gate.kind).toBe('info.lookup');
    expect(gate.summary).toBe('Look up the weather in Oslo');
    expect(gate.detail).toBe('The place "Oslo" is sent to open-meteo.com.');
    expect(gate.audit).toBe('Look up the weather on the internet');
    expect(JSON.stringify(gate.audit)).not.toContain('Oslo');
  });

  it('is a look-up on the internet for a word for the dictionary, with where the word goes, and the word out of the audit', () => {
    const gate = gateOf('define_word', { word: 'Serendipity' });
    expect(gate.kind).toBe('info.lookup');
    expect(gate.summary).toBe('Look up "Serendipity" in the dictionary');
    expect(gate.detail).toBe('The word "Serendipity" is sent to dictionaryapi.dev.');
    expect(gate.audit).toBe('Look up a word in the dictionary on the internet');
  });

  it('is no look-up on the internet for the forecast of the usual place, which sends no word that a model wrote', () => {
    const gate = gateOf('get_weather', {});
    expect(gate.kind).toBe('info.query');
    expect(gate.detail).toBeUndefined();
    expect(gate.audit).toBeUndefined();
  });

  it('shows the text of a note in the question that asks to save it, and keeps it out of the audit', () => {
    const gate = gateOf('add_note', { text: 'my sister lives at 5 Elm Road' });
    expect(gate.kind).toBe('note.write');
    expect(gate.summary).toBe('Save a note');
    expect(gate.detail).toBe('my sister lives at 5 Elm Road');
    expect(gate.audit ?? gate.summary).toBe('Save a note');
  });

  // p5 delta code review, #10 (P1): the text of a note is all of what the step does, and the question must show it whole or the step is not asked about (see the gate).
  it('says that the text of a note is the whole of what the step does, and no other tool of the commands says it', () => {
    expect(gateOf('add_note', { text: 'my sister lives at 5 Elm Road' }).detailIsWhole).toBe(true);
    expect(gateOf('list_notes', {}).detailIsWhole).toBeUndefined();
    expect(gateOf('delete_last_note', {}).detailIsWhole).toBeUndefined();
    expect(gateOf('get_weather', { place: '5 Elm Road' }).detailIsWhole).toBeUndefined();
  });

  it('marks as a look-up on the internet only the kinds that are one (a look-up and the reading of a page), and no sum, unit or time', () => {
    const kinds = Object.entries(ACTION_CATALOG)
      .filter(([, spec]) => 'network' in spec && spec.network === true)
      .map(([kind]) => kind);
    expect(kinds).toEqual(['info.lookup', 'net.fetch']);
    expect(gateOf('calculate', { expression: '2+2' }).kind).toBe('info.query');
    expect(gateOf('get_time', { place: 'Oslo' }).kind).toBe('info.query');
  });
});

// c-cor 131846 F2: the question for an alarm or a reminder said the day and the minute, and nothing of the seconds or of the offset, so that `09:00:00Z` and `09:00:59Z` were one line for two instants, and the two passes of an hour that the
// clocks repeat were one line for two hours. What a step says of a moment is the moment as the tool keeps it: the time on the clock of this PC with its offset, the seconds when there are some, and the instant in UTC, exactly.
describe('an alarm and a reminder say their moment as the tool keeps it', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const BEFORE = new Date('2026-10-01T00:00:00Z');

  function gateOf(tool: 'set_alarm' | 'set_reminder', at: string, now: Date = BEFORE) {
    const found = toolNamed(tool);
    const args: unknown = found.args.parse(
      tool === 'set_alarm' ? { at } : { text: 'call Leo', at },
    );
    const planned = found.plan(args, { now });
    if (!planned.ok || planned.gate === null) throw new Error(`${tool} ${at}: not planned`);
    return planned.gate;
  }

  it('says the seconds when there are some, so that two moments of one minute are not said alike, and the instant in UTC', () => {
    vi.stubEnv('TZ', 'Europe/Paris');
    const whole = gateOf('set_alarm', '2026-12-22T09:00:00Z');
    const late = gateOf('set_alarm', '2026-12-22T09:00:59Z');
    expect(whole.summary).toBe('Set an alarm for Tue, Dec 22, 10:00 AM GMT+01:00');
    expect(late.summary).toBe('Set an alarm for Tue, Dec 22, 10:00:59 AM GMT+01:00');
    expect(whole.detail).toBe('Exact time: 2026-12-22T09:00:00Z (UTC)');
    expect(late.detail).toBe('Exact time: 2026-12-22T09:00:59Z (UTC)');
  });

  it('says the parts of a second when there are some, and the same for a reminder', () => {
    vi.stubEnv('TZ', 'Europe/Paris');
    const part = gateOf('set_reminder', '2026-12-22T09:00:59.250Z');
    expect(part.summary).toBe('Remind you "call Leo" on Tue, Dec 22, 10:00:59.250 AM GMT+01:00');
    expect(part.detail).toBe('Exact time: 2026-12-22T09:00:59.250Z (UTC)');
    const other = gateOf('set_reminder', '2026-12-22T09:00:59.251Z');
    expect(other.summary).not.toBe(part.summary);
    expect(other.detail).not.toBe(part.detail);
  });

  it('says the offset of the clock of this PC at that moment, so that the two passes of an hour that the clocks repeat are two lines', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const first = gateOf('set_alarm', '2026-11-01T01:30:00-04:00');
    const second = gateOf('set_alarm', '2026-11-01T01:30:00-05:00');
    expect(first.summary).toBe('Set an alarm for Sun, Nov 1, 1:30 AM GMT-04:00');
    expect(second.summary).toBe('Set an alarm for Sun, Nov 1, 1:30 AM GMT-05:00');
    expect(first.detail).toBe('Exact time: 2026-11-01T05:30:00Z (UTC)');
    expect(second.detail).toBe('Exact time: 2026-11-01T06:30:00Z (UTC)');
  });

  it('says the moment that comes of a time that the clocks skip, and not the time that was written', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const skipped = gateOf('set_alarm', '2026-03-08T02:30:00', new Date('2026-02-01T00:00:00Z'));
    expect(skipped.summary).toBe('Set an alarm for Sun, Mar 8, 3:30 AM GMT-04:00');
    expect(skipped.detail).toBe('Exact time: 2026-03-08T07:30:00Z (UTC)');
  });

  it('reads a time that has no offset in the clock of this PC, and says it in UTC all the same', () => {
    vi.stubEnv('TZ', 'Asia/Kolkata');
    const local = gateOf('set_alarm', '2026-12-22T09:00:00');
    expect(local.summary).toBe('Set an alarm for Tue, Dec 22, 9:00 AM GMT+05:30');
    expect(local.detail).toBe('Exact time: 2026-12-22T03:30:00Z (UTC)');
  });

  it('says one moment in one way, whatever offset it was written in', () => {
    vi.stubEnv('TZ', 'Europe/Paris');
    expect(gateOf('set_alarm', '2026-12-22T10:00:00+01:00')).toEqual(
      gateOf('set_alarm', '2026-12-22T09:00:00Z'),
    );
  });

  it('writes the spaces of the clock as plain spaces, whatever version of the locale data writes them', () => {
    vi.stubEnv('TZ', 'Europe/Paris');
    vi.spyOn(Date.prototype, 'toLocaleString').mockReturnValue(
      'Tue, Dec 22, 10:00\u202fAM\u00a0GMT+01:00',
    );
    expect(gateOf('set_alarm', '2026-12-22T09:00:00Z').summary).toBe(
      'Set an alarm for Tue, Dec 22, 10:00 AM GMT+01:00',
    );
  });

  it('is a request that Guardian reads, for the longest words, the parts of a second and a clock whose offset has minutes', () => {
    vi.stubEnv('TZ', 'Asia/Kathmandu');
    const found = toolNamed('set_reminder');
    const planned = found.plan(
      found.args.parse({ text: 'x'.repeat(200), at: '2026-12-22T21:59:59.999Z' }),
      { now: BEFORE },
    );
    if (!planned.ok || planned.gate === null) throw new Error('not planned');
    expect(planned.gate.summary).toContain('GMT+05:45');
    expect(GateRequestSchema.safeParse(planned.gate).success).toBe(true);
    expect(gateOf('set_alarm', '2026-12-22T21:59:59.999Z').detail).toBe(
      'Exact time: 2026-12-22T21:59:59.999Z (UTC)',
    );
  });
});

describe('the toolbox', () => {
  it('finds a tool by the name a model calls, and by nothing else', () => {
    const toolbox = commandToolbox();
    expect(toolbox.get('open_app')?.name).toBe('open_app');
    expect(toolbox.get('OPEN_APP')).toBeUndefined();
    expect(toolbox.get('open-app')).toBeUndefined();
    expect(toolbox.get('__proto__')).toBeUndefined();
    expect(toolbox.get('constructor')).toBeUndefined();
    expect(toolbox.names()).toHaveLength(COMMAND_TOOLS.length);
    expect(new Set(toolbox.names()).size).toBe(COMMAND_TOOLS.length);
  });

  it('refuses two tools with one name, and a name that is not safe to call', () => {
    const make = (name: string): HiveTool =>
      defineTool({
        name,
        description: 'x',
        args: z.object({}).strict(),
        plan: () => ({ ok: false, message: 'no' }),
      });
    expect(() => new Toolbox([make('a_tool'), make('a_tool')])).toThrow(/Two tools/);
    for (const name of ['Has Space', 'has-dash', '1starts_with_digit', '', 'x'.repeat(41), 'é']) {
      expect(() => new Toolbox([make(name)]), name).toThrow(/not a name/);
    }
    expect(new Toolbox([make('fine_name_2')]).names()).toEqual(['fine_name_2']);
  });
});
