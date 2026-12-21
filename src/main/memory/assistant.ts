/**
 * What the assistant answers to the requests of the memory (see `grammar.ts`): the answers, and the short memory of what it showed last, so that
 * "forget that" and "forget number 2" are about a thing that the user has seen. It is asked before the commands, the history and the model, and what it
 * answers goes to none of them: the words that are kept, and the memories that are shown, reach the card of the bar and nothing else. What is said
 * aloud never has them in it (a voice may be a service in the cloud): it says that something was remembered, and how many things there are.
 */
import type { Card, CardAction, StatusCard, TextCard } from '@shared/cards';
import type { MemoryItem, MemoryRefusal } from '@shared/memory/types';
import { forgetExactWords, type MemoryRequest, type NotUnderstood } from './grammar';
import type { MemoryGuard, MemoryStorePort } from './ports';
import { BROWSER_KEY, canonicalBrowser, typedMemoryOf } from './typed';

export interface MemoryAnswer {
  cards: Card[];
  /** What is said aloud: never what is remembered. */
  speech: string;
}

export interface MemoryAssistantDeps {
  /**
   * The store without its `edit`: the assistant has none. An edit by words ("change that to ...") has no stable target (what "that" is changes
   * with what was shown last, and a card that was shown before may be about another memory) and is the way in that no model-callable write was
   * left to be: what the assistant writes is a thing that the user said to remember, from their own words, and what it forgets is named by its id
   * and its version. Editing is the page's, which is the user, through `memory:edit`.
   */
  store: Omit<MemoryStorePort, 'edit'>;
  /** Read-only mode of Guardian is on: what changes the memory is not done, as what changes anything else on this PC is not. */
  readOnly: () => boolean;
  newId: () => string;
}

/** What was shown: a numbered list ("forget number 2" is about it), or the one memory that was just kept or offered for forgetting, or nothing at all ("forget that"). */
interface Shown {
  /** The memories in the order of the list that the user saw, each with the version that was seen. */
  items: Array<{ id: string; version: number }>;
  /** The time of the request that it was shown for: what is shown is good for five minutes from it. */
  at: number;
  /** The generation of the store when it was shown: a forget or a change of mode since makes it a list that is no longer the user's. */
  generation: number;
}

/**
 * Whether the answer to ONE request said what "that" and the numbers are about (a memory kept, a list shown, a forget). It is made for each answer and is not read from what all the answers did together:
 * answers overlap (a list is shown while a memory waits to be written), and what another answer said is no saying of this one.
 */
interface Said {
  named: boolean;
}

/** How long a list that was shown is what "forget that" is about. */
const SHOWN_FOR_MS = 5 * 60_000;
/** How many memories one card lists; the rest are in the settings. */
const LISTED = 10;

/**
 * The button of a card that forgets the memory that the card is about. It names that memory and the version that was shown (and not "that" or a number of the
 * list that was shown last): the cards of earlier answers stay on the bar, and a button that is pressed late is still about its own memory, never the newest.
 */
const forgetButton = (item: { id: string; version: number }, label = 'Forget it'): CardAction => ({
  type: 'command',
  label,
  text: forgetExactWords(item.id, item.version),
});

