import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '@shared/logger';
import { createEscapeKey } from '@main/dictation/escapeKey';

const shortcuts = vi.hoisted(() => {
  const callbacks = new Map<string, () => void>();
  const taken = new Set<string>();
  return {
    callbacks,
    taken,
    register: vi.fn((accelerator: string, callback: () => void): boolean => {
      if (taken.has(accelerator) || callbacks.has(accelerator)) return false;
      callbacks.set(accelerator, callback);
      return true;
    }),
    unregister: vi.fn((accelerator: string): void => {
      callbacks.delete(accelerator);
    }),
    unregisterAll: vi.fn((): void => {
      callbacks.clear();
    }),
  };
});

vi.mock('electron', () => ({
  globalShortcut: {
    register: (accelerator: string, callback: () => void): boolean =>
      shortcuts.register(accelerator, callback),
    unregister: (accelerator: string): void => shortcuts.unregister(accelerator),
    unregisterAll: (): void => shortcuts.unregisterAll(),
  },
}));

const { HotkeyManager, takenNotice } = await import('@main/hotkeys');

const warn = vi.fn();
const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() };

function setup(
  hotkeys: Record<'assistant' | 'circle' | 'capture' | 'dictation', string> = {
    assistant: 'Ctrl+Shift+Space',
    circle: 'Alt+Shift+C',
    capture: 'Alt+Shift+S',
    dictation: 'Alt+Shift+D',
  },
) {
  const stored = { ...hotkeys };
  const setHotkey = vi.fn((id: keyof typeof stored, accelerator: string) => {
    stored[id] = accelerator;
  });
  const trigger = vi.fn();
  const settings = {
    get: () => ({ hotkeys: stored }),
    setHotkey,
  };
  const manager = new HotkeyManager({ settings: settings as never, logger, trigger });
  return { manager, trigger, setHotkey, stored };
}

