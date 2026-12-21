/**
 * The Queen as the tests of the doctor's tools have her: the real planner, runner and Guardian gate, a scripted model and a user that is a function, with the doctor's
 * family handed in, and the readers of what the model was told.
 */
import type { Settings } from '@shared/settings';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { buildQueen, type QueenHarnessOptions } from '../tools/support/queenHarness';
import type { Setup } from './support';

export type Turns = NonNullable<QueenHarnessOptions['turns']>;

/** What the user is asked before the PC is looked at: it says where what is found goes. */
export const ALLOW_LOOK =
  'Let Beekeeper look at the programs, startup items, services, network and error log of this PC for this task, and tell the AI model that plans it what it finds?';

export function queenFor(s: Setup, turns: Turns, options: QueenHarnessOptions = {}) {
  // The Queen is built with the family, and the family reads the settings that the Queen was built with.
  const holder: { settings?: Settings } = {};
  const family = createDoctorTools({
    service: s.service,
    enabled: () => holder.settings?.doctor.enabled === true,
    internetChecks: () => holder.settings?.doctor.internetChecks === true,
  });
  const built = buildQueen({
    ...options,
    families: [family],
    turns,
    settings: {
      ...options.settings,
      doctor: { enabled: true, ...(options.settings?.['doctor'] as object | undefined) },
    },
  });
  holder.settings = built.settings;
  return { ...built, family };
}

export type Built = ReturnType<typeof queenFor>;

export const toolNames = (built: Built, turn: number): string[] =>
  built.requests[turn]?.tools?.map((tool) => tool.name) ?? [];

/** What the model was told after a step: the text of the last tool message of the request. */
export function toldAfter(built: Built, turn: number): string {
  const messages = built.requests[turn]?.messages ?? [];
  const last = [...messages].reverse().find((message) => message.role === 'tool');
  return typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content);
}

export async function run(built: Built, request = 'my computer is slow'): Promise<void> {
  built.queen.port.start(request);
  await built.queen.manager.idle();
}

export const steps = (built: Built) => built.queen.manager.list()[0]?.steps ?? [];
