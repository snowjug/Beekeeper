import type { MemoryView } from '@shared/memory/types';
import { Button } from '@renderer/components/Button';
import { InlineNotice } from '../../ui/InlineNotice';
import { InlineConfirm } from './InlineConfirm';

export interface MemoryProblemProps {
  /** `failed` is the request itself failing: nothing is known of the memory. */
  kind: Exclude<MemoryView['state'], 'absent' | 'ready'> | 'failed';
  onTryAgain: () => void;
  onStartFresh: () => Promise<void>;
}

/** A memory that cannot be shown: why, and the one thing that can be done about it. */
export function MemoryProblem({ kind, onTryAgain, onStartFresh }: MemoryProblemProps) {
  if (kind === 'locked' || kind === 'damaged') {
    return (
      <div className="flex flex-col gap-3 px-4 py-3">
        <InlineNotice tone="warning" live>
          Beekeeper cannot open its memory.{' '}
          {kind === 'locked'
            ? 'It was made for another user of Windows or on another PC, so it is left as it is.'
            : 'The memory file is damaged, so it is left as it is.'}
        </InlineNotice>
        <div>
          <InlineConfirm
            label="Start fresh"
            question="Start fresh? The old memory is put aside in a folder (not deleted) and Beekeeper begins with an empty one."
            confirmLabel="Start fresh"
            onConfirm={onStartFresh}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      <InlineNotice tone="warning" live>
        {kind === 'unavailable'
          ? 'Beekeeper cannot open its memory just now. Another program may be using the memory file.'
          : 'Beekeeper could not ask its memory just now.'}
      </InlineNotice>
      <div>
        <Button size="sm" icon="refresh" onClick={onTryAgain}>
          Try again
        </Button>
      </div>
    </div>
  );
}
