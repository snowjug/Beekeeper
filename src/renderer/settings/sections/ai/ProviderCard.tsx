import { SettingRow, SettingsGroup, StatusPill, ToggleRow } from '@renderer/components/forms';
import { showToast } from '@renderer/components/Toast';
import { isLoopbackUrl } from '@shared/ai/providers';
import { llmKeyName, type LlmProvider } from '@shared/ai/settings';
import { useController, useSectionUpdater, useView } from '../../context';
import { friendlyError } from '../../lib/errors';
import { placeOf, validateProviderField, whatIsMissing } from '../../lib/models';
import { TextField } from '../../ui/fields';
import { ConfirmButton } from '../../ui/ConfirmButton';
import { InlineNotice } from '../../ui/InlineNotice';
import { ConnectionTest } from './ConnectionTest';
import { ModelTraitRows } from './ModelTraitRows';
import { SecretField } from './SecretField';

/** One model the user added: what it is, where it runs, its key, what it can do, what it costs. */
export function ProviderCard({ provider }: { provider: LlmProvider }) {
  const controller = useController();
  const { ai, secrets } = useView();
  const update = useSectionUpdater('ai');
  const providers = ai.llmProviders;
  const keyHint = secrets.llmKeys[provider.id] ?? null;
  const place = placeOf(provider);
  const ownServer = isLoopbackUrl(provider.baseUrl);
  const missing = whatIsMissing(provider, keyHint);

  const change = (values: Partial<LlmProvider>): void =>
    update({
      llmProviders: providers.map((candidate) =>
        candidate.id === provider.id ? { ...candidate, ...values } : candidate,
      ),
    });

  /** The key goes first: a model that is gone must not leave its key behind. */
  const remove = async (): Promise<void> => {
    try {
      if (keyHint !== null) await controller.clearKey(llmKeyName(provider.id));
    } catch (error) {
      showToast({
        title: 'Could not remove the key',
        message: friendlyError(error, 'The model was kept. Try again in a moment.'),
        tone: 'error',
      });
      return;
    }
    update({
      llmProviders: providers.filter((candidate) => candidate.id !== provider.id),
      // A pick that names a model that is gone would only be ignored: better not to keep it.
      ...(ai.preferredFast === provider.id ? { preferredFast: '' } : {}),
      ...(ai.preferredDeliberate === provider.id ? { preferredDeliberate: '' } : {}),
    });
  };

  return (
    <SettingsGroup title={provider.label}>
      <ToggleRow
        label="Use this model"
        description="Only models that are switched on are asked."
        checked={provider.enabled}
        onChange={(enabled) => change({ enabled })}
        status={
          <StatusPill tone={place === 'this-pc' ? 'success' : 'info'}>
            {place === 'this-pc' ? 'On this PC' : 'In the cloud'}
          </StatusPill>
        }
        below={
          missing ? <InlineNotice tone={missing.tone}>{missing.text}</InlineNotice> : undefined
        }
      />
      <SettingRow label="Name" description="How it is called in Settings and in messages.">
        <TextField
          label={`Name of ${provider.label}`}
          value={provider.label}
          validate={(value) => validateProviderField('label', value)}
          onCommit={(label) => change({ label })}
        />
      </SettingRow>
      <SettingRow
        stacked
        label="Address"
        description="Where the server listens. Use https, or http for a server on this PC. A server on this PC keeps your questions on this PC, except for a model that it passes on to the cloud (Ollama's cloud models, which end in -cloud or :cloud)."
      >
        <TextField
          fullWidth
          mono
          inputMode="url"
          label={`Address of ${provider.label}`}
          value={provider.baseUrl}
          placeholder="http://localhost:11434/v1"
          validate={(value) => validateProviderField('baseUrl', value)}
          onCommit={(baseUrl) => change({ baseUrl })}
        />
      </SettingRow>
      <SettingRow label="Model" description="The model name the server knows.">
        <TextField
          mono
          label={`Model of ${provider.label}`}
          value={provider.model}
          placeholder="llama3.2"
          validate={(value) => validateProviderField('model', value)}
          onCommit={(model) => change({ model })}
        />
      </SettingRow>
      <SettingRow
        stacked
        label="API key"
        description={
          ownServer
            ? 'Only if your server asks for one. Stored encrypted on this PC; never shown again.'
            : 'Stored encrypted on this PC. It is never shown again.'
        }
      >
        <SecretField
          name={llmKeyName(provider.id)}
          label={`API key of ${provider.label}`}
          hint={keyHint}
        />
      </SettingRow>
      <ModelTraitRows
        name={provider.label}
        values={{
          tier: provider.tier,
          tools: provider.tools,
          vision: provider.vision,
          price: provider.price,
        }}
        onChange={change}
      />
      <ConnectionTest
        provider={provider.id}
        // Whether a key is needed goes by the address: a server on this PC needs none, also for a model that it passes on to the cloud.
        canTest={provider.enabled && (ownServer || keyHint !== null)}
        missingHint="Switch the model on, and add its key if it is in the cloud, to test it."
        signature={`${provider.baseUrl}|${provider.model}|${provider.enabled}|${keyHint ?? ''}`}
        description="Asks it one tiny question with the saved settings."
      />
      <SettingRow
        label="Remove this model"
        description="Forgets its settings and deletes its key from this PC."
      >
        <ConfirmButton
          label="Remove model"
          confirmLabel="Yes, remove the model"
          icon="trash-can"
          onConfirm={remove}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
