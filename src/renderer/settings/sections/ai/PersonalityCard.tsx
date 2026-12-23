import { SelectField, SettingRow, SettingsGroup } from '@renderer/components/forms';
import {
  MAX_INSTRUCTIONS,
  PERSONALITIES,
  PERSONALITY_INFO,
  type Personality,
} from '@shared/ai/style';
import { useSetter, useView } from '../../context';
import { TextAreaField } from '../../ui/fields';

const PERSONALITY_OPTIONS = PERSONALITIES.map((value) => ({
  value,
  label: PERSONALITY_INFO[value].label,
}));

function isPersonality(value: string): value is Personality {
  return PERSONALITIES.some((personality) => personality === value);
}

/** How the answers of a language model sound: a personality, and what the user wants it to always know or do. */
export function PersonalityCard() {
  const { ai } = useView();
  const setAi = useSetter('ai');

  return (
    <SettingsGroup
      title="Personality and instructions"
      footer="Used when a language model answers."
      more="They apply when a language model answers. Commands such as the calculator, timers and unit conversion do not use them, and nothing written here changes what Beekeeper is allowed to do on your PC."
    >
      <SettingRow label="Personality" description={PERSONALITY_INFO[ai.personality].description}>
        <SelectField
          label="Personality"
          value={ai.personality}
          options={PERSONALITY_OPTIONS}
          onChange={(value) => {
            if (isPersonality(value)) setAi('personality', value);
          }}
        />
      </SettingRow>
      <SettingRow
        stacked
        label="Your instructions"
        description="Sent with every question. No passwords here."
        more="What Beekeeper should always know or do, for example “Answer in simple English” or “I live in Pune, so use Celsius”. They are sent with every question to the model that answers, so keep passwords and other secrets out."
      >
        <TextAreaField
          label="Your instructions"
          value={ai.instructions}
          maxLength={MAX_INSTRUCTIONS}
          rows={5}
          placeholder="For example: Answer in simple English. I live in Pune, so use Celsius and kilometres."
          onCommit={(text) => setAi('instructions', text)}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
