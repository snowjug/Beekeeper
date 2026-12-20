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
import type { AppMatch, SystemApi } from '@main/system/types';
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

function setup(options: { memory?: MemoryService; rules?: Partial<GuardianSettings> } = {}) {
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
  const findApps: SystemApi['findApps'] = (query) => {
    queries.push(query);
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
    ['it does not know yet', { state: 'unknown' } as const],
    ['the memory is off', { state: 'off' } as const],
    ['the memory cannot be read', { state: 'unavailable' } as const],
    ['two browsers are remembered', { state: 'conflict', browsers: ['Chrome', 'Edge'] } as const],
  ])(
    'opens nothing, and says so, when %s: the model is told to ask for the name',
    async (_why, preference) => {
      const { run, task, call, launchApp, openExternal } = setup({ memory: remembers(preference) });
      const outcome = await run(call('open_app', { name: 'my browser' }), task);
      expect(outcome.status).toBe('failed');
      expect(outcome.observation).toContain('I do not know which browser to open');
      expect(launchApp).not.toHaveBeenCalled();
      expect(openExternal).not.toHaveBeenCalled();
    },
  );

  it('opens nothing, and says so, where there is no memory at all', async () => {
    const { run, task, call, launchApp, openExternal } = setup();
    const outcome = await run(call('open_app', { name: 'my browser' }), task);
    expect(outcome.status).toBe('failed');
    expect(outcome.observation).toContain('I do not know which browser to open');
    expect(launchApp).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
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
