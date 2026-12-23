import { Button } from '@renderer/components/Button';
import {
  Segmented,
  SelectField,
  SettingRow,
  SettingsGroup,
  ToggleRow,
  type SegmentedOption,
} from '@renderer/components/forms';
import { useController, useSettingsStore, useSetter, useView } from '../context';
import { validateCity } from '../lib/validation';
import { AccentPicker } from '../ui/AccentPicker';
import { TextField } from '../ui/fields';
import { SectionPage } from '../ui/SectionPage';

const THEMES: readonly SegmentedOption<'system' | 'light' | 'dark'>[] = [
  { value: 'system', label: 'System', icon: 'display' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
];

const UNITS: readonly SegmentedOption<'metric' | 'imperial'>[] = [
  { value: 'metric', label: 'Metric' },
  { value: 'imperial', label: 'Imperial' },
];

const LOCATION_MODES: readonly SegmentedOption<'auto' | 'manual'>[] = [
  { value: 'auto', label: 'Auto (by IP)' },
  { value: 'manual', label: 'Manual' },
];

const LANGUAGES = [{ value: 'en-US', label: 'English (United States)' }];

export function GeneralSection() {
  const controller = useController();
  const { general } = useView();
  const portable = useSettingsStore((state) => state.info?.portable ?? false);
  const setGeneral = useSetter('general');
  const location = general.weatherLocation;

  return (
    <SectionPage section="general">
      <SettingsGroup title="Startup">
        <ToggleRow
          label="Start with Windows"
          description={portable ? 'Needs the installed version.' : 'Opens in the tray at sign-in.'}
          checked={general.startWithWindows}
          disabled={portable}
          onChange={(on) => setGeneral('startWithWindows', on)}
        />
        <SettingRow label="Welcome tour">
          <Button
            size="sm"
            icon="play"
            onClick={() =>
              void controller.run('Could not open the welcome tour', (bridge) =>
                bridge.invoke('window:openOnboarding'),
              )
            }
          >
            Replay
          </Button>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="Appearance">
        <SettingRow label="Theme">
          <Segmented
            label="Theme"
            value={general.theme}
            options={THEMES}
            onChange={(theme) => setGeneral('theme', theme)}
          />
        </SettingRow>
        <SettingRow label="Accent color" stacked>
          <AccentPicker
            choice={general.accent}
            custom={general.accentCustom}
            onChoose={(accent) => setGeneral('accent', accent)}
            onType={(accentCustom) => setGeneral('accentCustom', accentCustom)}
          />
        </SettingRow>
        <SettingRow label="Display language" description="English only for now.">
          <SelectField
            label="Display language"
            value={general.language}
            options={LANGUAGES}
            onChange={() => undefined}
            readOnly
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="Weather and units">
        <SettingRow label="Units" description="°C and km/h, or °F and mph.">
          <Segmented
            label="Units"
            value={general.units}
            options={UNITS}
            onChange={(units) => setGeneral('units', units)}
          />
        </SettingRow>
        <SettingRow
          label="Weather location"
          description={
            location.mode === 'auto' ? 'Approximate, from your IP address.' : 'The city below.'
          }
        >
          <Segmented
            label="Weather location"
            value={location.mode}
            options={LOCATION_MODES}
            onChange={(mode) => setGeneral('weatherLocation', { ...location, mode })}
          />
        </SettingRow>
        {location.mode === 'manual' ? (
          <SettingRow
            label="City"
            description={
              location.city === '' ? 'Empty: found from your IP address.' : 'For example Tokyo.'
            }
          >
            <TextField
              label="City"
              value={location.city}
              placeholder="City name"
              validate={validateCity}
              onCommit={(city) => setGeneral('weatherLocation', { ...location, city })}
            />
          </SettingRow>
        ) : null}
      </SettingsGroup>
    </SectionPage>
  );
}
