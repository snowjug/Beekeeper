import { useId } from 'react';
import { Button } from '@renderer/components/Button';

/**
 * What the page shows while the memory is off: that it is, and nothing of what is kept. The memory is not read for this page either,
 * until the user asks to look at it (to forget what is kept, which is theirs to do whether or not the memory is on).
 */
export function MemoryOff({ onShow }: { onShow: () => void }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <h2
        id={headingId}
        className="mb-2 px-1 text-[12px] font-semibold tracking-wide text-fg-muted uppercase [overflow-wrap:anywhere]"
      >
        What Beekeeper remembers
      </h2>
      <div className="bk-glass-card flex flex-col gap-3 rounded-card px-4 py-3">
        <p className="text-[13px] leading-5 text-fg-muted">
          Memory is off. The assistant neither reads nor writes it, and this page does not read it
          either.
        </p>
        <div>
          <Button size="sm" onClick={onShow}>
            Show what is kept
          </Button>
        </div>
      </div>
    </section>
  );
}
