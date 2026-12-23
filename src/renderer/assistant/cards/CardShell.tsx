import { motion } from 'framer-motion';
import type { ReactNode } from 'react';
import type { Card } from '@shared/cards';
import { Button, IconButton } from '@renderer/components/Button';
import { Icon, type IconName } from '@renderer/components/Icon';
import { cardVariants } from '@renderer/motion/variants';
import { useController } from '../context';

export interface CardShellProps {
  card: Card;
  index: number;
  icon: IconName;
  title: string;
  /** What the header shows of the title, when the screen needs fewer words than a screen reader. */
  shown?: ReactNode;
  /** The title says nothing that the content does not: screen readers get it, the screen does not. */
  quiet?: boolean;
  /** Extra header controls (rendered before copy/open). */
  headerExtra?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * Shared chrome of every answer card: Copy / Open-in-browser (spec 4.1), staggered spring entrance,
 * floating surface, and the card's action buttons.
 */
export function CardShell({
  card,
  index,
  icon,
  title,
  shown,
  quiet = false,
  headerExtra,
  children,
  className = '',
}: CardShellProps) {
  const controller = useController();
  const actions = card.actions ?? [];
  const controls = (
    <>
      {headerExtra}
      {card.copyText ? (
        <IconButton
          size="sm"
          icon="copy"
          label="Copy"
          onClick={() => void controller.copyCard(card)}
        />
      ) : null}
      {card.openUrl ? (
        <IconButton
          size="sm"
          icon="external"
          label="Open in browser"
          onClick={() => void controller.openUrl(card.openUrl ?? '')}
        />
      ) : null}
    </>
  );
  const hasControls = Boolean(headerExtra || card.copyText || card.openUrl);

  return (
    <motion.section
      layout="position"
      variants={cardVariants}
      custom={index}
      initial="hidden"
      animate="visible"
      exit="exit"
      aria-label={title}
      className={`bk-glass-card relative rounded-[22px] text-fg ${className}`}
      data-card-kind={card.kind}
    >
      {quiet ? (
        <>
          <h2 className="sr-only">{title}</h2>
          {hasControls ? (
            <div className="absolute top-2 right-2 z-10 flex items-center gap-1">{controls}</div>
          ) : null}
        </>
      ) : (
        <header className="flex items-center gap-2 px-4 pt-2.5">
          <span className="text-accent-text">
            <Icon name={icon} size={16} />
          </span>
          <h2 className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-fg-muted">
            {shown ?? title}
          </h2>
          {controls}
        </header>
      )}
      <div className={`px-4 ${quiet ? `py-3.5 ${hasControls ? 'pr-20' : ''}` : 'pt-1.5 pb-3.5'}`}>
        {children}
      </div>
      {actions.length > 0 ? (
        <footer className="flex flex-wrap gap-2 px-4 pb-3.5">
          {actions.map((action) => (
            // A label wider than the card (a reminder names its item) takes more lines rather than losing its end.
            <Button
              key={`${action.type}-${action.label}`}
              size="sm"
              variant="secondary"
              wrap
              className="max-w-full"
              onClick={() => void controller.runAction(action)}
            >
              {action.label}
            </Button>
          ))}
        </footer>
      ) : null}
    </motion.section>
  );
}
