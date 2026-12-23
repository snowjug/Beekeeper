import type { RecordingView } from '@shared/hive/workflowRecording';
import { Button } from '@renderer/components/Button';
import { More } from '@renderer/components/More';
import { pluralize } from '../../lib/format';

export interface RecordingPanelProps {
  recording: RecordingView | null;
  /** Nothing can be asked now: something is asked about, or a private session is on. */
  disabled: boolean;
  onRecord: () => void;
  onReview: () => void;
  onDiscard: () => void;
}

/** A workflow learned by watching (LE-01, LE-02): a button that asks to record, and while there is a recording what it has noticed, with Stop and review and Discard. */
export function RecordingPanel({
  recording,
  disabled,
  onRecord,
  onReview,
  onDiscard,
}: RecordingPanelProps) {
  if (recording === null) {
    return (
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1 text-[12px] leading-[18px] text-fg-muted">
          Or record it: programs, volume, brightness, dark mode.
          <More about="recording">
            Beekeeper notes the programs that you open and your changes to the volume, the
            brightness and dark mode, and you check the steps before anything is kept.
          </More>
        </div>
        <Button size="sm" disabled={disabled} onClick={onRecord}>
          Record what you do…
        </Button>
      </div>
    );
  }
  const watching = recording.state === 'recording';
  const noticed =
    recording.apps === 0
      ? 'No program yet.'
      : `${pluralize(recording.apps, 'program')} noticed so far.`;
  return (
    <div
      role="group"
      aria-label="Recording"
      className="flex flex-wrap items-center gap-3 rounded-control border border-line bg-sunken px-3 py-2.5"
    >
      <p role="status" className="min-w-0 flex-1 text-[13px] leading-5 text-fg">
        {watching
          ? `Recording what you do. ${noticed}`
          : `A recording waits to be reviewed. ${pluralize(recording.apps, 'program')} noticed.`}
      </p>
      <Button size="sm" variant="primary" disabled={disabled} onClick={onReview}>
        {watching ? 'Stop and review…' : 'Review…'}
      </Button>
      <Button size="sm" variant="ghost" onClick={onDiscard}>
        Discard
      </Button>
    </div>
  );
}
