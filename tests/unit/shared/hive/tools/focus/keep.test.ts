import { describe, expect, it } from 'vitest';
import { decideKeeping, type KeptWindow } from '@shared/hive/tools/focus/keep';

const win = (id: string, app = 'slack'): KeptWindow => ({ id, app });
const sets = (handled: string[] = [], released: string[] = []) => ({
  handled: new Set(handled),
  released: new Set(released),
});

describe('which windows focus keeps out of the way', () => {
  it('minimizes a window that it has not seen before, and no other', () => {
    expect(decideKeeping([win('1'), win('2', 'discord')], sets())).toEqual({
      minimize: [win('1'), win('2', 'discord')],
      release: [],
    });
  });

  it('lets go of a window that it minimized and that is on the screen again: it was brought back, and it is left alone', () => {
    expect(decideKeeping([win('1'), win('2')], sets(['1']))).toEqual({
      minimize: [win('2')],
      release: ['1'],
    });
  });

  it('never touches a window that it let go of', () => {
    expect(decideKeeping([win('1'), win('2')], sets([], ['1', '2']))).toEqual({
      minimize: [],
      release: [],
    });
  });

  it('does not let go twice of a window that was let go of, whatever else it remembers of it', () => {
    expect(decideKeeping([win('1')], sets(['1'], ['1']))).toEqual({ minimize: [], release: [] });
  });

  it('counts a window that is listed twice once, and keeps the order of the screen', () => {
    expect(decideKeeping([win('3'), win('1'), win('3'), win('2')], sets(['2']))).toEqual({
      minimize: [win('3'), win('1')],
      release: ['2'],
    });
  });

  it('has nothing to do when no window is on the screen', () => {
    expect(decideKeeping([], sets(['1'], ['2']))).toEqual({ minimize: [], release: [] });
  });
});
