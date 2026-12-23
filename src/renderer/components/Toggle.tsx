import { motion } from 'framer-motion';
import { spring } from '@renderer/motion/tokens';

export interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Accessible name for the switch. */
  label: string;
  disabled?: boolean;
  id?: string;
}

const TRACK_WIDTH = 44;
const KNOB = 20;
const PADDING = 2;

/** How the knob follows a press on the switch. */
const KNOB_VARIANTS = { pressed: { scaleX: 1.12 } };

/** Accessible switch with a spring-loaded knob. */
export function Toggle({ checked, onChange, label, disabled = false, id }: ToggleProps) {
  return (
    <motion.button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      // The press is the switch's, and not the knob's: Motion makes an element that has the gesture a stop for Tab, and the
      // knob is only there to be seen.
      whileTap="pressed"
      className={`relative inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full border border-line transition-colors duration-[var(--bk-dur-base)] disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? 'border-transparent bg-accent' : 'bg-sunken'
      }`}
      style={{ width: TRACK_WIDTH }}
    >
      <motion.span
        aria-hidden
        // The knob is white on the sunken track, and, on a switch that is on, whatever shows on the accent (white, unless the accent is very light).
        className={`absolute rounded-full shadow-soft ${checked ? 'bg-accent-knob' : 'bg-white'}`}
        style={{ width: KNOB, height: KNOB, left: PADDING }}
        initial={false}
        animate={{ x: checked ? TRACK_WIDTH - KNOB - PADDING * 2 - 2 : 0 }}
        variants={KNOB_VARIANTS}
        transition={spring.bouncy}
      />
    </motion.button>
  );
}