/** The characters that Markdown reads as something besides the text that they are in. */
const MARKDOWN_SPECIAL = /[\\`*_{}[\]()#+\-.!|<>~]/g;
const asPlainMarkdown = (text: string): string => text.replace(MARKDOWN_SPECIAL, '\\$&');

interface Words {
  title: string;
  detail?: string;
  /** Said aloud; the title when it is not given. */
  speech?: string;
  /** Warning for what could not be done, neutral for what is only told. */
  tone?: StatusCard['tone'];
  icon?: StatusCard['icon'];
}

/** The words of read-only mode that every other answer of the assistant to a request that changes something is in. */
const READ_ONLY: Words = {
  title: 'Read-only mode is on',
  detail:
    "I can look things up, but I won't change anything on this PC. You can turn read-only mode off in Settings > Guardian.",
  speech: "Read-only mode is on, so I can't do that.",
  tone: 'warning',
  icon: 'lock',
};

const OFF: Words = {
  title: 'Memory is off',
  detail: 'Turn it on in Settings > Memory, and I will remember what you ask me to.',
  speech: 'Memory is off.',
  tone: 'warning',
};

/** What is said when a change that was waiting for its turn was stopped by the user: nothing of the memory was changed. */
const STOPPED: Words = {
  title: 'Stopped',
  detail: 'Nothing was changed.',
  speech: 'Stopped. Nothing was changed.',
};

/** What is said when the user tells again what is remembered already. */
const ALREADY: Words = { title: 'I already remember that', speech: 'I already know that.' };

/** What is said of a memory that was forgotten, and of one that was forgotten while an older copy of the file could not be removed: nothing of what was forgotten is said. */
const FORGOTTEN: Words = { title: 'Forgotten', speech: 'Forgotten.' };
const FORGOTTEN_LEFTOVER: Words = {
  title: 'Forgotten, but an older copy is still on this PC',
  detail:
    'Another program has an older version of the memory file open, so I could not remove it yet. It is encrypted, and I try again at every change and when I start.',
  speech: 'Forgotten, but an older copy could not be removed yet.',
  tone: 'warning',
};

/** What is said when the words to be kept name a credential, or look like one: nothing of them is said back. */
const SECRET: Words = {
  title: 'I do not keep secrets like that',
  detail: 'I do not remember passwords, PINs, keys or anything that looks like one.',
};

/** Why a memory was not kept, forgotten or read, in words. */
const REFUSED: Record<MemoryRefusal, Words> = {
  off: OFF,
  'read-only': READ_ONLY,
  cancelled: STOPPED,
  private: {
    title: 'This is a private session',
    detail: 'Nothing is remembered or forgotten in a private session.',
    speech: 'This is a private session, so I did not change my memory.',
    tone: 'warning',
  },
  locked: {
    title: 'I cannot open my memory',
    detail:
      'It was made for another user of Windows, or on another PC, so I left it alone. You can start fresh in Settings > Memory.',
    speech: 'I cannot open my memory.',
    tone: 'warning',
  },
  damaged: {
    title: 'My memory file is damaged',
    detail: 'I left it as it is. You can start fresh in Settings > Memory.',
    speech: 'My memory file is damaged.',
    tone: 'warning',
  },
  unavailable: {
    title: 'I cannot reach my memory right now',
    detail: 'Another program may be using the file. Try again in a moment.',
    speech: 'I cannot reach my memory right now.',
    tone: 'warning',
  },
  full: {
    title: 'My memory is full',
    detail: 'Forget something first, in Settings > Memory.',
    speech: 'My memory is full.',
    tone: 'warning',
  },
  invalid: {
    title: 'That is too long to remember',
    detail: 'Keep it to one sentence of 300 characters at most.',
    speech: 'That is too long for me to remember.',
    tone: 'warning',
  },
  secret: SECRET,
  'not-found': { title: 'Already forgotten', speech: 'That is already forgotten.' },
  stale: {
    title: 'That has changed',
    detail: 'It was edited after I showed it. Ask me what I remember to see it again.',
    speech: 'That has changed since I showed it.',
  },
  held: {
    title: 'I already have one like that',
    detail:
      'Something was kept for it at the same time. Ask me what I remember, and tell me again if you still want it.',
    speech: 'I already have one like that.',
    tone: 'warning',
  },
  'write-failed': {
    title: 'I could not save that',
    detail: 'Nothing was changed.',
    speech: 'I could not save that.',
    tone: 'warning',
  },
  'unknown-outcome': {
    title: 'I am not sure that was saved',
    detail: 'Open Settings > Memory to see what I remember.',
    speech: 'I am not sure that was saved.',
    tone: 'warning',
  },
};

/** The refusals of a forget that are not the words of a remember. */
const NOT_FORGOTTEN: Partial<Record<MemoryRefusal, Words>> = {
  'write-failed': {
    title: 'I could not forget that',
    detail: 'Nothing was changed.',
    speech: 'I could not forget that.',
    tone: 'warning',
  },
  'unknown-outcome': {
    title: 'I am not sure that was forgotten',
    detail: 'Open Settings > Memory to check.',
    speech: 'I am not sure that was forgotten.',
    tone: 'warning',
  },
};

const NOT_UNDERSTOOD: Record<NotUnderstood, Words> = {
  empty: {
    title: 'What should I remember?',
    detail: 'Say "remember that" and then one thing.',
  },
  compound: {
    title: 'One thing at a time',
    detail: 'Say "remember that" and one sentence, on its own, and ask me the rest separately.',
  },
  secret: SECRET,
  unsupported: {
    title: 'Say it like this',
    detail: 'To teach me something, say "remember that" and then what to remember.',
  },
};

export class MemoryAssistant {
  /**
   * The numbered list that was shown last ("what do you remember", "Which one?"): the numbers of "forget number 2" are the numbers of THIS list, and a card
   * that is not a list (the one that says "Remembered") does not take its place.
   */
  private listed: Shown | null = null;
  /**
   * What "forget that" is about: what the answer that ended LAST named, a list that was shown, the one memory that was kept or offered for forgetting, or nothing (an answer that named no memory). It is one thing,
   * which every answer that ends replaces: answers overlap, and what an older answer named is not kept beside it, or it would come back when the newer one goes stale (five minutes after its request began, or a
   * forget or a change of mode since), and "forget that" would delete what the last thing that the user was told was not about (c-cor 201401 F1).
   */
  private subject: Shown | null = null;

  constructor(private readonly deps: MemoryAssistantDeps) {}

  /** A list was shown, or none: the numbers are of it, and it is what "that" is about, as the last thing that was named. */
  private setListed(shown: Shown | null, said: Said): void {
    this.listed = shown;
    this.subject = shown;
    said.named = true;
  }

  private setSubject(shown: Shown | null, said: Said): void {
    this.subject = shown;
    said.named = true;
  }

  /** A thing that was shown now, to the store as it is. */
  private shownNow(items: Array<{ id: string; version: number }>, now: number): Shown {
    return { items, at: now, generation: this.deps.store.generation };
  }

  /**
   * What the store asks again when the turn of a change that the assistant asked for comes: what was so when it was asked for may not be so when it is
   * made, because the change may have waited behind another. The user may have stopped it (Esc, "stop"), read-only mode of Guardian may have been turned
   * on, or the memory turned off. The page of the settings is the user, and has no guard: it may forget what is kept while the memory is off.
   */
  private guardFor(signal: AbortSignal | undefined, onTurn: (() => void) | undefined): MemoryGuard {
    let begun = false;
    return () => {
      if (signal?.aborted === true) return 'cancelled';
      if (this.deps.readOnly()) return 'read-only';
      if (!this.deps.store.mode().enabled) return 'off';
      // The change goes on: from here it is made whole, and a stop can no longer prevent it. It is said once, though the guard is asked again after the change.
      if (!begun) {
        begun = true;
        onTurn?.();
      }
      return null;
    };
  }

  /**
   * The answer to a request of the memory, or null when it is not the memory's to answer: "forget that" when nothing of it was shown is what the
   * user says to dismiss the bar. `signal` is the request's own, which the emergency stop aborts: a change that is waiting for its turn when it is
   * aborted is not made. `onTurn` is called when the turn of a change has come and nothing stood in its way, so that the stop can tell what it
   * prevented from what it could not.
   */
  async answer(
    request: MemoryRequest,
    at: Date,
    signal?: AbortSignal,
    onTurn?: () => void,
  ): Promise<MemoryAnswer | null> {
    const now = at.getTime();
    const said: Said = { named: false };
    const answer = await this.dispatch(request, now, this.guardFor(signal, onTurn), said);
    // "That" is about what the last answer named, and nothing else: a memory that was kept, a list that was shown, a forget. An answer that said nothing of the kind (words that were refused or not understood,
    // a number that is not on the list, a forget that read-only mode refused, a memory that is off or cannot be read, a write that failed, and any answer that is added later) leaves it about nothing. It is made here,
    // for every answer at once, and not where each of them is made: what was left by an earlier answer (a list of one memory, the memory that was kept last) would be deleted by "forget that", though the last thing
    // that the user was told was about no memory. That is a subject with nothing in it, which takes the place of what was the subject (and so nothing older comes back when it goes stale); the numbers of the list that was
    // shown stay its numbers ("forget number 1" is a request that names its memory), and what the user asks for again is a thing shown anew. Each answer is judged by what it said itself (`said`), when it ends: an
    // answer that waits for a write may end after a list was shown, and that list is not what it named, so a count that the answers made together would take a refusal for a list. A request that was stopped was
    // never answered to the user, and what "that" meant stays. "Forget that" is the request that uses what "that" is about: it is left as it is.
    if (request.type !== 'forget-that' && !said.named && signal?.aborted !== true) {
      this.setSubject(this.shownNow([], now), said);
    }
    return answer;
  }

  private async dispatch(
    request: MemoryRequest,
    now: number,
    guard: MemoryGuard,
    said: Said,
  ): Promise<MemoryAnswer | null> {
    const { store } = this.deps;
    switch (request.type) {
      case 'forget-that':
        return this.forgetThat(now, guard, said);
      case 'forget-all':
        return this.say(now, {
          title: 'Forgetting everything is done in Settings',
          detail: 'Open Settings > Memory and choose Forget all. I do not do that from here.',
        });
      case 'remember':
      case 'show':
      case 'forget-number':
      case 'forget-exact':
      case 'not-understood':
        if (!store.mode().enabled) return this.say(now, OFF);
        break;
    }
    switch (request.type) {
      case 'remember':
        return this.remember(request.text, now, guard, said);
      case 'show':
        return this.show(now, said);
      case 'forget-number':
        return this.forgetNumber(request.number, now, guard, said);
      case 'forget-exact':
        return this.forgetExact(request, now, guard, said);
      case 'not-understood':
        return this.say(now, NOT_UNDERSTOOD[request.why]);
      default:
        throw new Error('Not a request of the memory');
    }
  }

  private async remember(
    text: string,
    now: number,
    guard: MemoryGuard,
    said: Said,
  ): Promise<MemoryAnswer> {
    if (this.deps.readOnly()) return this.say(now, READ_ONLY);
    // A private session keeps nothing, and that is said before anything of the memory is looked at: or a browser that is kept already would be
    // told as remembered, and another offered for forgetting in a session where nothing can be forgotten.
    if (this.deps.store.mode().private) return this.say(now, REFUSED.private);
    // A statement of the browser, in one of the few plain forms, is kept with the name of the browser as a value that a command reads. A
    // second one is not kept beside it: the one that is kept is the user's, and which of two is wanted is not for the assistant to say.
    const typed = typedMemoryOf(text);
    if (typed !== null) {
      const held = this.heldOfBrowser(typed.value);
      if (held?.kind === 'same') return this.alreadyKept(now, held.item, guard, said);
      if (held?.kind === 'other') return this.differentBrowser(now, held.item, guard, said);
    }
    const result =
      typed === null
        ? await this.deps.store.remember(text, 'fact', undefined, guard)
        : await this.deps.store.remember(text, 'preference', typed, guard);
    // The store looks again at the turn of the change: another request for the same key may have been kept between what was looked at and now.
    if (!result.ok && result.reason === 'held' && typed !== null) {
      const taken = this.heldOfBrowser(typed.value);
      if (taken?.kind === 'same') return this.alreadyKept(now, taken.item, guard, said);
      if (taken?.kind === 'other') return this.differentBrowser(now, taken.item, guard, said);
    }
    if (!result.ok) return this.say(now, REFUSED[result.reason]);
    this.touch([{ id: result.item.id, version: result.item.version }], now, guard, said);
    return {
      cards: [
        this.status(now, {
          tone: 'success',
          icon: 'check',
          title: 'Remembered',
          detail: result.item.text,
          actions: [forgetButton(result.item)],
        }),
      ],
      speech: 'Remembered.',
    };
  }

  /** What the memory holds of the browser of the user already: the same one that is told, another, or none. */
  private heldOfBrowser(
    browser: string,
  ): { kind: 'same'; item: MemoryItem } | { kind: 'other'; item: MemoryItem } | null {
    const view = this.deps.store.view();
    if (view.state !== 'ready') return null;
    let other: MemoryItem | null = null;
    for (const item of view.items) {
      if (item.key !== BROWSER_KEY || item.value === undefined) continue;
      const kept = canonicalBrowser(item.value);
      if (kept === null) continue;
      if (kept === browser) return { kind: 'same', item };
      other ??= item;
    }
    return other === null ? null : { kind: 'other', item: other };
  }

  /**
   * What "that" is about once something was kept, or offered for forgetting. A request that the user stopped (Esc, "stop") after its change had begun is made
   * whole, for a file is never left half written, but its answer is not shown to them: what they were never shown is not what "that" may mean, and the list that
   * they asked for in the meantime is the last thing that they saw.
   */
  private touch(
    items: Array<{ id: string; version: number }>,
    now: number,
    guard: MemoryGuard,
    said: Said,
  ): void {
    if (guard() === 'cancelled') return;
    this.setSubject(this.shownNow(items, now), said);
  }

  /** The browser that is told is the one that is kept already: nothing is changed, and "that" is the memory that is kept, which the user has just spoken of. */
  private alreadyKept(now: number, item: MemoryItem, guard: MemoryGuard, said: Said): MemoryAnswer {
    this.touch([{ id: item.id, version: item.version }], now, guard, said);
    return this.say(now, ALREADY);
  }

  /** Another browser is told than the one that is kept: nothing is changed, and the old one is offered for forgetting, which is the next thing to say. */
  private differentBrowser(
    now: number,
    old: MemoryItem,
    guard: MemoryGuard,
    said: Said,
  ): MemoryAnswer {
    this.touch([{ id: old.id, version: old.version }], now, guard, said);
    return {
      cards: [
        this.status(now, {
          tone: 'warning',
          icon: 'warning',
          title: 'I remember a different browser',
          detail: `You told me "${old.text}". Forget that first, and then tell me again.`,
          actions: [forgetButton(old)],
        }),
      ],
      speech: 'I remember a different browser. Forget that one first.',
    };
  }

  private show(now: number, said: Said): MemoryAnswer {
    const view = this.deps.store.view();
    if (view.state !== 'ready' && view.state !== 'absent') {
      return this.say(now, REFUSED[view.state]);
    }
    const newest = newestFirst(view.items);
    if (newest.length === 0) {
      this.setListed(null, said);
      this.setSubject(null, said);
      return this.say(now, {
        title: 'I do not remember anything yet',
        detail: 'Say "remember that" and then what to remember.',
      });
    }
    const listed = newest.slice(0, LISTED);
    this.setListed(
      this.shownNow(
        listed.map(({ id, version }) => ({ id, version })),
        now,
      ),
      said,
    );
    const more = newest.length - listed.length;
    return {
      cards: [
        this.list(
          now,
          'What I remember',
          listed,
          more > 0 ? `${more} more in Settings > Memory.` : null,
        ),
      ],
      speech: `I remember ${newest.length} ${newest.length === 1 ? 'thing' : 'things'}.`,
    };
  }

  private async forgetThat(
    now: number,
    guard: MemoryGuard,
    said: Said,
  ): Promise<MemoryAnswer | null> {
    // "That" is what the answer that ended last named: the list that was shown, or the one memory that was kept or offered for forgetting, or nothing when that answer was about no memory (see `answer`). It is the one
    // thing that the last answer left, and when that has gone stale "that" is about nothing: what an older answer named is never what it falls back to.
    const shown = this.current('subject', now);
    if (shown === null || shown.items.length === 0) return null;
    if (this.deps.readOnly()) return this.say(now, READ_ONLY);
    if (shown.items.length > 1) return this.which(now, shown, said);
    const [only] = shown.items;
    return only === undefined ? null : this.forget(only, now, guard, said);
  }

  private async forgetNumber(
    number: number,
    now: number,
    guard: MemoryGuard,
    said: Said,
  ): Promise<MemoryAnswer> {
    if (this.deps.readOnly()) return this.say(now, READ_ONLY);
    // The numbers are the numbers of the list that was shown, and of no other card.
    const shown = this.current('listed', now);
    if (shown === null) {
      return this.say(now, {
        title: 'Which one?',
        detail: 'Ask me "what do you remember", and then say "forget number" and its number.',
        speech: 'Ask me what I remember first, and then say forget number, and its number.',
      });
    }
    const chosen = shown.items[number - 1];
    if (chosen === undefined) {
      return this.say(now, {
        title: `There is no number ${number}`,
        detail: `The list has ${shown.items.length}.`,
      });
    }
    return this.forget(chosen, now, guard, said);
  }

  /** The button of a card: the memory that it names, and no other. A memory that is gone, or that was edited since, is told so. */
  private async forgetExact(
    request: { id: string; version: number },
    now: number,
    guard: MemoryGuard,
    said: Said,
  ): Promise<MemoryAnswer> {
    if (this.deps.readOnly()) return this.say(now, READ_ONLY);
    return this.forget(request, now, guard, said);
  }

  private async forget(
    chosen: { id: string; version: number },
    now: number,
    guard: MemoryGuard,
    said: Said,
  ): Promise<MemoryAnswer> {
    const result = await this.deps.store.forget(chosen.id, chosen.version, guard);
    // Whatever the answer is, what was shown is not what the numbers, or "that", mean any more.
    this.setListed(null, said);
    this.setSubject(null, said);
    if (result.ok) {
      return result.leftover === true
        ? this.say(now, FORGOTTEN_LEFTOVER)
        : this.say(now, FORGOTTEN, 'success');
    }
    return this.say(now, NOT_FORGOTTEN[result.reason] ?? REFUSED[result.reason]);
  }

  /** What was shown in that way, when it is still good: not older than five minutes (from its request) and not from before a forget or a change of mode; else it is dropped. */
  private current(which: 'listed' | 'subject', now: number): Shown | null {
    const shown = which === 'listed' ? this.listed : this.subject;
    if (shown === null) return null;
    if (now - shown.at > SHOWN_FOR_MS || shown.generation !== this.deps.store.generation) {
      if (which === 'listed') this.listed = null;
      else this.subject = null;
      return null;
    }
    return shown;
  }

  /** Asks which of the memories that were shown is meant, listing them again as they were. */
  private which(now: number, shown: Shown, said: Said): MemoryAnswer {
    const byId = new Map(this.deps.store.view().items.map((item) => [item.id, item]));
    const items = shown.items.flatMap(({ id }) => byId.get(id) ?? []);
    if (items.length !== shown.items.length) {
      // What was listed is not all there any more: the list is asked for again.
      this.setListed(null, said);
      return this.say(now, {
        title: 'That has changed',
        detail: 'Ask me what I remember to see it again.',
        speech: 'That has changed since I showed it.',
      });
    }
    return {
      cards: [
        {
          ...this.list(now, 'Which one?', items, 'Say "forget number" and its number.'),
          actions: items.map((item, at): CardAction => forgetButton(item, `Forget ${at + 1}`)),
        },
      ],
      speech: 'Which one should I forget? Say forget number, and its number.',
    };
  }

  private list(
    now: number,
    title: string,
    items: readonly MemoryItem[],
    footer: string | null,
  ): TextCard {
    const lines = items.map((item, at) => `${at + 1}. ${asPlainMarkdown(item.text)}`);
    return {
      kind: 'text',
      id: this.deps.newId(),
      createdAt: now,
      title,
      markdown: footer === null ? lines.join('\n') : `${lines.join('\n')}\n\n${footer}`,
    };
  }

  private say(now: number, words: Words, tone?: StatusCard['tone']): MemoryAnswer {
    const { title, detail, speech } = words;
    const shownTone = tone ?? words.tone ?? 'neutral';
    return {
      cards: [
        this.status(now, {
          tone: shownTone,
          icon:
            words.icon ??
            (shownTone === 'success' ? 'check' : shownTone === 'warning' ? 'warning' : 'info'),
          title,
          ...(detail === undefined ? {} : { detail }),
        }),
      ],
      speech: speech ?? `${title}.`,
    };
  }

  private status(now: number, fields: Omit<StatusCard, 'kind' | 'id' | 'createdAt'>): StatusCard {
    return { kind: 'status', id: this.deps.newId(), createdAt: now, ...fields };
  }
}

/** The most recently made first; two made at one time in the order that they are kept in, the later first. */
function newestFirst(items: readonly MemoryItem[]): MemoryItem[] {
  return items
    .map((item, order) => ({ item, order }))
    .sort((a, b) => b.item.createdAt - a.item.createdAt || b.order - a.order)
    .map(({ item }) => item);
}
