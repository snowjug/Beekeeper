import { useEffect, useState } from 'react';
import {
  SelectField,
  SettingRow,
  SettingsGroup,
  ToggleRow,
  type SelectOption,
} from '@renderer/components/forms';
import type { LiveStatus, LiveUnavailable } from '@shared/ai/live';
import { AZURE_PROVIDER_ID } from '@shared/ai/settings';
import { useController, useSetter, useView } from '../../context';
import { TextField } from '../../ui/fields';
import { InlineNotice } from '../../ui/InlineNotice';

/** What has to be done before a live conversation can start. */
const NEEDS: Partial<Record<LiveUnavailable, string>> = {
  'mic-off': 'The microphone is off in Settings > Guardian.',
  'no-service': 'Choose a service.',
  'no-model': 'Type the realtime model or deployment of the service.',
  'bad-address': 'The address of the service cannot be used: it must be https (Settings > AI).',
  'no-key': 'The service has no key: add it in Settings > AI.',
  'local-only': 'This is a cloud service, and questions are kept on this PC (Settings > AI).',
  limit: 'Live speech cannot be counted against your monthly limit: it stays off while one is set.',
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
      footer="It ends after a minute of silence, after ten minutes at the latest, when the bar closes, and on Esc. It speaks the OpenAI Realtime protocol."
    >
      <div className="px-4 py-3">
        <InlineNotice icon="cloud">
          While a live conversation is on, the sound of your microphone is sent to the service you
          choose, which sends speech back. Beekeeper keeps none of it. The service bills you for it,
          and Beekeeper does not count it.
        </InlineNotice>
      </div>
      <ToggleRow
        label="Live conversation"
        description="The speaker button in the bar talks both ways at once: you can talk over an answer."
        checked={voice.liveConversation}
        disabled={!voice.liveConversation && !chosen}
        onChange={(on) => setVoice('liveConversation', on)}
      />
      <SettingRow
        label="Service"
        description="Azure OpenAI, or a service of Settings > AI that speaks the Realtime protocol."
      >
        <SelectField
          label="Live conversation service"
          value={voice.liveService}
          options={services}
          onChange={(id) => setVoice('liveService', id)}
        />
      </SettingRow>
      <SettingRow
        label="Realtime model"
        description="For example gpt-realtime; with Azure, the name of your realtime deployment."
      >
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
          The sound of your microphone would go to <strong>{status.host}</strong>.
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
