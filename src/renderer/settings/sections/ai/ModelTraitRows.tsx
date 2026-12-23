import { SelectField, SettingRow, ToggleRow } from '@renderer/components/forms';
import type { ModelPrice, ReasoningTier } from '@shared/ai/providers';
import { formatPrice, isTier, parsePrice, TIER_OPTIONS } from '../../lib/models';
import { TextField } from '../../ui/fields';

export interface ModelTraits {
  tier: ReasoningTier;
  vision: boolean;
  price: ModelPrice | null;
  /** Only the models the user added can say this; the Azure deployment always can. */
  tools?: boolean;
}

export interface ModelTraitRowsProps {
  /** How the model is called in the labels read to a screen reader: "Ollama" for "Price of Ollama". */
  name: string;
  values: ModelTraits;
  onChange: (values: Partial<ModelTraits>) => void;
}

/** What a model is best for, what it can do and what it costs: the same rows for every language model. */
export function ModelTraitRows({ name, values, onChange }: ModelTraitRowsProps) {
  return (
    <>
      <SettingRow label="Best for">
        <SelectField
          label={`What ${name} is best for`}
          value={values.tier}
          options={TIER_OPTIONS}
          onChange={(value) => {
            if (isTier(value)) onChange({ tier: value });
          }}
        />
      </SettingRow>
      {values.tools === undefined ? null : (
        <ToggleRow
          label="Can use tools"
          description="Needed for tasks with several steps."
          more="Needed for tasks with several steps: only a model that can call Beekeeper's commands can plan them."
          checked={values.tools}
          onChange={(tools) => onChange({ tools })}
        />
      )}
      <ToggleRow
        label="Can see pictures"
        description="Needed for Circle to Search and the screen."
        more="Needed to answer questions about what you circle with Circle to Search, and for tasks that use the screen, which send it pictures."
        checked={values.vision}
        onChange={(vision) => onChange({ vision })}
      />
      <SettingRow
        label="Price"
        description="US$ per million tokens: in / out."
        more="US dollars per million tokens, input then output, from the provider's price list. Needed to count it against a spending limit."
      >
        <TextField
          label={`Price of ${name}`}
          value={formatPrice(values.price)}
          placeholder="0.15 / 0.60"
          validate={(value) => {
            const parsed = parsePrice(value);
            return parsed.ok ? null : parsed.message;
          }}
          onCommit={(value) => {
            const parsed = parsePrice(value);
            if (parsed.ok) onChange({ price: parsed.price });
          }}
        />
      </SettingRow>
    </>
  );
}
