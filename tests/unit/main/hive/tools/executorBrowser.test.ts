import { describe, expect, it, vi } from 'vitest';
import { GuardianSchema, type GuardianSettings } from '@shared/guardian/policy';
import type { ToolCall } from '@main/ai/chat';
import { allCommands } from '@main/commands';
import type { MemoryService } from '@main/commands/types';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { createToolRunner } from '@main/hive/tools/executor';
import { commandToolbox } from '@main/hive/tools/toolbox';
import type { BrowserPreference } from '@main/memory/typed';
import { rankApps } from '@main/system/appRanking';
import type { AppMatch, InstalledApp, SystemApi } from '@main/system/types';
import { FakeApprovals } from '../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../guardian/support';
import {
  createFakeLogger,
  createFakeServices,
  createFakeSystem,
  NOW,
} from '../../commands/helpers';

const edge: AppMatch = {
  app: {
    name: 'Microsoft Edge',
    key: 'microsoft edge',
    kind: 'shortcut',
    target: 'C:\\Start Menu\\Microsoft Edge.lnk',
    program: 'msedge.exe',
    opaque: false,
  },
  score: 0.97,
};

/** A memory that says what a test says that it says, and counts how often it was asked. */
function remembers(preference: BrowserPreference): MemoryService & { asked: number } {
  const service = {
    asked: 0,
    browser(): BrowserPreference {
      service.asked += 1;
      return preference;
    },
  };
  return service;
}

