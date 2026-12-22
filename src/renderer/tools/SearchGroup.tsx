import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useView } from '@renderer/settings/context';
import type { ToolsSwitch } from '@shared/hive/tools/settings';
import { useToolsSwitch } from './useToolsSwitch';

interface Place {
  key: ToolsSwitch;
  label: string;
  description: string;
}

/** The places that "search everything" may look in, each with its own switch. */
const PLACES: readonly Place[] = [
  {
    key: 'searchFiles',
    label: 'Search my file names',
    description:
      'Names of files and folders in your Documents, Desktop, Downloads and Pictures folders. “Look for files and folders” above has to be on.',
  },
  { key: 'searchNotes', label: 'Search my notes', description: 'The notes that Beekeeper keeps.' },
  {
    key: 'searchReminders',
    label: 'Search my reminders and timers',
    description: 'What your reminders, alarms and timers are called.',
  },
  {
    key: 'searchHistory',
    label: 'Search what I asked before',
    description: 'The requests in the history of the bar.',
  },
  { key: 'searchApps', label: 'Search my apps', description: 'The names of the apps on this PC.' },
  {
    key: 'searchWorkspaces',
    label: 'Search my workspaces',
    description: 'The names of your workspaces, while “Start workspaces” is on.',
  },
  {
    key: 'searchClipboard',
    label: 'Offer my clipboard history',
    description:
      'A button that searches the clipboard history, while that is on. Nothing of it is read by the search of everything.',
  },
];

function PlaceRow({ place }: { place: Place }) {
  const { tools } = useView();
  const toggle = useToolsSwitch(place.key);
  return (
    <ToggleRow
      label={place.label}
      description={place.description}
      checked={tools[place.key] === true}
      onChange={toggle.change}
      below={toggle.notice}
    />
  );
}

/** Settings > Tools > Search everything (TO-19): where one search may look. */
export function SearchGroup() {
  return (
    <SettingsGroup
      title="Search everything"
      footer='Say "search everything for budget" in the bar. It looks only in the places switched on here, on this PC: nothing is indexed, kept or sent anywhere, and tasks cannot use it.'
    >
      {PLACES.map((place) => (
        <PlaceRow key={place.key} place={place} />
      ))}
    </SettingsGroup>
  );
}
