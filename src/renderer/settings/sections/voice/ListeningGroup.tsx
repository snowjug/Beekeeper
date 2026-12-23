import { Button } from '@renderer/components/Button';
import { SettingRow, SettingsGroup, StatusPill, ToggleRow } from '@renderer/components/forms';
import { formatBytes } from '@renderer/lib/format';
import { modelManifest } from '@shared/models';
import { bargeInAvailable } from '@shared/voiceEngines';
import { shownWakePhrase } from '@shared/wake/phrase';
import { useController, useSettingsStore, useSetter, useView } from '../../context';
import { describeModel, describeWake } from '../../lib/describe';
import { formatPercent } from '../../lib/format';
import { validateWakePhrase } from '../../lib/validation';
import { InlineNotice } from '../../ui/InlineNotice';
import { TextField } from '../../ui/fields';

const MODEL_ACTION = {
  download: 'Download offline model',
  resume: 'Resume download',
  retry: 'Retry download',
} as const;

/** Wake word needs the offline model: explain why the switch is locked and offer the download. */
function ModelRequired() {
  const controller = useController();
  const model = useSettingsStore((state) => state.model);
  if (model === null || model.state === 'ready') return null;
  const summary = describeModel(model, modelManifest.sizeBytes);

  if (summary.downloading) {
    return (
      <InlineNotice live>
        Downloading the offline model... {formatPercent(summary.fraction ?? 0)}
      </InlineNotice>
    );
  }
  return (
    <InlineNotice
      tone="warning"
      action={
        summary.primary ? (
          <Button
            size="sm"
            variant="primary"
            icon="download"
            onClick={() => void controller.ensureModel()}
          >
            {MODEL_ACTION[summary.primary]}
          </Button>
        ) : undefined
      }
    >
      The wake word needs the small offline model ({formatBytes(modelManifest.sizeBytes)}).
    </InlineNotice>
  );
}

/** How a conversation starts: push-to-talk and the hands-free wake word. */
export function ListeningGroup() {
  const view = useView();
  const { voice } = view;
  const setVoice = useSetter('voice');
  const model = useSettingsStore((state) => state.model);
  const wake = useSettingsStore((state) => state.wake);
  const wakeSummary = describeWake(wake, voice.wakeWord, voice.wakePhrase);
  const modelReady = model?.state === 'ready';
  const needsModel = model !== null && !modelReady;
  const wakeDetail = wakeSummary?.detail ?? null;

  return (
    <SettingsGroup title="Listening">
      <ToggleRow
        label="Push-to-talk"
        description={
          voice.pushToTalk
            ? `Hold ${view.hotkeys.assistant} while you talk.`
            : `Press ${view.hotkeys.assistant}, then talk.`
        }
        checked={voice.pushToTalk}
        onChange={(on) => setVoice('pushToTalk', on)}
      />
      <ToggleRow
        label={`Wake word \u201c${shownWakePhrase(voice.wakePhrase)}\u201d`}
        description="Hands-free. Runs on this PC."
        more="Say it to start listening hands-free. Off by default; it runs offline and keeps the microphone open while armed."
        checked={voice.wakeWord}
        disabled={!modelReady && !voice.wakeWord}
        onChange={(on) => setVoice('wakeWord', on)}
        status={
          wakeSummary ? <StatusPill tone={wakeSummary.tone}>{wakeSummary.label}</StatusPill> : null
        }
        below={
          needsModel || wakeDetail ? (
            <div className="space-y-2.5">
              <ModelRequired />
              {wakeDetail ? (
                <p className="text-[12.5px] leading-[18px] text-fg-muted">{wakeDetail}</p>
              ) : null}
            </div>
          ) : undefined
        }
      />
      <SettingRow label="Wake phrase" description="2–4 words. Empty: Hey Beekeeper.">
        <TextField
          label="Wake phrase"
          value={voice.wakePhrase}
          placeholder="Hey Beekeeper"
          validate={validateWakePhrase}
          onCommit={(phrase) => setVoice('wakePhrase', phrase)}
        />
      </SettingRow>
      <ToggleRow
        label="Pause wake word on battery saver"
        checked={voice.wakeWordPauseOnBatterySaver}
        disabled={!voice.wakeWord}
        onChange={(on) => setVoice('wakeWordPauseOnBatterySaver', on)}
      />
      <ToggleRow
        label="Interrupt by talking"
        description={
          bargeInAvailable(voice)
            ? 'Talk over a reply to stop it. Headphones help.'
            : 'Needs the natural voice.'
        }
        more={
          bargeInAvailable(voice)
            ? 'In a voice conversation, start talking while Beekeeper speaks to cut its answer. The microphone stays open while it speaks, so use headphones if you can: speakers can make it hear itself.'
            : 'In a voice conversation, start talking while Beekeeper speaks to cut its answer. It works only with the natural voice: choose it under Assistant voice.'
        }
        // With another voice the switch does nothing, so it is shown off, whatever it was set to under the natural voice.
        checked={voice.bargeIn && bargeInAvailable(voice)}
        disabled={!bargeInAvailable(voice)}
        onChange={(on) => setVoice('bargeIn', on)}
      />
    </SettingsGroup>
  );
}
