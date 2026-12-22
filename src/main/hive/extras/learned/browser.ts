/**
 * The memory as the preference of a browser (ME-07) sees it: the memory's own list of browsers, what it says of the user's browser, and its own way to keep one. A browser that the rule
 * suggests is kept by the memory exactly as if the user had said "remember that my browser is Edge": read by the memory's grammar (so that only a browser that it knows is kept, and as the
 * browser of the user), under its rules (it is off, a private session, read-only mode, full, a browser held already), and never by anything else.
 */
import type { Memory } from '../../../memory/compose';
import { browserCalled, typedMemoryOf } from '../../../memory/typed';
import type { BrowserMemory } from './service';

export interface BrowserMemoryDeps {
  memory: Pick<Memory, 'store' | 'commands'>;
  /** Read-only mode of Guardian is on, as it is right now: what changes the memory is not done. */
  readOnly: () => boolean;
}

export function browserMemoryOf({ memory, readOnly }: BrowserMemoryDeps): BrowserMemory {
  return {
    // The name of a program as Windows lists it, with the word "Browser" after it where the shortcut says so: the way that the launch of the browser of the user reads a name.
    browserOf: browserCalled,
    state: () => memory.commands.browser().state,
    async remember(value) {
      const text = `my browser is ${value}`;
      const typed = typedMemoryOf(text);
      // What the memory's grammar does not read as the browser of the user, under the name that was asked for, is not kept.
      if (typed === null || typed.value !== value) return { ok: false, reason: 'invalid' };
      const kept = await memory.store.remember(text, 'preference', typed, () =>
        readOnly() ? 'read-only' : null,
      );
      return kept.ok ? { ok: true } : { ok: false, reason: kept.reason };
    },
  };
}
