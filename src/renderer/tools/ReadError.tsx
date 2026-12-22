import { Button } from '@renderer/components/Button';
import { InlineNotice } from '@renderer/settings/ui/InlineNotice';

export interface ReadErrorProps {
  /** What could not be asked for, as a sentence: "Beekeeper could not ask for your workspaces just now." */
  title: string;
  /** What that means for the page, as a sentence: "Nothing here can be added or changed until it can." */
  description?: string;
  /** Asks again. The page stays where it is; the group moves the focus when the answer comes, as the button that was pressed is gone by then. */
  onRetry: () => void;
  /** An answer is awaited: the button says so, keeps the focus and does not ask twice. */
  retrying?: boolean;
}

/**
 * What a group of Settings > Tools shows in place of what it could not read, so that a read that failed is not left looking like one that is still under way: it says so as an alert, and asks again from the page.
 * The button stays (aria-disabled) while it asks again, so that the focus is not lost on it.
 */
export function ReadError({ title, description, onRetry, retrying = false }: ReadErrorProps) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      <InlineNotice tone="danger">
        {description === undefined ? title : `${title} ${description}`}
      </InlineNotice>
      <div>
        <Button
          size="sm"
          icon="refresh"
          aria-disabled={retrying ? true : undefined}
          onClick={() => {
            if (!retrying) onRetry();
          }}
        >
          {retrying ? 'Trying again...' : 'Try again'}
        </Button>
      </div>
    </div>
  );
}
