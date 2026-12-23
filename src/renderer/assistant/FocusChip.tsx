import { leftWords } from '@shared/hive/tools/focus/model';
import { Icon } from '@renderer/components/Icon';
import { useNow } from '@renderer/lib/useNow';
import { useController } from './context';
import { useAssistantStore } from './store';

const MINUTE = 60_000;

/**
 * Says in the bar, while focus mode is on, how long is left, with a button to end it. The time is worked out here from when it ends and looked at again once a minute; it is not a live region, so that the
 * minutes going by are not read out, and the button names what it does.
 */
export function FocusChip() {
  const controller = useController();
  const focus = useAssistantStore((state) => state.focus);
  const now = useNow(MINUTE, focus.active, focus.active ? focus.endsAt : 0);
  if (!focus.active) return null;
  return (
    <div
      role="group"
      aria-label="Focus mode"
      className="bk-float flex items-center gap-2 self-center rounded-full py-1 pr-1 pl-3 text-[12.5px] text-fg-muted"
    >
      <span className="text-accent-text">
        <Icon name="moon" size={14} />
      </span>
      <span className="flex-1">
        Focus: {leftWords(focus.endsAt - now)} left
        {focus.keeping === 'stopped' ? (
          <span className="text-fg-faint"> · Windows are not kept minimized</span>
        ) : null}
      </span>
      <button
        type="button"
        aria-label="End focus"
        onClick={() => void controller.endFocus()}
        className="rounded-control px-2 py-0.5 text-[12.5px] text-fg-muted transition-colors hover:bg-sunken hover:text-fg"
      >
        End
      </button>
    </div>
  );
}