function setup(
  options: {
    memory?: MemoryService;
    rules?: Partial<GuardianSettings>;
    /** The shortcuts that are installed, ranked as the application ranks them: otherwise only Edge is. */
    apps?: readonly InstalledApp[];
  } = {},
) {
  const audit = new AuditLog({ storage: new MemoryAuditStorage(), now: () => NOW.getTime() });
  const approvals = new FakeApprovals();
  approvals.autoAnswer = 'approved';
  const state = { settings: GuardianSchema.parse(options.rules ?? {}) };
  const guardian = new Guardian({
    settings: () => state.settings,
    audit,
    stop: new EmergencyStop(),
    approvals,
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const queries: string[] = [];
  const findApps: SystemApi['findApps'] = (query, limit) => {
    queries.push(query);
    if (options.apps !== undefined) return Promise.resolve(rankApps(query, options.apps, limit));
    return Promise.resolve(/edge/i.test(query) ? [edge] : []);
  };
  const launchApp = vi.fn<SystemApi['launchApp']>(() => Promise.resolve());
  const openExternal = vi.fn((_url: string) => Promise.resolve(true));
  const services = createFakeServices(allCommands, {
    system: createFakeSystem({ findApps, launchApp }),
    ...(options.memory === undefined ? {} : { memory: options.memory }),
  });
  services.ui.openExternal = openExternal;
  let counter = 0;
  const run = createToolRunner({
    toolbox: commandToolbox(),
    modules: allCommands,
    services: () => services,
    settings: () => ({
      units: 'metric',
      weatherLocation: { mode: 'auto', city: '' },
      aiConfigured: false,
    }),
    readOnly: () => state.settings.readOnly,
    turns: () => [],
    logger: createFakeLogger(),
    newId: () => `id-${(counter += 1)}`,
    now: () => NOW,
  });
  const task = guardian.beginTask({ taskId: 't1', actor: 'queen', instruction: 'open it' });
  const call = (name: string, args: unknown): ToolCall => ({
    id: `call-${name}`,
    name,
    arguments: JSON.stringify(args),
  });
  const decisions = (): string[] =>
    audit
      .recent(100)
      .reverse()
      .filter((entry) => entry.type === 'decision')
      .map((entry) => `${entry.kind} ${entry.verdict} ${entry.code}`);
  return { run, task, call, approvals, launchApp, openExternal, queries, decisions };
}

describe('open_app, for the browser of the user, as the Queen runs it', () => {
  it.each(['my browser', 'My Default Browser', 'the browser', 'web browser'])(
    'opens the browser that the memory says, which is what is checked and what is opened: "%s"',
    async (name) => {
      const memory = remembers({ state: 'known', browser: 'Edge' });
      const { run, task, call, launchApp, queries, decisions } = setup({ memory });
      const outcome = await run(call('open_app', { name }), task);
      expect(outcome.status).toBe('done');
      // The step is checked for the browser, and then the command opens it: both look for the same name.
      expect(queries).toEqual(['Edge', 'Edge']);
      expect(launchApp).toHaveBeenCalledOnce();
      expect(launchApp.mock.calls[0]?.[0]).toMatchObject({ name: 'Microsoft Edge' });
      expect(decisions()).toEqual(['app.open ask ask-every-time']);
      // The memory is asked once for the step: what was checked is what opens, whatever is taught in between.
      expect(memory.asked).toBe(1);
    },
  );

  // The code review of the phase 5 delta, P0 #2: which browser the memory says is for the user, whom the cards of the step tell. A model is not told it (a model in the cloud is given
  // the memories only when the user allows that, in a block that is made for it, and the result of a step is not such a block): it is told what came of the step.
  it("tells the model that the user's browser was opened, and not which one, while the card for the user says which", async () => {
    const { run, task, call } = setup({ memory: remembers({ state: 'known', browser: 'Edge' }) });
    const outcome = await run(call('open_app', { name: 'my browser' }), task);
    expect(outcome.status).toBe('done');
    expect(outcome.observation).toContain("Opened the user's browser.");
    expect(outcome.observation).not.toMatch(/edge/i);
    expect(JSON.stringify(outcome.cards)).toContain('Opening Microsoft Edge');
  });

  it('tells the model that the user was asked which browser, and not which: the two that the memory keeps are on the card for the user, with a button for each', async () => {
    const memory = remembers({ state: 'conflict', browsers: ['Chrome', 'Edge'] });
    const { run, task, call, launchApp, openExternal } = setup({ memory });
    const outcome = await run(call('open_app', { name: 'my browser' }), task);
    expect(outcome.status).toBe('failed');
    expect(outcome.observation).toContain(
      'Nothing was opened: it is not known which browser the user wants, and they were asked.',
    );
    expect(outcome.observation).not.toMatch(/chrome|edge|remember/i);
    const [card] = outcome.cards;
    expect(card).toMatchObject({
      kind: 'status',
      title: 'Which browser?',
      detail: expect.stringContaining('I remember Chrome and Edge as your browser') as string,
    });
    expect(card?.kind === 'status' ? card.actions?.map((action) => action.label) : []).toEqual([
      'Open Chrome',
      'Open Edge',
    ]);
    expect(launchApp).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    expect(memory.asked).toBe(1);
  });

  it('holds the step to the rules of the user for the browser that it is, and opens nothing when it is never touched', async () => {
    const { run, task, call, launchApp, approvals } = setup({
      memory: remembers({ state: 'known', browser: 'Edge' }),
      rules: { appRules: [{ app: 'microsoft edge', access: 'never' }] },
    });
    const outcome = await run(call('open_app', { name: 'my browser' }), task);
    expect(outcome.status).toBe('denied');
    expect(approvals.asked).toHaveLength(0);
    expect(launchApp).not.toHaveBeenCalled();
  });

  it.each([
    [
      'it does not know yet',
      { state: 'unknown' } as const,
      'I do not know which browser to open',
      'I do not know your browser yet',
    ],
    [
      'the memory is off',
      { state: 'off' } as const,
      'I do not know which browser to open',
      'Memory is off',
    ],
    [
      'the memory cannot be read',
      { state: 'unavailable' } as const,
      'I do not know which browser to open',
      'I cannot read my memory',
    ],
  ])(
    'opens nothing, and says why, as the command says it, when %s: the model is told to ask for the name',
    async (_why, preference, title, reason) => {
      const memory = remembers(preference);
      const { run, task, call, launchApp, openExternal } = setup({ memory });
      const outcome = await run(call('open_app', { name: 'my browser' }), task);
      expect(outcome.status).toBe('failed');
      expect(outcome.observation).toContain(title);
      expect(outcome.observation).toContain(reason);
      expect(launchApp).not.toHaveBeenCalled();
      expect(openExternal).not.toHaveBeenCalled();
      // What is said is what was checked: the memory is asked once, for the step, and not again for the words.
      expect(memory.asked).toBe(1);
    },
  );

  it('opens nothing, and says so, where there is no memory at all', async () => {
    const { run, task, call, launchApp, openExternal } = setup();
    const outcome = await run(call('open_app', { name: 'my browser' }), task);
    expect(outcome.status).toBe('failed');
    expect(outcome.observation).toContain('I do not know which browser to open');
    expect(outcome.observation).toContain('I do not know your browser yet');
    expect(launchApp).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  // c-adv 235415 F4: the browser that the memory says is looked for among the apps that are that browser, and an app that only comes close to its name (Chrome Remote
  // Desktop for Chrome, whose score is above what opens an app with no question) is none: the step is checked for the browser and then opened, and neither is another app.
  describe('when an app that comes close to the name of the browser is installed', () => {
    const shortcut = (name: string): InstalledApp => ({
      name,
      key: name.toLowerCase(),
      kind: 'shortcut',
      target: `C:\\Start Menu\\${name}.lnk`,
      program: 'program.exe',
      opaque: false,
    });

    it('opens nothing for Chrome when only Chrome Remote Desktop is installed, and says that Chrome is not to the user, and that the browser could not be opened to the model', async () => {
      const { run, task, call, launchApp } = setup({
        memory: remembers({ state: 'known', browser: 'Chrome' }),
        apps: [shortcut('Chrome Remote Desktop')],
      });
      const outcome = await run(call('open_app', { name: 'my browser' }), task);
      expect(outcome.status).toBe('failed');
      expect(JSON.stringify(outcome.cards)).toContain("I couldn't find Chrome");
      expect(outcome.observation).toContain("The user's browser could not be opened.");
      expect(outcome.observation).not.toMatch(/chrome/i);
      expect(launchApp).not.toHaveBeenCalled();
    });

    it('opens Google Chrome when both are installed', async () => {
      const { run, task, call, launchApp } = setup({
        memory: remembers({ state: 'known', browser: 'Chrome' }),
        apps: [shortcut('Chrome Remote Desktop'), shortcut('Google Chrome')],
      });
      const outcome = await run(call('open_app', { name: 'my browser' }), task);
      expect(outcome.status).toBe('done');
      expect(launchApp).toHaveBeenCalledOnce();
      expect(launchApp.mock.calls[0]?.[0]).toMatchObject({ name: 'Google Chrome' });
    });

    // Opera and Opera GX are installed side by side, and their names come as close to each other as to the name that was asked: the check is made among the apps that are the
    // browser, as the command is, and not among all that come close, or it would say that two apps are meant and the step would open nothing.
    it('checks the step among the apps that are the browser: Opera is not two apps because Opera GX is installed too', async () => {
      const { run, task, call, launchApp } = setup({
        memory: remembers({ state: 'known', browser: 'Opera' }),
        apps: [shortcut('Opera GX Browser'), shortcut('Opera Browser')],
      });
      const outcome = await run(call('open_app', { name: 'my browser' }), task);
      expect(outcome.status).toBe('done');
      expect(launchApp).toHaveBeenCalledOnce();
      expect(launchApp.mock.calls[0]?.[0]).toMatchObject({ name: 'Opera Browser' });
    });

    it('holds the step to the rules for the browser, and none for an app that only comes close to its name', async () => {
      const { run, task, call, launchApp, approvals } = setup({
        memory: remembers({ state: 'known', browser: 'Chrome' }),
        apps: [shortcut('Chrome Remote Desktop')],
        rules: { appRules: [{ app: 'chrome remote desktop', access: 'never' }] },
      });
      const outcome = await run(call('open_app', { name: 'my browser' }), task);
      expect(outcome.status).toBe('failed');
      expect(JSON.stringify(outcome.cards)).toContain("I couldn't find Chrome");
      expect(outcome.observation).toContain("The user's browser could not be opened.");
      expect(approvals.asked).toHaveLength(1);
      expect(launchApp).not.toHaveBeenCalled();
    });

    it('opens an app that the model names, as any app is, whatever the memory says', async () => {
      const { run, task, call, launchApp } = setup({
        memory: remembers({ state: 'known', browser: 'Chrome' }),
        apps: [shortcut('Chrome Remote Desktop')],
      });
      const outcome = await run(call('open_app', { name: 'chrome remote desktop' }), task);
      expect(outcome.status).toBe('done');
      expect(launchApp.mock.calls[0]?.[0]).toMatchObject({ name: 'Chrome Remote Desktop' });
      // An app that the model named is no memory: it is told as any app is told.
      expect(outcome.observation).toContain('Opening Chrome Remote Desktop');
    });
  });

  it('does not ask the memory for the name of an app', async () => {
    const memory = remembers({ state: 'known', browser: 'Edge' });
    const { run, task, call, queries } = setup({ memory });
    await run(call('open_app', { name: 'Microsoft Edge' }), task);
    await run(call('open_app', { name: 'edge browser' }), task);
    expect(memory.asked).toBe(0);
    expect(queries).toEqual(['microsoft edge', 'microsoft edge', 'edge browser', 'edge browser']);
  });
});
