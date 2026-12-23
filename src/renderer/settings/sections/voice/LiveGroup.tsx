import { useEffect, useState } from 'react';
import {
  SelectField,
  SettingRow,
  SettingsGroup,
  ToggleRow,
  type SelectOption,
} from '@renderer/components/forms';
import { More } from '@renderer/components/More';
import type { LiveStatus, LiveUnavailable } from '@shared/ai/live';
import { AZURE_PROVIDER_ID } from '@shared/ai/settings';
import { useController, useSetter, useView } from '../../context';
import { TextField } from '../../ui/fields';
import { InlineNotice } from '../../ui/InlineNotice';

/** What has to be done before a live conversation can start. */
const NEEDS: Partial<Record<LiveUnavailable, string>> = {
  'mic-off': 'The microphone is off in Settings > Guardian.',
  'no-service': 'Choose a service.',
  'no-model': 'Type the realtime model or deployment.',
  'bad-address': 'The address must be https (Settings > AI).',
  'no-key': 'The service has no key: add it in Settings > AI.',
  'local-only': 'Off: questions are kept on this PC (Settings > AI).',
  limit: 'Off while a monthly spending limit is set.',
};

/** A live, both-ways-at-once conversation with a cloud speech model (LV-02). Off until the user turns it on. */
export function LiveGroup() {
  const view = useView();
  const { voice, ai, secrets } = view;
  const setVoice = useSetter('voice');
  const controller = useController();
  const [status, setStatus] = useState<LiveStatus | null>(null);

  // What main would do now is asked again whenever something that it reads changed.
  const read = JSON.stringify([
    voice.liveConversation,
    voice.liveService,
    voice.liveModel,
    ai.llmProviders,
    ai.openAiEndpoint,
    ai.localOnly,
    ai.monthlyLimitUsd,
    secrets,
    voice.microphoneAllowed,
  ]);
  useEffect(() => {
    let current = true;
    void controller.bridge
      .invoke('live:status')
      .then((next) => {
        if (current) setStatus(next);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [controller, read]);

  const services: SelectOption[] = [
    { value: '', label: 'Choose a service' },
    { value: AZURE_PROVIDER_ID, label: 'Azure OpenAI' },
    ...ai.llmProviders
      .filter((provider) => provider.enabled)
      .map((provider) => ({ value: provider.id, label: provider.label })),
  ];
  const needs = status?.reason ? NEEDS[status.reason] : undefined;
  const chosen = voice.liveService !== '' && voice.liveModel !== '';

  return (
    <SettingsGroup
      title="Live conversation"
      footer="Esc ends it."
      more="It ends after a minute of silence, after ten minutes at the latest, when the bar closes, and on Esc. It speaks the OpenAI Realtime protocol."
    >
      <div className="px-4 py-3">
        <InlineNotice icon="cloud">
          While it runs, your mic audio goes to the service, which bills you.
          <More about="live conversation">
            While a live conversation is on, the sound of your microphone is sent to the service you
            choose, which sends speech back. Beekeeper keeps none of it. The service bills you for
            it, and Beekeeper does not count it.
          </More>
        </InlineNotice>
      </div>
      <ToggleRow
        label="Live conversation"
        description="The bar's speaker button: talk both ways at once."
        checked={voice.liveConversation}
        disabled={!voice.liveConversation && !chosen}
        onChange={(on) => setVoice('liveConversation', on)}
      />
      <SettingRow label="Service" description="Azure OpenAI or a Realtime service.">
        <SelectField
          label="Live conversation service"
          value={voice.liveService}
          options={services}
          onChange={(id) => setVoice('liveService', id)}
        />
      </SettingRow>
      <SettingRow label="Realtime model" description="For Azure, your deployment name.">
        <TextField
          label="Realtime model or deployment"
          value={voice.liveModel}
          placeholder="gpt-realtime"
          mono
          onCommit={(model) => setVoice('liveModel', model.trim())}
        />
      </SettingRow>
      {status?.host != null ? (
        <p className="px-4 pb-3 text-[13px] text-fg-muted">
          Audio would go to <strong>{status.host}</strong>.
        </p>
      ) : null}
      {needs ? (
        <div className="px-4 pb-3">
          <InlineNotice tone="warning">{needs}</InlineNotice>
        </div>
      ) : null}
    </SettingsGroup>
  );
}
