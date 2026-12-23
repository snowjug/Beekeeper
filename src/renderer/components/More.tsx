import type { ReactNode } from 'react';
import { Icon } from './Icon';

/** The long version of a line, closed until it is asked for: a screen shows one short line and this. */
export function More({ about, children }: { about: string; children: ReactNode }) {
  return (
    <details className="group mt-0.5">
      <summary
        aria-label={`More about ${about}`}
        className="inline-flex cursor-pointer list-none items-center gap-0.5 rounded-[6px] text-[12px] leading-[18px] font-semibold text-accent-text hover:underline [&::-webkit-details-marker]:hidden"
      >
        More
        <Icon name="chevron-down" size={12} className="group-open:rotate-180" />
      </summary>
      <div className="mt-1 flex flex-col gap-1 text-[12.5px] leading-[18px] text-fg-muted [overflow-wrap:anywhere]">
        {children}
      </div>
    </details>
  );
}
