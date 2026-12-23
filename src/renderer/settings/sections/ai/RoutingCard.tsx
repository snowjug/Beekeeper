import {
  Segmented,
  SelectField,
  SettingRow,
  SettingsGroup,
  ToggleRow,
} from '@renderer/components/forms';
import { useSetter, useView } from '../../context';
import {
  ANSWER_MODE_OPTIONS,
  favouriteOptions,
  favouriteValue,
  hasModelOnThisPc,
} from '../../lib/routing';
import { InlineNotice } from '../../ui/InlineNotice';

/** How Beekeeper chooses between the models that are set up: quick or careful, a favourite, and what may leave this PC. */
export function RoutingCard() {
  const { ai } = useView();
  const setAi = useSetter('ai');
  const fastOptions = favouriteOptions(ai, ai.preferredFast);
  const carefulOptions = favouriteOptions(ai, ai.preferredDeliberate);

  return (
    <SettingsGroup
      title="Choosing a model"
      footer="Beekeeper asks your favourite first. After that it asks the models that suit the kind of answer best and, among those, the ones on this PC and then the cheaper ones. When one fails it moves on to the next and says so on the answer. A model that cannot do what a task needs, such as look at a picture, is not asked for it."
    >
      <SettingRow
        label="Answers"
        description="Quick answers ask quick models first. Careful thinking asks the models made for it first, and takes longer."
      >
        <Segmented
          label="How Beekeeper answers"
          value={ai.answerMode}
          options={ANSWER_MODE_OPTIONS}
          onChange={(mode) => setAi('answerMode', mode)}
        />
      </SettingRow>
      <SettingRow
        label="Favourite for quick answers"
        description="Asked first for quick answers. “Choose for me” lets Beekeeper decide."
      >
        <SelectField
          label="Favourite model for quick answers"
          value={favouriteValue(fastOptions, ai.preferredFast)}
          options={fastOptions}
          onChange={(id) => setAi('preferredFast', id)}
        />
      </SettingRow>
      <SettingRow
        label="Favourite for careful thinking"
        description="Asked first when Beekeeper should think longer."
      >
        <SelectField
          label="Favourite model for careful thinking"
          value={favouriteValue(carefulOptions, ai.preferredDeliberate)}
          options={carefulOptions}
          onChange={(id) => setAi('preferredDeliberate', id)}
        />
      </SettingRow>
      <ToggleRow
        label="Keep questions on this PC"
        description="Only models on this PC are asked. Nothing you ask is sent to a cloud model, even when the others fail."
        checked={ai.localOnly}
        onChange={(on) => setAi('localOnly', on)}
        below={
          ai.localOnly && !hasModelOnThisPc(ai) ? (
            <InlineNotice tone="warning">
              No model on this PC is switched on, so questions that need a language model will not
              be answered. Add one under Language models.
            </InlineNotice>
          ) : undefined
        }
      />
    </SettingsGroup>
  );
}