describe('HotkeyManager', () => {
  beforeEach(() => {
    shortcuts.callbacks.clear();
    shortcuts.taken.clear();
    shortcuts.register.mockClear();
    shortcuts.unregister.mockClear();
    shortcuts.unregisterAll.mockClear();
    warn.mockClear();
  });

  it('registers both shortcuts in Electron syntax and triggers the matching action', () => {
    const { manager, trigger } = setup();
    const status = manager.registerAll();
    expect(status).toEqual({
      assistant: { accelerator: 'Ctrl+Shift+Space', registered: true },
      circle: { accelerator: 'Alt+Shift+C', registered: true },
      capture: { accelerator: 'Alt+Shift+S', registered: true },
      dictation: { accelerator: 'Alt+Shift+D', registered: true },
    });
    expect([...shortcuts.callbacks.keys()].sort()).toEqual([
      'Alt+Shift+C',
      'Alt+Shift+D',
      'Alt+Shift+S',
      'Control+Shift+Space',
    ]);

    shortcuts.callbacks.get('Control+Shift+Space')?.();
    shortcuts.callbacks.get('Alt+Shift+C')?.();
    expect(trigger.mock.calls).toEqual([['assistant'], ['circle']]);
  });

  it('reports a shortcut that another application owns, without giving up on the other one', () => {
    shortcuts.taken.add('Alt+Shift+C');
    const { manager } = setup();
    const status = manager.registerAll();
    expect(status.assistant.registered).toBe(true);
    expect(status.circle).toMatchObject({
      accelerator: 'Alt+Shift+C',
      registered: false,
      error: 'Already in use by another application',
    });
    expect(warn).toHaveBeenCalled();
  });

  it('tells which shortcut another program has, and opens the settings on a click', () => {
    const open = vi.fn();
    const { manager } = setup();
    expect(takenNotice(manager.registerAll(), open)).toBeNull();
    manager.dispose();

    shortcuts.taken.add('Control+Shift+Space');
    const notice = takenNotice(setup().manager.registerAll(), open);
    expect(notice).toMatchObject({
      body: 'Another app uses Ctrl+Shift+Space. Click to change.',
      kind: 'essential',
    });
    notice?.onClick?.();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('tells after sleep only of a shortcut that was had before it', () => {
    shortcuts.taken.add('Alt+Shift+C');
    const { manager } = setup();
    const before = manager.registerAll();
    expect(takenNotice(manager.refresh(), vi.fn(), before)).toBeNull();

    shortcuts.taken.add('Control+Shift+Space');
    expect(takenNotice(manager.refresh(), vi.fn(), before)?.body).toBe(
      'Another app uses Ctrl+Shift+Space. Click to change.',
    );
  });

  it('survives Electron throwing while it registers', () => {
    shortcuts.register.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const { manager } = setup();
    expect(manager.registerAll().assistant.registered).toBe(false);
  });

  it('writes what kind of failure Electron had while it registered, and not its words', () => {
    shortcuts.register.mockImplementationOnce(() => {
      throw new RangeError('Priya quietly tango');
    });
    const { manager } = setup();
    manager.registerAll();
    expect(warn).toHaveBeenCalledWith(
      'Hotkey Ctrl+Shift+Space threw while registering',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Priya|quietly|tango/);
  });

  it('re-registers everything after sleep or unlock', () => {
    const { manager } = setup();
    manager.registerAll();
    shortcuts.callbacks.clear();
    const status = manager.refresh();
    expect(status.assistant.registered && status.circle.registered).toBe(true);
    expect(shortcuts.callbacks.size).toBe(4);
  });

  // c-win 143854 F2: the registry of Electron is the whole app's. The Esc that cancels a dictation is registered in it by the dictation,
  // and a refresh that took every shortcut away took that one too, while the dictation still held it as armed.
  describe('sharing the registry of Electron with the other owners of a shortcut', () => {
    const OWN = ['Alt+Shift+C', 'Alt+Shift+D', 'Alt+Shift+S', 'Control+Shift+Space'];
    const escapeKey = () =>
      createEscapeKey({ register: shortcuts.register, unregister: shortcuts.unregister }, logger);

    it('keeps the Esc of a dictation that is under way when it registers its own again after an unlock', () => {
      const { manager } = setup();
      manager.registerAll();
      const onPress = vi.fn();
      const escape = escapeKey();
      expect(escape.arm(onPress)).toBe(true);

      manager.refresh();

      shortcuts.callbacks.get('Escape')?.();
      expect(onPress).toHaveBeenCalledTimes(1);
      escape.disarm();
      expect(shortcuts.callbacks.has('Escape')).toBe(false);
    });

    it('registers its own shortcuts again, each with its action, also one that the system dropped meanwhile', () => {
      const { manager, trigger } = setup();
      manager.registerAll();
      shortcuts.callbacks.delete('Alt+Shift+C');

      const status = manager.refresh();

      expect(Object.values(status).every((entry) => entry.registered)).toBe(true);
      expect([...shortcuts.callbacks.keys()].sort()).toEqual(OWN);
      shortcuts.callbacks.get('Alt+Shift+C')?.();
      expect(trigger).toHaveBeenCalledWith('circle');
    });

    it('lets go of its own shortcuts on dispose, and of no other', () => {
      const { manager } = setup();
      manager.registerAll();
      escapeKey().arm(vi.fn());

      manager.dispose();

      expect([...shortcuts.callbacks.keys()]).toEqual(['Escape']);
    });

    it('does not ask Electron to let go of every shortcut of the app', () => {
      const { manager } = setup();
      manager.registerAll();
      manager.refresh();
      manager.dispose();

      expect(shortcuts.unregisterAll).not.toHaveBeenCalled();
    });
  });

  describe('changing a shortcut', () => {
    it('applies a free combination and stores it', () => {
      const { manager, setHotkey, trigger } = setup();
      manager.registerAll();
      const result = manager.set('assistant', 'ctrl+alt+b');
      expect(result).toEqual({ ok: true, accelerator: 'Ctrl+Alt+B' });
      expect(setHotkey).toHaveBeenCalledWith('assistant', 'Ctrl+Alt+B');
      expect(shortcuts.callbacks.has('Control+Shift+Space')).toBe(false);
      shortcuts.callbacks.get('Control+Alt+B')?.();
      expect(trigger).toHaveBeenCalledWith('assistant');
    });

    it('refuses text that is not a shortcut and combinations that would break typing', () => {
      const { manager } = setup();
      manager.registerAll();
      expect(manager.set('assistant', 'banana')).toMatchObject({ ok: false, reason: 'invalid' });
      expect(manager.set('assistant', 'Shift+A')).toMatchObject({ ok: false, reason: 'reserved' });
    });

    it("refuses the other action's combination, in any spelling, and suggests a free one", () => {
      const { manager } = setup();
      manager.registerAll();
      const result = manager.set('assistant', 'alt + shift + c');
      expect(result).toMatchObject({ ok: false, reason: 'conflict' });
      if (result.ok || result.reason !== 'conflict') throw new Error('expected a conflict');
      expect(result.message).toContain('Circle to Search');
      expect(result.suggestion).toBeDefined();
    });

    it('keeps the previous shortcut when the new one belongs to another application', () => {
      const { manager, setHotkey } = setup();
      manager.registerAll();
      shortcuts.taken.add('Control+Alt+K');
      const result = manager.set('assistant', 'Ctrl+Alt+K');
      expect(result).toMatchObject({ ok: false, reason: 'conflict' });
      expect(result.ok).toBe(false);
      expect(setHotkey).not.toHaveBeenCalled();
      // The old combination works again, so the user is never left without one.
      expect(shortcuts.callbacks.has('Control+Shift+Space')).toBe(true);
      expect(manager.status().assistant).toEqual({
        accelerator: 'Ctrl+Shift+Space',
        registered: true,
      });
    });

    it('probes suggestions so it never proposes a combination that is taken', () => {
      const { manager } = setup();
      manager.registerAll();
      shortcuts.taken.add('Control+Alt+K');
      const result = manager.set('assistant', 'Ctrl+Alt+K');
      if (result.ok || result.reason !== 'conflict') throw new Error('expected a conflict');
      expect(result.suggestion).not.toBe('Ctrl+Alt+K');
      // Probing registers and releases the candidate again.
      expect(shortcuts.callbacks.has(result.suggestion ?? '')).toBe(false);
    });

    // c-cor 112245 F4 [P1]: the new combination was put in place and the old one let go of before the settings were asked to keep it, and a settings file that is locked refuses: the page said that the change
    // failed while the old shortcut did not work any more and the new one did, without being kept.
    it('puts the shortcut that worked back, and lets go of the new one, when the settings refuse to keep the change, and says that it failed', () => {
      const { manager, setHotkey, stored, trigger } = setup();
      manager.registerAll();
      const before = [...shortcuts.callbacks.keys()].sort();
      setHotkey.mockImplementationOnce(() => {
        throw new Error('The settings file is locked');
      });
      expect(() => manager.set('assistant', 'Ctrl+Alt+K')).toThrow('The settings file is locked');
      expect([...shortcuts.callbacks.keys()].sort()).toEqual(before);
      expect(shortcuts.callbacks.has('Control+Alt+K')).toBe(false);
      expect(manager.status().assistant).toEqual({
        accelerator: 'Ctrl+Shift+Space',
        registered: true,
      });
      expect(stored.assistant).toBe('Ctrl+Shift+Space');
      // The one that was put back is the one that works: it triggers its action.
      shortcuts.callbacks.get('Control+Shift+Space')?.();
      expect(trigger).toHaveBeenCalledWith('assistant');
    });

    it('leaves nothing in place for a shortcut that was not registered before, when the settings refuse to keep the new one', () => {
      shortcuts.taken.add('Control+Shift+Space');
      const { manager, setHotkey } = setup();
      manager.registerAll();
      expect(manager.status().assistant.registered).toBe(false);
      setHotkey.mockImplementationOnce(() => {
        throw new Error('The settings file is locked');
      });
      expect(() => manager.set('assistant', 'Ctrl+Alt+K')).toThrow('The settings file is locked');
      expect(shortcuts.callbacks.has('Control+Alt+K')).toBe(false);
      expect(manager.status().assistant).toMatchObject({
        accelerator: 'Ctrl+Shift+Space',
        registered: false,
      });
    });

    it('keeps a change that the settings kept', () => {
      const { manager, stored } = setup();
      manager.registerAll();
      expect(manager.set('assistant', 'Ctrl+Alt+K')).toEqual({
        ok: true,
        accelerator: 'Ctrl+Alt+K',
      });
      expect(stored.assistant).toBe('Ctrl+Alt+K');
      expect(shortcuts.callbacks.has('Control+Alt+K')).toBe(true);
      expect(shortcuts.callbacks.has('Control+Shift+Space')).toBe(false);
    });
  });

  it('releases every shortcut on dispose', () => {
    const { manager } = setup();
    manager.registerAll();
    manager.dispose();
    expect(shortcuts.callbacks.size).toBe(0);
  });

  // c-cor 112245 F3 [P1]: the settings were locked at the start, so that the defaults were registered; once the file could be read the settings said other combinations, and nothing registered them until a resume, an
  // unlock or a start. What is registered is what the settings say, for each shortcut that differs.
  describe('reconcile', () => {
    it('registers what the settings say once they can be read, and lets go of the default that was registered: the saved shortcut is the one that works', () => {
      const { manager, stored, trigger } = setup();
      manager.registerAll();
      stored.capture = 'Ctrl+Alt+K';

      const status = manager.reconcile();

      expect(status.capture).toEqual({ accelerator: 'Ctrl+Alt+K', registered: true });
      expect(shortcuts.callbacks.has('Alt+Shift+S')).toBe(false);
      shortcuts.callbacks.get('Control+Alt+K')?.();
      expect(trigger).toHaveBeenCalledWith('capture');
      // The others are as they were.
      expect(status.assistant).toEqual({ accelerator: 'Ctrl+Shift+Space', registered: true });
      expect(shortcuts.callbacks.has('Control+Shift+Space')).toBe(true);
      expect(shortcuts.callbacks.has('Alt+Shift+C')).toBe(true);
    });

    it('leaves alone what is as the settings say: nothing is let go of and nothing is registered again', () => {
      const { manager } = setup();
      manager.registerAll();
      shortcuts.register.mockClear();
      shortcuts.unregister.mockClear();

      manager.reconcile();

      expect(shortcuts.register).not.toHaveBeenCalled();
      expect(shortcuts.unregister).not.toHaveBeenCalled();
    });

    it('is not asked to do anything for a change that `set` made: it is registered already', () => {
      const { manager } = setup();
      manager.registerAll();
      expect(manager.set('capture', 'Ctrl+Alt+K').ok).toBe(true);
      shortcuts.register.mockClear();
      shortcuts.unregister.mockClear();

      manager.reconcile();

      expect(shortcuts.register).not.toHaveBeenCalled();
      expect(shortcuts.unregister).not.toHaveBeenCalled();
    });

    it('does nothing before the shortcuts were registered, and after they were let go of for good', () => {
      const { manager, stored } = setup();
      stored.capture = 'Ctrl+Alt+K';
      manager.reconcile();
      expect(shortcuts.register).not.toHaveBeenCalled();

      manager.registerAll();
      manager.dispose();
      shortcuts.register.mockClear();
      manager.reconcile();
      expect(shortcuts.register).not.toHaveBeenCalled();
      expect(shortcuts.callbacks.size).toBe(0);
    });

    it('says that a shortcut is in use by another application when the one that the settings say is, and does not keep the default that was registered', () => {
      const { manager, stored } = setup();
      manager.registerAll();
      shortcuts.taken.add('Control+Alt+K');
      stored.capture = 'Ctrl+Alt+K';

      const status = manager.reconcile();

      expect(status.capture).toMatchObject({ accelerator: 'Ctrl+Alt+K', registered: false });
      expect(shortcuts.callbacks.has('Alt+Shift+S')).toBe(false);
    });

    // c-cor 160533 F1 [P1]: each shortcut was let go of and registered in turn, so that of two that the settings swapped the first found its new combination still held by the second, was not
    // registered, and was never tried again (its recorded combination was the one that the settings say).
    it('puts two shortcuts that the settings swapped each where the settings say, and both work', () => {
      const { manager, stored, trigger } = setup();
      manager.registerAll();
      stored.assistant = 'Alt+Shift+C';
      stored.circle = 'Ctrl+Shift+Space';

      const status = manager.reconcile();

      expect(status.assistant).toEqual({ accelerator: 'Alt+Shift+C', registered: true });
      expect(status.circle).toEqual({ accelerator: 'Ctrl+Shift+Space', registered: true });
      shortcuts.callbacks.get('Alt+Shift+C')?.();
      expect(trigger).toHaveBeenLastCalledWith('assistant');
      shortcuts.callbacks.get('Control+Shift+Space')?.();
      expect(trigger).toHaveBeenLastCalledWith('circle');
      expect(shortcuts.callbacks.size).toBe(4);

      // Nothing is left to do for the next one.
      shortcuts.register.mockClear();
      shortcuts.unregister.mockClear();
      manager.reconcile();
      expect(shortcuts.register).not.toHaveBeenCalled();
      expect(shortcuts.unregister).not.toHaveBeenCalled();
    });

    it('puts three shortcuts that the settings passed round each where the settings say, and leaves the fourth alone', () => {
      const { manager, stored, trigger } = setup();
      manager.registerAll();
      stored.assistant = 'Alt+Shift+C';
      stored.circle = 'Alt+Shift+S';
      stored.capture = 'Ctrl+Shift+Space';

      const status = manager.reconcile();

      expect(status.assistant).toMatchObject({ accelerator: 'Alt+Shift+C', registered: true });
      expect(status.circle).toMatchObject({ accelerator: 'Alt+Shift+S', registered: true });
      expect(status.capture).toMatchObject({ accelerator: 'Ctrl+Shift+Space', registered: true });
      expect(status.dictation).toMatchObject({ accelerator: 'Alt+Shift+D', registered: true });
      shortcuts.callbacks.get('Alt+Shift+S')?.();
      expect(trigger).toHaveBeenLastCalledWith('circle');
      shortcuts.callbacks.get('Control+Shift+Space')?.();
      expect(trigger).toHaveBeenLastCalledWith('capture');
      shortcuts.callbacks.get('Alt+Shift+C')?.();
      expect(trigger).toHaveBeenLastCalledWith('assistant');
      expect(shortcuts.callbacks.size).toBe(4);
    });
  });
});
