import { Button } from '@renderer/components/Button';
import {
  KeyCombo,
  SelectField,
  SettingRow,
  SettingsGroup,
  ToggleRow,
  type SelectOption,
} from '@renderer/components/forms';
import { useController, useSetter, useView } from '../context';
import { validateSaveFolder } from '../lib/validation';
import { TextField } from '../ui/fields';
import { FeatureList, type FeatureItem } from '../ui/FeatureList';
import { InlineNotice } from '../ui/InlineNotice';
import { LinkButton } from '../ui/LinkButton';
import { SectionPage } from '../ui/SectionPage';

const DISMISS_SECONDS: readonly number[] = [0, 5, 10, 20, 30, 60];

/** The fixed choices, plus the saved value when it is not one of them (so it is never shown wrong). */
function dismissOptions(current: number): SelectOption[] {
  const seconds = DISMISS_SECONDS.includes(current)
    ? DISMISS_SECONDS
    : [...DISMISS_SECONDS, current].sort((a, b) => a - b);
  return seconds.map((value) => ({
    value: String(value),
    label: value === 0 ? 'Never' : `${value} seconds`,
  }));
}

const STEPS: readonly FeatureItem[] = [
  { icon: 'edit', title: 'Edit' },
  { icon: 'pin', title: 'Pin to screen' },
  { icon: 'copy', title: 'Copy' },
  { icon: 'external', title: 'Share' },
  { icon: 'download', title: 'Save' },
  { icon: 'sparkle', title: 'Photo assist', text: 'Reads text, hides card numbers.' },
];

export function CaptureSection() {
  const controller = useController();
  const view = useView();
  const { capture } = view;
  const setCapture = useSetter('capture');
  const goesNowhere = !capture.openStudio && !capture.autoSave && !capture.autoCopy;

  return (
    <SectionPage section="capture">
      <SettingsGroup title="After you capture">
        <ToggleRow
          label="Open the preview"
          description="Mark up, pin or share it."
          checked={capture.openStudio}
          onChange={(on) => setCapture('openStudio', on)}
          below={
            goesNowhere ? (
              <InlineNotice tone="warning">
                All three are off, so a screenshot would be thrown away.
              </InlineNotice>
            ) : undefined
          }
        />
        <ToggleRow
          label="Glow frame"
          checked={capture.glowFrame}
          disabled={!capture.openStudio}
          onChange={(on) => setCapture('glowFrame', on)}
        />
        <ToggleRow
          label="Save automatically"
          description="Into the folder below."
          checked={capture.autoSave}
          onChange={(on) => setCapture('autoSave', on)}
        />
        <ToggleRow
          label="Copy automatically"
          checked={capture.autoCopy}
          onChange={(on) => setCapture('autoCopy', on)}
        />
        <ToggleRow
          label="Shutter sound"
          checked={capture.shutterSound}
          onChange={(on) => setCapture('shutterSound', on)}
          below={
            capture.shutterSound && !view.voice.earcons ? (
              <InlineNotice
                action={
                  <LinkButton onClick={() => controller.navigate('voice')}>Open Voice</LinkButton>
                }
              >
                Sound effects are off.
              </InlineNotice>
            ) : undefined
          }
        />
        <SettingRow label="Close the preview by itself">
          <SelectField
            label="Close the preview by itself"
            value={String(capture.dismissAfterSeconds)}
            options={dismissOptions(capture.dismissAfterSeconds)}
            onChange={(seconds) => setCapture('dismissAfterSeconds', Number(seconds))}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="Saving">
        <SettingRow stacked label="Screenshots folder" description="Empty: Pictures\Beekeeper.">
          <TextField
            label="Screenshots folder"
            value={capture.saveFolder}
            placeholder="Pictures\Beekeeper"
            fullWidth
            mono
            debounceMs={0}
            validate={validateSaveFolder}
            onCommit={(folder) => setCapture('saveFolder', folder)}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="Shortcut">
        <SettingRow label="Take a screenshot">
          <div className="flex items-center gap-3">
            <KeyCombo accelerator={view.hotkeys.capture} />
            <LinkButton icon="chevron-right" onClick={() => controller.navigate('hotkeys')}>
              Change shortcut
            </LinkButton>
          </div>
        </SettingRow>
        <SettingRow label="Try it">
          <Button
            size="sm"
            icon="screenshot"
            onClick={() =>
              void controller.run('Could not take the screenshot', (bridge) =>
                bridge.invoke('capture:start', {}),
              )
            }
          >
            Take a screenshot now
          </Button>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="How it works">
        <FeatureList items={STEPS} />
      </SettingsGroup>
    </SectionPage>
  );
}
