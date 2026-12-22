import { afterEach, describe, expect, it } from 'vitest';
import { createLookKeeper, lookOf, paintLook } from '@renderer/lib/appearance';
import { ACCENT_PROPERTIES, deriveAccent } from '@shared/appearance/accent';

const root = document.documentElement;
const painted = (): Record<string, string> =>
  Object.fromEntries(
    Object.values(ACCENT_PROPERTIES).map((name) => [name, root.style.getPropertyValue(name)]),
  );
const nothing = Object.fromEntries(Object.values(ACCENT_PROPERTIES).map((name) => [name, '']));

/** The custom properties that the colours of an accent are set as, in the words of `ACCENT_PROPERTIES`. */
function expected(base: string, theme: 'light' | 'dark'): Record<string, string> {
  const tokens = deriveAccent(base, theme);
  return Object.fromEntries(
    Object.entries(ACCENT_PROPERTIES).map(([part, name]) => [
      name,
      tokens[part as keyof typeof tokens],
    ]),
  );
}

afterEach(() => {
  root.removeAttribute('style');
  delete root.dataset['theme'];
});

describe('the look on the page', () => {
  it('is the scheme on the root, and for an accent that is not honey its colours of that scheme as custom properties of the root', () => {
    paintLook('dark', '#2ea96b');
    expect(root.dataset['theme']).toBe('dark');
    expect(painted()).toEqual(expected('#2ea96b', 'dark'));
    paintLook('light', '#2ea96b');
    expect(root.dataset['theme']).toBe('light');
    expect(painted()).toEqual(expected('#2ea96b', 'light'));
  });

  it('is left to the tokens for the honey of the brand: what another accent had set is taken away', () => {
    paintLook('dark', '#ff5a5f');
    paintLook('dark', '#ffb300');
    expect(painted()).toEqual(nothing);
    expect(root.dataset['theme']).toBe('dark');
  });

  it('sets no property to what is not a colour, or to what is not there at all', () => {
    paintLook('dark', 'red; background: url(x)');
    expect(painted()).toEqual(nothing);
    paintLook('dark', '#2ea96b');
    paintLook('dark', undefined);
    expect(painted()).toEqual(nothing);
    paintLook('dark', 42);
    expect(painted()).toEqual(nothing);
    expect(root.dataset['theme']).toBe('dark');
  });

  it('paints a page that is not the whole document when it is given one, and touches no other', () => {
    const page = document.createElement('div');
    paintLook('dark', '#7c4dff', page);
    expect(page.dataset['theme']).toBe('dark');
    expect(page.style.getPropertyValue('--bk-accent')).toBe(deriveAccent('#7c4dff', 'dark').accent);
    expect(painted()).toEqual(nothing);
  });
});

describe('the newest look of those that a window is told', () => {
  const look = (seq: number, theme: 'light' | 'dark' = 'dark', accent = '#ffb300') => ({
    theme,
    accent,
    seq,
  });
  const keeper = () => {
    const seen: number[] = [];
    let current = 0;
    const keep = createLookKeeper((theme, accent) => {
      current += 1;
      seen.push(current);
      paintLook(theme, accent);
    });
    return { keep, seen };
  };

  it('is painted as it comes, and one that is older is not painted over it', () => {
    const { keep } = keeper();
    expect(keep(look(2, 'light'))).toBe(true);
    expect(keep(look(1, 'dark', '#2ea96b'))).toBe(false);
    expect(root.dataset['theme']).toBe('light');
    expect(painted()).toEqual(nothing);
    expect(keep(look(3, 'dark', '#2ea96b'))).toBe(true);
    expect(root.dataset['theme']).toBe('dark');
    expect(painted()).toEqual(expected('#2ea96b', 'dark'));
  });

  it('is painted again when the same number comes again: the two ways say the same, and a page that lost its paint has it back', () => {
    const { keep, seen } = keeper();
    keep(look(4));
    keep(look(4));
    expect(seen).toHaveLength(2);
  });

  it('takes a look that has no number as the oldest: it is painted until one with a number came, and not after', () => {
    const { keep } = keeper();
    const bare = { theme: 'light', accent: '#ffb300' } as unknown as Parameters<typeof keep>[0];
    expect(keep(bare)).toBe(true);
    expect(root.dataset['theme']).toBe('light');
    expect(keep(look(2))).toBe(true);
    expect(keep(bare)).toBe(false);
    expect(root.dataset['theme']).toBe('dark');
  });

  it('is the one that an `app:info` or a session tells: its theme, its accent and its number', () => {
    expect(lookOf({ theme: 'light', accent: '#3b82f6', appearanceSeq: 9 })).toEqual({
      theme: 'light',
      accent: '#3b82f6',
      seq: 9,
    });
  });
});
