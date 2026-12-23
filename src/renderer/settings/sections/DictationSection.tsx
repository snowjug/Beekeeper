import {
  KeyCombo,
  SelectField,
  SettingRow,
  SettingsGroup,
  ToggleRow,
  type SelectOption,
} from '@renderer/components/forms';
import { useController, useSetter, useSettingsStore, useView } from '../context';
import { describeDictationNotice, resolveFor } from '../lib/engines';
import { SliderField } from '../ui/fields';
import { FeatureList, type FeatureItem } from '../ui/FeatureList';
import { InlineNotice } from '../ui/InlineNotice';
import { LinkButton } from '../ui/LinkButton';
import { SectionPage } from '../ui/SectionPage';

const LANGUAGES: readonly SelectOption[] = [
  { value: 'inherit', label: 'Same as Voice' },
  { value: 'auto', label: 'Auto (English + Hindi)' },
  { value: 'en', label: 'English (India)' },
  { value: 'hi', label: 'Hindi' },
];

const METHODS: readonly SelectOption[] = [
  { value: 'type', label: 'Type with the keyboard' },
  { value: 'paste', label: 'Paste' },
];

function isLanguage(value: string): value is 'inherit' | 'auto' | 'en' | 'hi' {
  return LANGUAGES.some((language) => language.value === value);
}

function isMethod(value: string): value is 'type' | 'paste' {
  return METHODS.some((method) => method.value === value);
}

function formatSeconds(seconds: number): string {
  return `${seconds.toFixed(1)} s`;
}

const STEPS: readonly FeatureItem[] = [
  { icon: 'edit', title: 'Click where the text should go' },
  { icon: 'mic', title: 'Press the shortcut and talk' },
  { icon: 'check', title: 'Pause when you are done' },
  { icon: 'sparkle', title: 'Say “comma” or “new line”' },
];

export function DictationSection() {
  const controller = useController();
  const view = useView();
  const { dictation } = view;
  const setDictation = useSetter('dictation');
  const speech = useSettingsStore((state) => state.speech);
  const model = useSettingsStore((state) => state.model);
  const notice = describeDictationNotice(view, resolveFor(view, speech, model));

  return (
    <SectionPage section="dictation">
      <SettingsGroup title="Dictation anywhere">
        <ToggleRow
          label="Dictation"
          description="Speak, and it types into any app."
          checked={dictation.enabled}
          onChange={(on) => setDictation('enabled', on)}
          below={
            notice ? (
              <InlineNotice
                tone={notice.tone}
                action={
                  <LinkButton onClick={() => controller.navigate('voice')}>Open Voice</LinkButton>
                }
              >
                {notice.text}
              </InlineNotice>
            ) : undefined
          }
        />
        <SettingRow label="Language">
          <SelectField
            label="Dictation language"
            value={dictation.language}
            options={LANGUAGES}
            onChange={(language) => {
              if (isLanguage(language)) setDictation('language', language);
            }}
          />
        </SettingRow>
        <SettingRow
          label="How the text is entered"
          description="Paste is faster; uses the clipboard."
        >
          <SelectField
            label="How the text is entered"
            value={dictation.method}
            options={METHODS}
            onChange={(method) => {
              if (isMethod(method)) setDictation('method', method);
            }}
          />
        </SettingRow>
        <SettingRow label="Stop after silence">
          <SliderField
            label="Stop after silence"
            value={dictation.silenceSeconds}
            min={0.8}
            max={8}
            step={0.1}
            format={formatSeconds}
            onCommit={(seconds) => setDictation('silenceSeconds', Math.round(seconds * 10) / 10)}
          />
        </SettingRow>
        <ToggleRow
          label="Spoken punctuation"
          description="“Comma” becomes a comma."
          checked={dictation.spokenPunctuation}
          onChange={(on) => setDictation('spokenPunctuation', on)}
        />
      </SettingsGroup>

      <SettingsGroup title="Shortcut">
        <SettingRow label="Start dictating">
          <div className="flex items-center gap-3">
            <KeyCombo accelerator={view.hotkeys.dictation} />
            <LinkButton icon="chevron-right" onClick={() => controller.navigate('hotkeys')}>
              Change shortcut
            </LinkButton>
          </div>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="How it works">
        <FeatureList items={STEPS} />
      </SettingsGroup>
    </SectionPage>
  );
}
