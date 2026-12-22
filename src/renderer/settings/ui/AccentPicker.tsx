import { useId } from 'react';
import { Icon } from '@renderer/components/Icon';
import { useRowDescription } from '@renderer/components/forms';
import {
  ACCENT_CHOICES,
  ACCENT_PRESETS,
  accentHex,
  inkOn,
  normalizeHex,
  type AccentChoice,
} from '@shared/appearance/accent';
import { TextField } from './fields';

const labelOf = (choice: AccentChoice): string =>
  choice === 'custom' ? 'Custom' : ACCENT_PRESETS[choice].label;

const notAColour = (value: string): string | null =>
  normalizeHex(value) === null
    ? 'Type a colour as a number sign and six digits, for example #3b82f6.'
    : null;

export interface AccentPickerProps {
  choice: AccentChoice;
  /** The colour that the user typed, as it is kept. */
  custom: string;
  onChoose: (choice: AccentChoice) => void;
  onType: (hex: string) => void;
}

/** The colours of the accent as a group of radios, each with its name and a swatch of the colour that it is made of; "Custom" has a field for that colour. */
export function AccentPicker({ choice, custom, onChoose, onType }: AccentPickerProps) {
  const group = useId();
  const describedBy = useRowDescription();
  return (
    <div className="flex flex-col gap-2.5">
      <div
        role="radiogroup"
        aria-label="Accent color"
        aria-describedby={describedBy}
        className="flex flex-wrap gap-2"
      >
        {ACCENT_CHOICES.map((id) => {
          const selected = id === choice;
          const hex = accentHex(id, custom);
          return (
            <label
              key={id}
              className={`flex cursor-pointer items-center gap-2 rounded-control border px-2.5 py-1.5 text-[13px] font-medium text-fg has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[color:var(--bk-focus)] ${
                selected ? 'border-accent bg-accent/10' : 'border-line bg-sunken'
              }`}
            >
              <input
                type="radio"
                name={group}
                value={id}
                checked={selected}
                onChange={() => onChoose(id)}
                className="sr-only"
              />
              {/* A swatch is never the only sign of a choice: the name is beside it, and a check mark is in the chosen one. */}
              <span
                aria-hidden
                data-testid={`swatch-${id}`}
                className="flex size-4 items-center justify-center rounded-full border border-line forced-colors:border-[CanvasText]"
                style={{ backgroundColor: hex, color: inkOn(hex) }}
              >
                {selected ? <Icon name="check" size={11} strokeWidth={3} /> : null}
              </span>
              {labelOf(id)}
            </label>
          );
        })}
      </div>
      {choice === 'custom' ? (
        <TextField
          label="Custom accent color"
          value={custom}
          // Nothing is taken while the digits are still being typed: three of them would be a colour of their own for a moment.
          debounceMs={0}
          validate={notAColour}
          onCommit={(value) => {
            const hex = normalizeHex(value);
            if (hex !== null) onType(hex);
          }}
        />
      ) : null}
    </div>
  );
}
