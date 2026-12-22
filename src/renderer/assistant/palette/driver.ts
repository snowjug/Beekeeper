/**
 * The palette of the bar (TO-01): asks the main process what to list for the words that are being typed, shows an answer only for the words that are still in the field, and keeps
 * which row the keys picked. It owns its timers, so that a request that is sent, a field that changes otherwise and a bar that goes away end what was asked.
 */
import {
  paletteSlowTakes,
  paletteTakes,
  type PaletteAnswer,
  type PaletteItem,
  type PalettePart,
} from '@shared/hive/tools/palette';
import type { Bridge } from '@shared/ipc/bridge';
import { shownPalette, type useAssistantStore } from '../store';

/** How long the field rests before the quick rows, and the slow ones (apps and files), are asked for. */
export const PALETTE_QUICK_MS = 120;
export const PALETTE_SLOW_MS = 400;
/** When the apps of the slow rows were not all listed yet, they are asked for once more this much later; that ask waits for them. */
export const PALETTE_AGAIN_MS = 300;
/** The most asks for the apps that follow one another: each waits some seconds, and together longer than Windows is given to list them. */
const MOST_LOOKS = 6;

export class PaletteDriver {
  /** Goes up whenever what was asked is no longer wanted. */
  private asks = 0;
  private timers: number[] = [];
  private quick: PaletteItem[] = [];
  private slow: PaletteItem[] = [];
  private looks = 0;

  constructor(
    private readonly bridge: Bridge<'assistant'>,
    private readonly store: typeof useAssistantStore,
  ) {}

  /** The person typed `text` into the field. */
  typed(text: string): void {
    this.stop();
    const state = this.store.getState();
    if (state.settings?.tools.palette !== true || !paletteTakes(text)) {
      state.setPalette(null);
      return;
    }
    // The rows of the words before stay as they are until the new ones come, but none of them is picked or run.
    if (state.palette !== null) state.setPalette({ ...state.palette, pick: null });
    const ask = this.asks;
    this.after(PALETTE_QUICK_MS, ask, text, 'quick');
    if (paletteSlowTakes(text)) this.after(PALETTE_SLOW_MS, ask, text, 'slow');
  }

  /** Ends what was asked and takes the list away. */
  clear(): void {
    this.stop();
    if (this.store.getState().palette !== null) this.store.getState().setPalette(null);
  }

  /** The row that the keys picked, only while the list is that of the words in the field. */
  picked(): PaletteItem | null {
    const view = this.current();
    return view?.items.find((item) => item.id === view.pick) ?? null;
  }

  /**
   * Moves the pick down (1) or up (-1); from the last row, and from the first upward, to no row. False when it did nothing: there is no list, or Up was pressed with no row picked
   * (the field then brings back an earlier request).
   */
  move(by: 1 | -1): boolean {
    const view = this.current();
    if (view === null) return false;
    const at = view.items.findIndex((item) => item.id === view.pick);
    if (at < 0 && by < 0) return false;
    const next = view.items[at < 0 ? 0 : at + by];
    this.store.getState().setPalette({ ...view, pick: next?.id ?? null });
    return true;
  }

  private current() {
    const state = this.store.getState();
    const rows = shownPalette(state);
    return rows !== null && rows.text === state.input ? rows : null;
  }

  private stop(): void {
    this.asks += 1;
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers = [];
    this.quick = [];
    this.slow = [];
    this.looks = 0;
  }

  private after(ms: number, ask: number, text: string, part: PalettePart): void {
    this.timers.push(window.setTimeout(() => void this.ask(ask, text, part), ms));
  }

  private async ask(ask: number, text: string, part: PalettePart): Promise<void> {
    if (ask !== this.asks) return;
    const answer: PaletteAnswer = await this.bridge
      .invoke('palette:query', { text: text.trim(), part })
      .catch(() => ({ items: [] }));
    const state = this.store.getState();
    if (ask !== this.asks || state.input !== text) return;
    if (part === 'quick') this.quick = answer.items;
    else if (part === 'slow') this.slow = answer.items;
    else this.slow = [...answer.items, ...this.slow.filter((item) => item.kind !== 'app')];
    if (answer.again === true && this.looks < MOST_LOOKS) {
      this.looks += 1;
      this.after(PALETTE_AGAIN_MS, ask, text, 'apps');
    }
    const items = [...this.quick, ...this.slow];
    const pick = state.palette?.text === text ? state.palette.pick : null;
    state.setPalette({ text, items, pick: items.some((item) => item.id === pick) ? pick : null });
  }
}
