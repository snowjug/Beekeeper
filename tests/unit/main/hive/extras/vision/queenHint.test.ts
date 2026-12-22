/**
 * VI-12 through the real composition of the Queen (`createQueen`), with the provider that `app.ts` makes over a fake window probe, which is the one Windows boundary here: the feature is off with
 * the settings as they come, and with the switch on and Guardian's word "Always" the program that was in front reaches the model of a task, and the card says so.
 */
import { describe, expect, it, vi } from 'vitest';
import { isOffLimits } from '@shared/guardian/policy';
import { isTaskFinished, type TaskView } from '@shared/hive/task';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { ChatRequest } from '@main/ai/chat';
import type { RunEvent } from '@main/ai/fallback';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { createActiveContext } from '@main/hive/extras/vision/activeContext';
import { createQueen } from '@main/hive/queen/queen';
import { programName } from '@main/system/programNames';
import { allCommands } from '@main/commands';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { FakeApprovals } from '../../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../../guardian/support';

const notepad: ProbedWindow = {
  id: '10',
  pid: 100,
  app: 'notepad.exe',
  title: 'Salary 2027 - Notepad',
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  own: false,
};

function world(ai: Partial<Settings['ai']>, guardianSettings: Partial<Settings['guardian']>) {
  const settings = SettingsSchema.parse({
    ai: { agentEnabled: true, driveEnabled: true, ...ai },
    guardian: guardianSettings,
  });
  const guardian = new Guardian({
    settings: () => settings.guardian,
    audit: new AuditLog({ storage: new MemoryAuditStorage(), now: () => NOW.getTime() }),
    stop: new EmergencyStop(),
    approvals: new FakeApprovals(),
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const foregroundNow = vi.fn(() => notepad);
  // As `app.ts` makes it: see `appWiring.test.ts`.
  const activeContext = createActiveContext({
    enabled: () => settings.ai.agentActiveContext,
    screenOn: () => settings.ai.driveEnabled,
    screenAlways: () => settings.guardian.screenAccess === 'allow',
    isPrivate: () => false,
    mayLookAt: (window) =>
      !isOffLimits(settings.guardian, {
        app: window.app ?? undefined,
        title: window.title,
        titleCut: window.titleCut,
      }),
    programName,
    probe: { foregroundNow, visible: () => Promise.resolve([notepad]) },
    now: () => NOW.getTime(),
  });
  const requests: ChatRequest[] = [];
  let counter = 0;
  const queen = createQueen({
    guardian,
    chat: {
      isAvailable: () => true,
      // eslint-disable-next-line @typescript-eslint/require-await
      async *run(request: ChatRequest): AsyncGenerator<RunEvent> {
        requests.push({ ...request, messages: [...request.messages] });
        yield {
          type: 'provider',
          info: {
            id: 'ollama',
            label: 'Ollama',
            kind: 'openai-compatible',
            model: 'llama3.2',
            local: true,
            tier: 'deliberate',
            capabilities: ['tools'],
            price: null,
          },
        };
        yield { type: 'text', delta: 'Done.' };
        yield { type: 'done', reason: 'stop' };
      },
    },
    settings: () => settings,
    files: {
      roots: () => [],
      find: () => Promise.resolve([]),
      open: () => Promise.resolve(true),
    },
    mail: { compose: () => Promise.resolve(true) },
    services: () => createFakeServices(allCommands),
    commandSettings: () => ({
      units: 'metric',
      weatherLocation: { mode: 'auto', city: '' },
      aiConfigured: false,
    }),
    turns: () => [],
    isPrivate: () => false,
    logger: createFakeLogger(),
    newId: () => `id-${(counter += 1)}`,
    now: () => NOW,
    hint: (signal) => activeContext.acquire(signal),
  });
  const views: TaskView[] = [];
  queen.manager.onChange((view) => views.push(structuredClone(view)));
  /** The bar is shown over Notepad, and a task is asked for. */
  const ask = async (): Promise<TaskView> => {
    activeContext.note();
    const started = queen.manager.start('close this, please');
    if (!started.ok) throw new Error(started.reason);
    await vi.waitFor(() => expect(isTaskFinished((views.at(-1) as TaskView).state)).toBe(true));
    return views.at(-1) as TaskView;
  };
  return { ask, requests, foregroundNow };
}

const said = (requests: readonly ChatRequest[]): string =>
  requests.map((request) => JSON.stringify(request.messages)).join('\n');

describe('VI-12 through the Queen as the app makes her', () => {
  it('is off with the settings as they come: nothing is noted and nothing is told, though Guardian always allows the screen', async () => {
    const off = world({}, { screenAccess: 'allow' });
    const view = await off.ask();
    expect(view.state).toBe('succeeded');
    expect(off.foregroundNow).not.toHaveBeenCalled();
    expect(said(off.requests)).not.toContain('Notepad');
    expect(view.told).toBeUndefined();
  });

  it('tells the model of a task the name of the program, and the card says so, when the user switched it on and Guardian always allows the screen', async () => {
    const on = world({ agentActiveContext: true }, { screenAccess: 'allow' });
    const view = await on.ask();
    expect(view.state).toBe('succeeded');
    expect(view.told).toBe('Notepad');
    const last = on.requests[0]?.messages.at(-1);
    expect(last).toMatchObject({
      role: 'user',
      content: expect.stringContaining(
        'the program that was in front when the bar was opened is Notepad',
      ) as unknown,
    });
    expect(said(on.requests)).not.toContain('Salary');
  });

  it('tells nothing while Guardian asks about the screen each time, which is how it comes', async () => {
    const asking = world({ agentActiveContext: true }, {});
    const view = await asking.ask();
    expect(said(asking.requests)).not.toContain('Notepad');
    expect(view.told).toBeUndefined();
  });
});
