/** The places of a monitor and the ways of laying out windows, in the words that the person who sees an answer is told them in: one table for the cards of the windows and for the workspaces. */
import type { Snap, Tile } from './types';

/** What the switch for arranging windows is called in Settings > Tools: the row of the page and the words that tell the user to turn it on use this one name. */
export const WINDOWS_SWITCH_LABEL = 'Arrange my windows';

export const PLACE_WORDS: Readonly<Record<Snap, string>> = {
  left: 'the left half',
  right: 'the right half',
  top: 'the top half',
  bottom: 'the bottom half',
  'top-left': 'the top left corner',
  'top-right': 'the top right corner',
  'bottom-left': 'the bottom left corner',
  'bottom-right': 'the bottom right corner',
  'left-third': 'the left third',
  'middle-third': 'the middle third',
  'right-third': 'the right third',
  'left-two-thirds': 'the left two thirds',
  'right-two-thirds': 'the right two thirds',
  center: 'the center',
};

export const TILE_WORDS: Readonly<Record<Tile, string>> = {
  'side-by-side': 'side by side',
  stacked: 'one above the other',
  grid: 'in a grid',
  cascade: 'in a cascade',
};
