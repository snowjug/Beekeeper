import type { ReactNode } from 'react';
import { Icon, type IconName } from '@renderer/components/Icon';
import { More } from '@renderer/components/More';

export interface FeatureItem {
  icon: IconName;
  title: string;
  /** At most a few words; most titles need none. */
  text?: ReactNode;
  /** The long version, behind "More". */
  more?: ReactNode;
}

/** A short "how it works" list: round icon, title and, where the title is not enough, a few words. */
export function FeatureList({ items }: { items: readonly FeatureItem[] }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((item) => (
        <li key={item.title} className="flex items-center gap-3 px-4 py-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sunken text-accent-text">
            <Icon name={item.icon} size={16} />
          </span>
          <div className="min-w-0">
            <p className="text-[14px] leading-5 font-medium text-fg">{item.title}</p>
            {item.text ? (
              <p className="mt-0.5 text-[12.5px] leading-[18px] text-fg-muted">{item.text}</p>
            ) : null}
            {item.more ? <More about={item.title}>{item.more}</More> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
