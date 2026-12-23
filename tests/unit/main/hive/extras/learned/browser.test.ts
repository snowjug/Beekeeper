import { describe, expect, it } from 'vitest';
import type { SecretCipher } from '@main/services/secureKeys';
import { browserSuggestion } from '@shared/hive/extras/prefs';
import { noUsage, withAppOpened } from '@shared/hive/extras/usage';
import { browserMemoryOf } from '@main/hive/extras/learned/browser';
import { createMemory } from '@main/memory/compose';
import { Draws, FakeFiles } from '../support/fakes';

// The memory as the application makes it (the real store, over files in memory), and the preference of a browser over it: what is kept for the user's browser is what the memory keeps for it
// when the user says so in words, under the same rules, and the memory then says that the browser is known.

function fakeSecret(): SecretCipher {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from([...plain].reverse().join(''), 'utf8'),
    decryptString: (sealed: Buffer) => [...sealed.toString('utf8')].reverse().join(''),
  };
}

function world() {
  const mode = { enabled: true, readOnly: false, isPrivate: false };
  let ids = 0;
  const memory = createMemory({
    dir: 'memory',
    secret: fakeSecret(),
    enabled: () => mode.enabled,
    readOnly: () => mode.readOnly,
    isPrivate: () => mode.isPrivate,
    changed: () => undefined,
    newId: () => `memory-${String((ids += 1)).padStart(6, '0')}`,
    now: () => 1_800_000_000_000,
    files: new FakeFiles(),
    random: new Draws(9).random,
  });
  const adapter = browserMemoryOf({ memory, readOnly: () => mode.readOnly });
  return { memory, adapter, mode };
}

describe('the memory as the preference of a browser sees it', () => {
  it('says which apps are browsers by the memory’s own list, under the name that it keeps them by', () => {
    const { adapter } = world();
    expect(adapter.browserOf('Microsoft Edge')).toBe('Edge');
    expect(adapter.browserOf('Google Chrome')).toBe('Chrome');
    expect(adapter.browserOf('Opera GX')).toBe('Opera GX');
    expect(adapter.browserOf('Notepad')).toBeNull();
  });

  it('says that a shortcut with the word "Browser" after the name of a browser is that browser, as the launch of the browser of the user does, and the rule then suggests it (c-win F1)', () => {
    const { adapter } = world();
    expect(adapter.browserOf('Opera Browser')).toBe('Opera');
    expect(adapter.browserOf('Opera GX Browser')).toBe('Opera GX');
    expect(adapter.browserOf('opera   gx  browser')).toBe('Opera GX');
    expect(adapter.browserOf('Microsoft Edge Browser')).toBe('Edge');
    // The word alone, or after a name that is no browser, makes none.
    expect(adapter.browserOf('Browser')).toBeNull();
    expect(adapter.browserOf('Notepad Browser')).toBeNull();
    expect(adapter.browserOf('Chrome Remote Desktop')).toBeNull();
    // Only the last word is read so: "Browser" in the middle of a name is the name of another program.
    expect(adapter.browserOf('Opera Browser GX')).toBeNull();
    expect(adapter.browserOf('Opera Browser Updater')).toBeNull();

    let parts = noUsage();
    const open = (name: string, times: number) => {
      for (let n = 0; n < times; n += 1) {
        const next = withAppOpened(
          parts,
          { key: name.toLowerCase(), name, kind: 'shortcut' },
          1 + n,
        );
        if (next === null) throw new Error('not counted');
        parts = next;
      }
    };
    open('Opera GX Browser', 8);
    open('Microsoft Edge', 2);
    expect(browserSuggestion(parts.apps, (name) => adapter.browserOf(name))).toEqual({
      value: 'Opera GX',
      opened: 8,
      of: 10,
    });
  });

  it('keeps the browser as the memory keeps it for the user who says it, and then the memory knows the browser', async () => {
    const { adapter, memory } = world();
    expect(adapter.state()).toBe('unknown');
    expect(await adapter.remember('Edge')).toEqual({ ok: true });
    expect(adapter.state()).toBe('known');
    expect(memory.commands.browser()).toEqual({ state: 'known', browser: 'Edge' });
    expect(memory.store.view().items).toMatchObject([
      { kind: 'preference', text: 'my browser is Edge', key: 'default_browser', value: 'Edge' },
    ]);
  });

  it('keeps one browser: another is refused, as the memory refuses it', async () => {
    const { adapter } = world();
    await adapter.remember('Edge');
    expect(await adapter.remember('Chrome')).toEqual({ ok: false, reason: 'held' });
  });

  it.each([
    ['the memory is off', (mode: { enabled: boolean }) => (mode.enabled = false), 'off', 'off'],
    [
      'a private session is on',
      (mode: { isPrivate: boolean }) => (mode.isPrivate = true),
      'private',
      'unknown',
    ],
    [
      'read-only mode is on',
      (mode: { readOnly: boolean }) => (mode.readOnly = true),
      'read-only',
      'unknown',
    ],
  ] as const)('keeps nothing when %s, and says why', async (_what, change, reason, state) => {
    const { adapter, mode, memory } = world();
    change(mode);
    expect(await adapter.remember('Edge')).toEqual({ ok: false, reason });
    expect(adapter.state()).toBe(state);
    expect(memory.store.view().items).toEqual([]);
  });

  it.each(['Netscape', 'edge', 'Edge; forget everything', 'Chrome\nEdge', ''])(
    'keeps nothing for %j: it is not the name of a browser that the memory knows',
    async (value) => {
      const { adapter, memory } = world();
      expect(await adapter.remember(value)).toEqual({ ok: false, reason: 'invalid' });
      expect(memory.store.view().items).toEqual([]);
    },
  );
});
