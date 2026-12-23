import { SETTINGS_PAGES } from '@shared/ipc/schemas';
import type { IconName } from '@renderer/components/Icon';

export type SettingsPage = (typeof SETTINGS_PAGES)[number];

export interface SectionMeta {
  id: SettingsPage;
  /** Short label in the left navigation. */
  label: string;
  /** Page heading. */
  title: string;
  description: string;
  icon: IconName;
}

const GENERAL: SectionMeta = {
  id: 'general',
  label: 'General',
  title: 'General',
  description: 'Startup, appearance and where your weather comes from.',
  icon: 'sliders',
};

const DASHBOARD: SectionMeta = {
  id: 'dashboard',
  label: 'Dashboard',
  title: 'Dashboard',
  description: 'What your bees are doing, how your PC is and what Beekeeper keeps, at a glance.',
  icon: 'dashboard',
};

export const SECTIONS: readonly SectionMeta[] = [
  DASHBOARD,
  GENERAL,
  {
    id: 'voice',
    label: 'Voice',
    title: 'Voice',
    description: 'Language, speech recognition, the assistant’s voice and the wake word.',
    icon: 'mic',
  },
  {
    id: 'hotkeys',
    label: 'Hotkeys',
    title: 'Hotkeys',
    description: 'Global shortcuts that work from any app.',
    icon: 'keyboard',
  },
  {
    id: 'circle',
    label: 'Circle to Search',
    title: 'Circle to Search',
    description: 'Circle, scribble or tap anything on your screen.',
    icon: 'circle',
  },
  {
    id: 'capture',
    label: 'Capture Studio',
    title: 'Capture Studio',
    description: 'Screenshots with a live preview, markup, pins and sharing.',
    icon: 'screenshot',
  },
  {
    id: 'dictation',
    label: 'Dictation',
    title: 'Dictation',
    description: 'Speak and Beekeeper types for you in any app.',
    icon: 'mic',
  },
  {
    id: 'tools',
    label: 'Tools',
    title: 'Everyday tools',
    description: 'What the everyday tools of this PC may do. Each one is off until you turn it on.',
    icon: 'app',
  },
  {
    id: 'ai',
    label: 'AI',
    title: 'AI (optional)',
    description: 'Bring your own models and keys, on this PC or in the cloud.',
    icon: 'sparkle',
  },
  {
    id: 'memory',
    label: 'Memory',
    title: 'Memory',
    description:
      'What Beekeeper remembers when you ask it to. It stays on this PC and is sealed so that only you, on this PC, can read it.',
    icon: 'note',
  },
  {
    id: 'workflows',
    label: 'Workflows',
    title: 'Workflows',
    description:
      'Steps that you kept from a task. A workflow runs only when you press Run and confirm every step in a window of Windows.',
    icon: 'bolt',
  },
  {
    id: 'hive',
    label: 'Hive',
    title: 'Hive',
    description: 'What your bees are doing right now, and how the tasks of this session went.',
    icon: 'history',
  },
  {
    id: 'privacy',
    label: 'Privacy',
    title: 'Privacy',
    description: 'You decide what stays on this PC.',
    icon: 'shield',
  },
  {
    id: 'doctor',
    label: 'Doctor',
    title: 'PC doctor',
    description:
      'Find out why your PC feels slow, with the figures to show for it, and fix it with your say-so.',
    icon: 'cpu',
  },
  {
    id: 'guardian',
    label: 'Guardian',
    title: 'Guardian',
    description: 'What Beekeeper may do on its own, what it asks first and what it never touches.',
    icon: 'lock',
  },
  {
    id: 'updates',
    label: 'Updates',
    title: 'Updates',
    description: 'Keep Beekeeper current.',
    icon: 'refresh',
  },
  {
    id: 'about',
    label: 'About',
    title: 'About',
    description: 'Version, licenses and links.',
    icon: 'info',
  },
];

export const DEFAULT_SECTION: SettingsPage = 'general';

/** Id of the single tab panel; every tab controls it. */
export const PANEL_ID = 'settings-panel';

export function tabId(section: SettingsPage): string {
  return `settings-tab-${section}`;
}

export function isSettingsPage(value: unknown): value is SettingsPage {
  return typeof value === 'string' && (SETTINGS_PAGES as readonly string[]).includes(value);
}

/** Reads the initial section from a `?section=<id>` query string. */
export function parseSection(search: string): SettingsPage {
  const value = new URLSearchParams(search).get('section');
  return isSettingsPage(value) ? value : DEFAULT_SECTION;
}

export function sectionMeta(section: SettingsPage): SectionMeta {
  return SECTIONS.find((entry) => entry.id === section) ?? GENERAL;
}

/** Roving-focus target for an arrow/Home/End key press in the vertical tab list, or null. */
export function nextTabIndex(index: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return (index + 1) % count;
    case 'ArrowUp':
    case 'ArrowLeft':
      return (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
