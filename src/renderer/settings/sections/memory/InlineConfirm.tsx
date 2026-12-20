import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@renderer/components/Button';
import type { IconName } from '@renderer/components/Icon';

export interface InlineConfirmProps {
  /** What the button says before it is pressed. */
  label: string;
  icon?: IconName;
  /** The question that the button turns into: it is answered with `confirmLabel` or with Cancel. */
  question: string;
  confirmLabel: string;
  disabled?: boolean;
  /** Runs after the yes. It must report its own failures. */
  onConfirm: () => Promise<void>;
}

/**
 * A request that cannot be taken back, asked twice. The first press turns the button into the question, in the same place, with the
 * focus on Cancel (so that another press of Enter or Space does not do it); Escape and Cancel give it up, and the focus goes back to
 * the button. The question is withdrawn when what it is about is not there any more (`disabled`).
 */
export function InlineConfirm({
  label,
  icon,
  question,
  confirmLabel,
  disabled = false,
  onConfirm,
}: InlineConfirmProps) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const questionId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (asking) {
      cancel.current?.focus();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus();
    }
  }, [asking]);

  useEffect(() => {
    if (disabled && asking && !busy) setAsking(false);
  }, [disabled, asking, busy]);

  const giveUp = (): void => {
    returnFocus.current = true;
    setAsking(false);
  };

  /** Escape is "no" from either button. */
  const escape = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'Escape' || busy) return;
    event.stopPropagation();
    giveUp();
  };

  const confirm = async (): Promise<void> => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      if (mounted.current) {
        setBusy(false);
        returnFocus.current = true;
        setAsking(false);
      }
    }
  };

  if (!asking) {
    return (
      <Button
        ref={trigger}
        size="sm"
        icon={icon}
        disabled={disabled}
        onClick={() => setAsking(true)}
      >
        {label}
      </Button>
    );
  }

  return (
    <div
      role="group"
      aria-labelledby={questionId}
      className="flex flex-wrap items-center gap-x-3 gap-y-2"
    >
      <p id={questionId} className="min-w-0 text-[13px] leading-5 text-fg [overflow-wrap:anywhere]">
        {question}
      </p>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="danger"
          disabled={busy}
          onClick={() => void confirm()}
          onKeyDown={escape}
        >
          {confirmLabel}
        </Button>
        <Button
          ref={cancel}
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-describedby={questionId}
          onClick={giveUp}
          onKeyDown={escape}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
