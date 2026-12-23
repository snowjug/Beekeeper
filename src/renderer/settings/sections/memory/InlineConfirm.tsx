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
  /**
   * What the question is about, as a value that is another one when it is not the same thing any more (for the list that is to be forgotten, the digest of
   * it). What it is when the button is pressed is what the question is asked about: that is what `onConfirm` is given, and never what it is when the answer
   * is yes, and a question that is open when it changes is withdrawn, so that what is confirmed is always what was asked. A question about nothing that can
   * change leaves it out.
   */
  about?: string;
  /** Runs after the yes, with what the question was about when it was asked. It must report its own failures. */
  onConfirm: (about: string) => Promise<void>;
  /** Said when the question was withdrawn because what it was about changed (not when it was given up, or answered). */
  onWithdrawn?: () => void;
  /** The question was taken back because it cannot be answered any more while the focus was in it: the caller gives the focus a place. */
  onDisabled?: () => void;
}

/**
 * A request that cannot be taken back, asked twice. The first press turns the button into the question, in the same place, with the
 * focus on Cancel (so that another press of Enter or Space does not do it); Escape and Cancel give it up, and the focus goes back to
 * the button. The question is withdrawn when what it is about is not there any more (`disabled`) or is not what it was when it was
 * asked (`about`); the focus goes back to the button then too, unless the user had already moved it elsewhere.
 */
export function InlineConfirm({
  label,
  icon,
  question,
  confirmLabel,
  disabled = false,
  about = '',
  onConfirm,
  onWithdrawn,
  onDisabled,
}: InlineConfirmProps) {
  // What the question was asked about: null while it is not asked.
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const questionId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  const mounted = useRef(true);
  // A request that is on its way was asked, and is answered, about what it was asked about: the change that it makes is not a reason to take it away.
  const withdrawn = asked !== null && !busy && asked !== about;
  const asking = asked !== null && !withdrawn;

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
    if (!disabled || !asking || busy) return;
    const held = group.current?.contains(document.activeElement) === true;
    setAsked(null);
    if (held) onDisabled?.();
  }, [disabled, asking, busy, onDisabled]);

  useEffect(() => {
    if (!withdrawn) return;
    setAsked(null);
    // The focus was on a button of the question, which is gone: it goes back to the button that asked. It stays where the user had put it otherwise.
    if (document.activeElement === null || document.activeElement === document.body) {
      trigger.current?.focus();
    }
    onWithdrawn?.();
  }, [withdrawn, onWithdrawn]);

  const giveUp = (): void => {
    returnFocus.current = true;
    setAsked(null);
  };

  /** Escape is "no" from either button. */
  const escape = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'Escape' || busy) return;
    event.stopPropagation();
    giveUp();
  };

  const confirm = async (what: string): Promise<void> => {
    setBusy(true);
    try {
      await onConfirm(what);
    } finally {
      if (mounted.current) {
        setBusy(false);
        returnFocus.current = true;
        setAsked(null);
      }
    }
  };

  if (asked === null || withdrawn) {
    return (
      <Button
        ref={trigger}
        size="sm"
        icon={icon}
        disabled={disabled}
        onClick={() => setAsked(about)}
      >
        {label}
      </Button>
    );
  }

  return (
    <div
      ref={group}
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
          onClick={() => void confirm(asked)}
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
