/**
 * The Queen as the app puts her together, for the tests of the tools of this pillar: the real tool runner, planner and manager under the
 * real Guardian gate and a real audit log (in memory), a scripted model, a user that is a function, and the families of tools that the
 * test hands in. Only what touches the PC is a fake.
 */
import { vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { ChatRequest } from '@main/ai/chat';
import type { RunOptions } from '@main/ai/chatRunner';
import type { RunEvent } from '@main/ai/fallback';
import { allCommands } from '@main/commands';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { createQueen, type QueenDeps } from '@main/hive/queen/queen';
import type { FoundFile } from '@main/hive/tools/ports';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { FakeApprovals } from '../../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../../guardian/support';

export const MODEL: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama',
  kind: 'openai-compatible',
  model: 'llama3.2',
  local: true,
  tier: 'deliberate',
  capabilities: ['tools'],
  price: null,
};

export const text = (delta: string): RunEvent => ({ type: 'text', delta });
export const call = (name: string, args: unknown, id: string): RunEvent => ({
  type: 'tool-call',
  call: { id, name, arguments: JSON.stringify(args) },
});
export const done: RunEvent = { type: 'done', reason: 'stop' };

export interface QueenHarnessOptions {
  /** Parts of the settings, as `SettingsSchema.parse` takes them. The Queen is on unless it says otherwise. */
  settings?: Record<string, unknown>;
  /** The settings as one object that the test keeps hold of and changes while the Queen runs (a switch turned off in the middle of a task). Instead of `settings`. */
  settingsValue?: Settings;
  /** What the model answers, one array of events for each time that it is asked. */
  turns?: readonly (readonly RunEvent[])[];
  families?: QueenDeps['families'];
  services?: ReturnType<typeof createFakeServices>;
  /** Places that Guardian refuses, as the app gives them. */
  protectedPaths?: readonly string[];
  isPrivate?: boolean;
  /** Whether some model could answer, as a whole or by what is asked of it. */
  available?: boolean | ((options?: RunOptions) => boolean);
  /** The user's answer to every question of Guardian; none leaves each question open. */
  autoAnswer?: 'approved' | 'declined' | null;
  files?: QueenDeps['files'];
}

export function buildQueen(options: QueenHarnessOptions = {}) {
  const base = options.settings ?? {};
  const settings: Settings =
    options.settingsValue ??
    SettingsSchema.parse({
      ...base,
      ai: { agentEnabled: true, ...(base['ai'] as object | undefined) },
    });
  const stop = new EmergencyStop();
  const approvals = new FakeApprovals();
  approvals.autoAnswer = options.autoAnswer === undefined ? 'approved' : options.autoAnswer;
  const audit = new AuditLog({ storage: new MemoryAuditStorage(), now: () => NOW.getTime() });
  const guardian = new Guardian({
    settings: () => settings.guardian,
    audit,
    stop,
    approvals,
    privateMode: () => options.isPrivate ?? false,
    protectedPaths: () => options.protectedPaths ?? [],
    newNonce: () => 'abcdef123456',
  });

  const requests: ChatRequest[] = [];
  const optionsSeen: Array<RunOptions | undefined> = [];
  const isAvailable = vi.fn((asked?: RunOptions) =>
    typeof options.available === 'function'
      ? options.available(asked)
      : (options.available ?? true),
  );
  const chat = {
    isAvailable,
    // eslint-disable-next-line @typescript-eslint/require-await
    async *run(
      request: ChatRequest,
      _signal: AbortSignal,
      runOptions?: RunOptions,
    ): AsyncGenerator<RunEvent> {
      requests.push({ ...request, messages: [...request.messages] });
      optionsSeen.push(runOptions);
      const turn = options.turns?.[requests.length - 1];
      if (turn === undefined) {
        throw new Error('the model was asked more often than the script allows');
      }
      yield { type: 'provider', info: MODEL };
      yield* turn;
    },
  };

  let counter = 0;
  const found: FoundFile[] = [];
  const queen = createQueen({
    guardian,
    chat,
    settings: () => settings,
    files: options.files ?? {
      roots: () => ['C:\\Users\\me\\Documents'],
      find: () => Promise.resolve(found),
      open: () => Promise.resolve(true),
    },
    mail: { compose: () => Promise.resolve(true) },
    services: () => options.services ?? createFakeServices(allCommands),
    commandSettings: () => ({
      units: 'metric',
      weatherLocation: { mode: 'auto', city: '' },
      aiConfigured: false,
    }),
    turns: () => [],
    isPrivate: () => options.isPrivate ?? false,
    logger: createFakeLogger(),
    newId: () => `id-${(counter += 1)}`,
    now: () => NOW,
    ...(options.families === undefined ? {} : { families: options.families }),
  });
  return { queen, requests, optionsSeen, isAvailable, approvals, audit, settings, stop };
}
