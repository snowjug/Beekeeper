import { SettingsGroup } from '@renderer/components/forms';
import { SectionPage } from '../ui/SectionPage';
import { HotkeyRow } from './HotkeyRow';

export function HotkeysSection() {
  return (
    <SectionPage section="hotkeys">
      <SettingsGroup title="Global shortcuts" footer="Use Ctrl, Alt or Win with another key.">
        <HotkeyRow id="assistant" label="Assistant" description="Opens the bar and listens." />
        <HotkeyRow id="circle" label="Circle to Search" description="Circle anything on screen." />
        <HotkeyRow id="capture" label="Capture Studio" description="Takes a screenshot." />
        <HotkeyRow id="dictation" label="Dictation" description="Types what you say." />
      </SettingsGroup>
    </SectionPage>
  );
}
