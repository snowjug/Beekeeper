import { SETTINGS_PAGES } from '@shared/ipc/schemas';
import type { IconName } from '@renderer/components/Icon';

export type SettingsPage = (typeof SETTINGS_PAGES)[number];

export interface SectionMeta {
  id: SettingsPage;
  /** Short label in the left navigation. */
  label: string;
  /** Page heading. */
  title: string;
  icon: IconName;
}

const GENERAL: SectionMeta = {
  id: 'general',
  label: 'General',
  title: 'General',
  icon: 'sliders',
};

const DASHBOARD: SectionMeta = {
  id: 'dashboard',
  label: 'Dashboard',
  title: 'Dashboard',
  icon: 'dashboard',
};

export const SECTIONS: readonly SectionMeta[] = [
  DASHBOARD,
  GENERAL,
  {
    id: 'voice',
    label: 'Voice',
    title: 'Voice',
    icon: 'mic',
  },
  {
    id: 'hotkeys',
    label: 'Hotkeys',
    title: 'Hotkeys',
    icon: 'keyboard',
  },
  {
    id: 'circle',
    label: 'Circle to Search',
    title: 'Circle to Search',
    icon: 'circle',
  },
  {
    id: 'capture',
    label: 'Capture Studio',
    title: 'Capture Studio',
    icon: 'screenshot',
  },
  {
    id: 'dictation',
    label: 'Dictation',
    title: 'Dictation',
    icon: 'mic',
  },
  {
    id: 'tools',
    label: 'Tools',
    title: 'Everyday tools',
    icon: 'app',
  },
  {
    id: 'ai',
    label: 'AI',
    title: 'AI (optional)',
    icon: 'sparkle',
  },
  {
    id: 'memory',
    label: 'Memory',
    title: 'Memory',
    icon: 'note',
  },
  {
    id: 'workflows',
    label: 'Workflows',
    title: 'Workflows',
    icon: 'bolt',
  },
  {
    id: 'hive',
    label: 'Hive',
    title: 'Hive',
    icon: 'history',
  },
  {
    id: 'privacy',
    label: 'Privacy',
    title: 'Privacy',
    icon: 'shield',
  },
  {
    id: 'doctor',
    label: 'Doctor',
    title: 'PC doctor',
    icon: 'cpu',
  },
  {
    id: 'guardian',
    label: 'Guardian',
    title: 'Guardian',
    icon: 'lock',
  },
  {
    id: 'updates',
    label: 'Updates',
    title: 'Updates',
    icon: 'refresh',
  },
  {
    id: 'about',
    label: 'About',
    title: 'About',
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
