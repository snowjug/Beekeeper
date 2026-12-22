/**
 * What the bar shows, and says, when the phrase of a workflow was said or typed (LE-06): that the window of its steps is open, or why it is not. The name of the workflow is shown as the user's text.
 */
import type { CommandResult } from '@shared/cards';
import type { WorkflowRunRefusal } from '@shared/hive/workflowPage';
import type { WorkflowAsk } from './service';

export const PHRASE_REFUSED_WORDS: Readonly<Record<WorkflowRunRefusal, string>> = {
  off: 'Workflows are off (Settings > Workflows).',
  private: 'A private session is on, so no workflow is run.',
  busy: 'Something else is running, or waiting for an answer. Ask again when it is done.',
  missing: 'That workflow is not there any more.',
  values: 'It needs values that have no default: run it from Settings > Workflows.',
  'not-runnable': 'It does not run as it stands: see Settings > Workflows.',
  'too-long': 'It is too long to show in the windows of Windows, so it is not run.',
  declined: 'It was not run.',
  changed: 'It changed while the window was open, so it was not run. Ask again.',
  unavailable: 'Something went wrong, so it was not run.',
};

export function phraseResult(
  ask: WorkflowAsk,
  card: { id: string; createdAt: number },
): CommandResult {
  if (ask.refusal === null) {
    return {
      cards: [
        {
          kind: 'status',
          tone: 'neutral',
          icon: 'sparkle',
          title: `Asked in a window to run “${ask.name}”`,
          detail: 'It runs only if you press Run workflow there.',
          ...card,
        },
      ],
      speech: 'Check the window to run it.',
      pin: true,
    };
  }
  const why = PHRASE_REFUSED_WORDS[ask.refusal];
  return {
    cards: [
      {
        kind: 'status',
        tone: 'warning',
        icon: 'sparkle',
        title: `“${ask.name}” was not run`,
        detail: why,
        ...card,
      },
    ],
    speech: why,
  };
}
