/**
 * The rows of the palette (TO-01), over the field of the bar. The keys of the field move the pick (a combobox and its list); the mouse runs a row by a click and never moves the pick,
 * so that what Enter runs is what the keys chose. Names of apps, workspaces and files are data and are shown as text.
 */
import { useEffect, useRef } from 'react';
import type { PaletteItem } from '@shared/hive/tools/palette';
import { Icon, type IconName } from '@renderer/components/Icon';

export const PALETTE_LIST_ID = 'bar-palette';
export const paletteOptionId = (index: number): string => `${PALETTE_LIST_ID}-${index}`;

const ICONS: Record<PaletteItem['kind'], IconName> = {
  command: 'sparkle',
  settings: 'settings',
  workspace: 'app',
  app: 'app',
  file: 'note',
};

function described(item: PaletteItem): { title: string; detail: string } {
  switch (item.kind) {
    case 'command':
      return { title: item.title, detail: `For example: ${item.example}` };
    case 'settings':
      return { title: `${item.title} settings`, detail: 'Settings' };
    case 'workspace':
      return { title: `Start ${item.title}`, detail: 'Workspace' };
    case 'app':
      return { title: `Open ${item.title}`, detail: 'App' };
    case 'file':
      return {
        title: item.title,
        detail: `${item.action === 'open' ? 'Open' : 'Show in folder'} · ${item.folder}`,
      };
  }
}

/** The end of a long name tells it from another that begins alike ("... APPROVED.docx"): it stays when the middle is cut. */
const KEPT_END = 24;
/** A name is cut between its characters as a person sees them: a cut inside an emoji would leave two broken halves. */
const CHARACTERS = new Intl.Segmenter();

/** A row's name: cut in the middle when it is long, and whole on the row that the keys picked. */
function Name({ text, whole }: { text: string; whole: boolean }) {
  if (whole) return <span className="min-w-0 flex-1 break-all">{text}</span>;
  const characters = Array.from(CHARACTERS.segment(text), (one) => one.segment);
  if (characters.length <= KEPT_END * 2) {
    return (
      <span title={text} className="min-w-0 flex-1 truncate">
        {text}
      </span>
    );
  }
  return (
    <span title={text} className="flex min-w-0 flex-1">
      <span className="min-w-8 truncate">{characters.slice(0, -KEPT_END).join('')}</span>
      {/* Wide characters (emoji) can make the end wider than the column: it then wraps in it, and never runs over the folder. */}
      <span className="max-w-[calc(100%-2rem)] shrink-0 wrap-anywhere whitespace-pre-wrap">
        {characters.slice(-KEPT_END).join('')}
      </span>
    </span>
  );
}

export interface PaletteListProps {
  items: readonly PaletteItem[];
  pick: string | null;
  /** The rows are of the words before the ones in the field: none of them is picked or run. */
  stale: boolean;
  onRun: (item: PaletteItem) => void;
}

export function PaletteList({ items, pick, stale, onRun }: PaletteListProps) {
  const list = useRef<HTMLUListElement>(null);
  const picked = stale ? -1 : items.findIndex((item) => item.id === pick);

  // The row that the keys picked is in sight: the list of the pick does not scroll by itself. (jsdom has no `scrollIntoView`.)
  useEffect(() => {
    const row = list.current?.children[picked];
    if (row !== undefined && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest' });
    }
  }, [picked]);

  return (
    <ul
      ref={list}
      id={PALETTE_LIST_ID}
      role="listbox"
      aria-label="Matches"
      aria-busy={stale || undefined}
      className="max-h-[min(264px,30vh)] overflow-y-auto px-2 pt-2"
    >
      {items.map((item, index) => {
        const { title, detail } = described(item);
        return (
          // The keys of the field work the list (`aria-activedescendant`); a row is not a stop of Tab of its own.
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events
          <li
            key={item.id}
            id={paletteOptionId(index)}
            role="option"
            aria-selected={index === picked}
            aria-disabled={stale || undefined}
            aria-label={`${title}, ${detail}`}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              if (!stale) onRun(item);
            }}
            className={`flex cursor-pointer items-center gap-2.5 rounded-control px-3 py-1.5 text-[14px] hover:bg-accent/8 aria-selected:bg-accent/15 ${stale ? 'opacity-60' : ''}`}
          >
            <span className="text-fg-muted">
              <Icon name={ICONS[item.kind]} size={16} />
            </span>
            <Name text={title} whole={index === picked} />
            <span
              title={detail}
              className={`max-w-[45%] text-[12px] text-fg-muted ${index === picked ? 'break-all' : 'truncate'}`}
            >
              {detail}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
