/**
 * A model is asked, once, for the steps that do what the user wrote (LE-05): it is given the words and the tools that a workflow may hold, and the calls that it makes in that one answer are kept as text. Nothing
 * is run, and nothing of the screen, the files, the memory or the conversation is given to it. What comes of it is a list of calls, which the collector and the window of the steps judge.
 */
import type { ChatRunner, RunOptions } from '../ai/chatRunner';
import type { FinishReason, ToolSpec } from '../ai/chat';
import {
  MAX_RECORDED_ARGUMENT_CHARS,
  OVERSIZED_ARGUMENTS,
  type RecordedCall,
} from '../hive/workflows/collect';

export type DraftModel = Pick<ChatRunner, 'isAvailable' | 'run'>;

/** A model that can call tools, the careful one when there is a choice: the calls have to be right the first time, for nothing is run to check them. */
export const DRAFT_OPTIONS: RunOptions = { needs: ['tools'], mode: 'deliberate' };

/** Twice what a workflow holds: more is left out, and what is past the limit of a workflow is counted as left out by the collector. */
const MAX_DRAFT_CALLS = 100;

export const DRAFT_SYSTEM = [
  'You turn what the user wrote into the steps of a routine that Beekeeper can run again later.',
  'Call the tools that do it, one call for each step, in the order in which they are to be done, all of them now, in this one answer.',
  'Nothing runs now: the calls are only written down, and the user checks every step before anything is kept.',
  'The steps run one right after another: a timer does not make the next step wait.',
  'Take names, texts and numbers from what the user wrote. Leave out what no tool here can do. Do not answer in words.',
].join(' ');

/** What a model answered to a request for a draft: its calls, and why it stopped, when it said. */
export interface DraftAnswer {
  readonly calls: readonly RecordedCall[];
  readonly finish: FinishReason | null;
  /** How many calls came after the most that are kept, which are left out. */
  readonly over: number;
}

export async function draftCalls(
  model: DraftModel,
  tools: readonly ToolSpec[],
  description: string,
  signal: AbortSignal,
): Promise<DraftAnswer> {
  const calls: RecordedCall[] = [];
  let over = 0;
  let finish: FinishReason | null = null;
  const events = model.run(
    {
      messages: [
        { role: 'system', content: DRAFT_SYSTEM },
        { role: 'user', content: description },
      ],
      tools,
      toolChoice: 'auto',
    },
    signal,
    DRAFT_OPTIONS,
  );
  for await (const event of events) {
    // A provider that is asked after another one failed answers alone.
    if (event.type === 'provider') {
      calls.length = 0;
      over = 0;
    }
    if (event.type === 'done') finish = event.reason;
    if (event.type === 'tool-call') {
      if (calls.length >= MAX_DRAFT_CALLS) {
        over += 1;
        continue;
      }
      const { name, arguments: sent } = event.call;
      calls.push({
        tool: name,
        arguments: sent.length > MAX_RECORDED_ARGUMENT_CHARS ? OVERSIZED_ARGUMENTS : sent,
        // Nothing was run: the collector keeps the calls that would have gone well, and it cannot tell these apart.
        status: 'done',
      });
    }
  }
  return { calls, finish, over };
}
