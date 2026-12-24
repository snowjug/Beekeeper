import { useState, type FormEvent } from 'react';
import { Button } from '@renderer/components/Button';
import { SelectField, SettingRow, SettingsGroup } from '@renderer/components/forms';
import { MAX_LLM_PROVIDERS } from '@shared/ai/settings';
import { useSectionUpdater, useView } from '../../context';
import { canAddProvider, PROVIDER_PRESETS, providerFromPreset } from '../../lib/models';
import { ProviderCard } from './ProviderCard';

const INPUT_CLASS =
  'h-9 min-w-0 rounded-control border border-line bg-sunken px-3 text-[14px] text-fg placeholder:text-fg-faint disabled:opacity-50';

const PRESET_OPTIONS = PROVIDER_PRESETS.map((preset) => ({
  value: preset.key,
  label: preset.title,
}));

function AddModel() {
  const { ai } = useView();
  const update = useSectionUpdater('ai');
  const providers = ai.llmProviders;
  const [presetKey, setPresetKey] = useState<string>(PROVIDER_PRESETS[0]?.key ?? 'ollama');
  const [name, setName] = useState('');
  const preset = PROVIDER_PRESETS.find((candidate) => candidate.key === presetKey);
  const full = !canAddProvider(providers.length);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (preset === undefined || full) return;
    update({ llmProviders: [...providers, providerFromPreset(preset, name, providers)] });
    setName('');
  };

  return (
    <SettingRow
      stacked
      label="Add a model"
      description={
        full
          ? `You can add up to ${MAX_LLM_PROVIDERS} models. Remove one to add another.`
          : (preset?.description ?? '')
      }
    >
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <SelectField
          label="Kind of model to add"
          value={presetKey}
          options={PRESET_OPTIONS}
          disabled={full}
          onChange={setPresetKey}
        />
        <input
          type="text"
          aria-label="Name of the new model (optional)"
          placeholder="Name (optional)"
          value={name}
          maxLength={60}
          disabled={full}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
          className={`${INPUT_CLASS} w-[200px]`}
        />
        <Button type="submit" size="sm" variant="primary" icon="plus" disabled={full}>
          Add model
        </Button>
      </form>
    </SettingRow>
  );
}

/**
 * The models Beekeeper may ask besides the Azure deployment above: any server that speaks the OpenAI chat
 * protocol, in the cloud or on this PC. A new one starts switched off, until it has been checked.
 */
export function LanguageModelsCard() {
  const { ai } = useView();
  const providers = ai.llmProviders;

  return (
    <>
      <SettingsGroup
        title="Language models"
        footer="Questions no command answers go to your models."
        more="Questions that no built-in command answers go to the models you add here (and to the Azure deployment above), and only to those. A model on this PC keeps them on this PC; a model in the cloud receives them, with your own key. With several, Beekeeper asks the one that suits the question and goes on to the next if one is down."
      >
        <AddModel />
        {providers.length === 0 ? (
          <SettingRow
            label="No models added yet"
            description={
              ai.localOnly
                ? 'Add a model on this PC.'
                : 'Without Azure, other questions are searched on the web.'
            }
            more={
              ai.localOnly
                ? 'Keep questions on this PC is on, so questions that no command answers are not answered until you add a model on this PC, and they are not searched on the web either.'
                : 'Without one, questions that no command answers are searched on the web instead, unless the Azure deployment above is set up.'
            }
          />
        ) : null}
      </SettingsGroup>
      {providers.map((provider) => (
        <ProviderCard key={provider.id} provider={provider} />
      ))}
    </>
  );
}
