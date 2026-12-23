/**
 * The Queen as the app puts her together, with the bees: the real tool runner, planner, manager and runtime of the bees under the real Guardian gate and a real audit log (in memory), a model that is
 * a script shared by her and the bees, a user that is a function, and a memory that is a function. Only what touches the PC is a fake.
 */
import { SettingsSchema, type Settings } from '@shared/settings';
import type { TaskView } from '@shared/hive/task';
import { allCommands } from '@main/commands';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { createStepReviewer } from '@main/hive/agents/reviewer';
import { createQueen, type QueenDeps } from '@main/hive/queen/queen';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { FakeApprovals } from '../../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../../guardian/support';
import { scriptedModel, type Turn } from './world';

export interface QueenWorldOptions {
  /** Parts of the settings, as `SettingsSchema.parse` takes them. The Queen and her bees are on unless it says otherwise. */
  settings?: Record<string, unknown>;
  /** What the model answers, one for each time that it is asked, whoever asks. */
  turns?: readonly Turn[];
  /** The memories of the user that match a request, as the block that a model is given. Without it there is no memory. */
  memory?: QueenDeps['memory'];
  services?: ReturnType<typeof createFakeServices>;
  isPrivate?: boolean;
  /** Workflows are on: what a task did is kept for the draft of one, unless it handed a part to a bee. */
  workflows?: boolean;
  /** The user's answer to every question of Guardian; none leaves each question open. */
  autoAnswer?: 'approved' | 'declined' | null;
  /** The families of tools that other parts of the app hand to the Queen (the doctor's, the tools of this PC). */
  families?: QueenDeps['families'];
}

export function queenWorld(options: QueenWorldOptions = {}) {
  const base = options.settings ?? {};
  const settings: Settings = SettingsSchema.parse({
    ...base,
    ai: { agentEnabled: true, agentTeamEnabled: true, ...(base['ai'] as object | undefined) },
  });
  const stop = new EmergencyStop();
  const approvals = new FakeApprovals();
  approvals.autoAnswer = options.autoAnswer === undefined ? 'approved' : options.autoAnswer;
  const audit = new AuditLog({ storage: new MemoryAuditStorage(), now: () => NOW.getTime() });
  const { model, requests, optionsSeen } = scriptedModel(options.turns);
  const guardian = new Guardian({
    settings: () => settings.guardian,
    audit,
    stop,
    approvals,
    privateMode: () => options.isPrivate ?? false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
    // The Guardian Bee, as the app wires it: off until the settings say so, and then it asks the same models as the planner, from the same script.
    reviewer: createStepReviewer({ model, newNonce: () => 'abcdef123456' }),
    reviewMode: () => settings.ai.guardianReview,
    reviewRequired: () => settings.ai.guardianReviewRequired,
  });
  let counter = 0;
  const queen = createQueen({
    guardian,
    chat: {
      run: (request, signal, runOptions) => model.run(request, signal, runOptions),
      isAvailable: () => true,
    },
    settings: () => settings,
    files: {
      roots: () => ['C:\\Users\\me\\Documents'],
      find: () => Promise.resolve([]),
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
    ...(options.memory === undefined ? {} : { memory: options.memory }),
    ...(options.families === undefined ? {} : { families: options.families }),
    ...(options.workflows === true
      ? { workflows: { enabled: () => true, digestOf: () => 'a'.repeat(64) } }
      : {}),
  });
  // Every view of every task that the card was told of, in order: what the user would have seen go by.
  const views: TaskView[] = [];
  queen.manager.onChange((view) => views.push(view));

  /** Says a request to the Queen and waits for the task to end. */
  const say = async (text: string): Promise<TaskView> => {
    const started = queen.manager.start(text);
    if (!started.ok) throw new Error(started.message);
    await queen.manager.idle();
    const last = views.filter((view) => view.id === started.view.id).at(-1);
    if (last === undefined) throw new Error('the task showed nothing');
    return last;
  };
  return {
    queen,
    manager: queen.manager,
    settings,
    requests,
    optionsSeen,
    approvals,
    audit,
    stop,
    views,
    say,
  };
}
