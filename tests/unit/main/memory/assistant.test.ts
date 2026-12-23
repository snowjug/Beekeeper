import { describe, expect, it } from 'vitest';
import type { Card, StatusCard, TextCard } from '@shared/cards';
import {
  MEMORY_LIMITS,
  type MemoryItem,
  type MemoryKind,
  type MemoryRefusal,
  type MemoryRemoval,
  type MemoryResult,
  type MemoryState,
  type MemoryView,
} from '@shared/memory/types';
import { MemoryAssistant } from '../../../../src/main/memory/assistant';
import type { MemoryGuard, MemoryStorePort } from '../../../../src/main/memory/ports';
import { parseMemoryRequest, type MemoryRequest } from '../../../../src/main/memory/grammar';
import { propertyAsync, type Random } from '../../support/property';

/**
 * A store that keeps its memories in a list, and that any call may be made to refuse. It has no `edit`: the assistant is given a store
 * without one (see `MemoryAssistantDeps`), which is the page's alone.
 */
class FakeStore implements Omit<MemoryStorePort, 'edit'> {
  items: MemoryItem[] = [];
  state: MemoryState = 'ready';
  enabled = true;
  private = false;
  generation = 0;
  refuse: MemoryRefusal | null = null;
  /** When it is set, what is forgotten is told with an older copy of the file that could not be removed, as the store tells it. */
  leftover = false;
  /** When it is set, it runs as a request to keep something is made: another request that is made at the same time gets in before the turn of this one. */
  onRemember: (() => void) | null = null;
  /** When it is set, a change waits for it before it is made, as one that is queued behind another does in the real store. */
  hold: Promise<void> | null = null;
  /** When it is set, a change waits for it AFTER its turn has come (the guard was asked and said yes), as the write of the file does: a stop that comes then does not undo it. */
  writing: Promise<void> | null = null;
  /** When it is set, a request to keep exactly those words waits for `until` before its turn and the others do not: one write that is slow among requests that are quick. */
  slow: { text: string; until: Promise<void> } | null = null;
  /** When it is set, it runs as the turn of a change comes, right after the guard said yes: a stop that it makes is one that comes after the turn. */
  afterTurn: (() => void) | null = null;
  /** How often what the memory holds was asked for: what does not need it (the switch, a private session) is asked with `mode`. */
  viewCalls = 0;
  readonly calls: string[] = [];
  /** What each call of `remember` was given besides the words: the kind, and the typed pair when there was one. */
  readonly typedCalls: Array<{
    text: string;
    kind: MemoryKind;
    typed: { key: string; value: string } | undefined;
  }> = [];
  private count = 0;

  view(): MemoryView {
    this.viewCalls += 1;
    return {
      state: this.state,
      enabled: this.enabled,
      private: this.private,
      snapshot: '0'.repeat(32),
      items: this.state === 'ready' ? [...this.items] : [],
    };
  }

  mode(): { enabled: boolean; private: boolean } {
    return { enabled: this.enabled, private: this.private };
  }

  add(text: string, version = 1, typed?: { key: string; value: string }): MemoryItem {
    this.count += 1;
    const item: MemoryItem = {
      id: `memory-${String(this.count).padStart(4, '0')}`,
      version,
      kind: typed === undefined ? 'fact' : 'preference',
      text,
      createdAt: 1_000 * this.count,
      updatedAt: 1_000 * this.count,
      ...(typed === undefined ? {} : typed),
    };
    this.items.push(item);
    return item;
  }

  async remember(
    text: string,
    kind: MemoryKind = 'fact',
    typed?: { key: string; value: string },
    guard?: MemoryGuard,
  ): Promise<MemoryResult<{ item: MemoryItem }>> {
    this.calls.push(`remember ${text} ${kind}`);
    this.typedCalls.push({ text, kind, typed });
    this.onRemember?.();
    if (this.hold !== null) await this.hold;
    if (this.slow?.text === text) await this.slow.until;
    // As the real store does, at the turn of the change: the guard is asked first of all.
    const stopped = guard?.() ?? null;
    if (stopped !== null) return { ok: false, reason: stopped };
    this.afterTurn?.();
    if (this.refuse !== null) return { ok: false, reason: this.refuse };
    if (!this.enabled) return { ok: false, reason: 'off' };
    if (this.private) return { ok: false, reason: 'private' };
    // A key has one value, and it is looked at again here, at the turn of the change.
    if (typed !== undefined && this.items.some((item) => item.key === typed.key)) {
      return { ok: false, reason: 'held' };
    }
    if (this.writing !== null) await this.writing;
    return { ok: true, item: this.add(text, 1, typed) };
  }

  async forget(
    id: string,
    version: number,
    guard?: MemoryGuard,
  ): Promise<MemoryResult<MemoryRemoval>> {
    this.calls.push(`forget ${id} ${version}`);
    if (this.hold !== null) await this.hold;
    const stopped = guard?.() ?? null;
    if (stopped !== null) return { ok: false, reason: stopped };
    if (this.refuse !== null) return { ok: false, reason: this.refuse };
    if (this.private) return { ok: false, reason: 'private' };
    const found = this.items.find((item) => item.id === id);
    if (found === undefined) return { ok: false, reason: 'not-found' };
    if (found.version !== version) return { ok: false, reason: 'stale' };
    this.items = this.items.filter((item) => item.id !== id);
    this.generation += 1;
    return this.leftover ? { ok: true, leftover: true } : { ok: true };
  }

  forgetAll(): Promise<MemoryResult> {
    this.calls.push('forgetAll');
    return Promise.resolve({ ok: true });
  }

  startFresh(): Promise<MemoryResult> {
    this.calls.push('startFresh');
    return Promise.resolve({ ok: true });
  }
}

const AT = new Date('2026-12-20T12:00:00Z');

function setup() {
  const store = new FakeStore();
  const readOnly = { on: false };
  let id = 0;
  /** When `made` is set, it runs once while the next card is made: after everything that the answer decided, and before the answer ends. */
  const card = { made: null as (() => void) | null };
  const assistant = new MemoryAssistant({
    store,
    readOnly: () => readOnly.on,
    newId: () => {
      const run = card.made;
      card.made = null;
      run?.();
      return `card-${(id += 1)}`;
    },
  });
  /** Says words to the memory, as the assistant does with what the user typed or said. */
  const say = (words: string, at: Date = AT, signal?: AbortSignal) => {
    const request = parseMemoryRequest(words);
    if (request === null) throw new Error(`not a request to the memory: ${words}`);
    return assistant.answer(request, at, signal);
  };
  return { store, assistant, readOnly, say, card };
}

const statusOf = (cards: readonly Card[]): StatusCard => {
  const card = cards[0];
  if (card?.kind !== 'status') throw new Error(`not a status card: ${JSON.stringify(card)}`);
  return card;
};
const textOf = (cards: readonly Card[]): TextCard => {
  const card = cards[0];
  if (card?.kind !== 'text') throw new Error(`not a text card: ${JSON.stringify(card)}`);
  return card;
};

describe('MemoryAssistant: remembering', () => {
  it('keeps what was said as a fact, shows it, and says only that it was remembered', async () => {
    const { store, say } = setup();
    const answer = await say('remember that my sister is called Maya');
    expect(store.calls).toEqual(['remember my sister is called Maya fact']);
    const card = statusOf(answer?.cards ?? []);
    expect(card).toMatchObject({
      tone: 'success',
      title: 'Remembered',
      detail: 'my sister is called Maya',
    });
    // The button names the memory that this card is about, and not "that", which is whatever was shown last.
    expect(card.actions).toEqual([
      { type: 'command', label: 'Forget it', text: 'forget memory memory-0001 version 1' },
    ]);
    expect(answer?.speech).toBe('Remembered.');
    expect(card.createdAt).toBe(AT.getTime());
  });

  it('never says what it remembered aloud, and does not put it where "copy that" would find it', async () => {
    const { say } = setup();
    const answer = await say('remember that the gate code is the year of my birth');
    expect(answer?.speech).not.toMatch(/gate|birth/);
    expect(JSON.stringify(answer?.cards.map((card) => card.copyText))).not.toMatch(/gate|birth/);
  });

  it.each([
    ['off', 'Memory is off', /Settings > Memory/],
    ['private', 'This is a private session', /private/],
    ['locked', 'I cannot open my memory', /start fresh/i],
    ['damaged', 'My memory file is damaged', /start fresh/i],
    ['unavailable', 'I cannot reach my memory right now', /try again/i],
    ['full', 'My memory is full', /forget/i],
    ['invalid', 'That is too long to remember', /300/],
    ['secret', 'I do not keep secrets like that', /passwords, PINs, keys/],
    ['write-failed', 'I could not save that', /nothing was changed/i],
    ['unknown-outcome', 'I am not sure that was saved', /Settings > Memory/],
  ] as const)(
    'says why it did not remember, when the memory refuses with %s',
    async (reason, title, detail) => {
      const { store, say } = setup();
      store.refuse = reason;
      const answer = await say('remember that the printer is on the second floor');
      const card = statusOf(answer?.cards ?? []);
      expect(card.title).toBe(title);
      expect(card.detail).toMatch(detail);
      expect(card.tone).not.toBe('success');
      // What was said is not repeated in a refusal, on the card or aloud.
      expect(JSON.stringify(answer)).not.toContain('printer');
      expect(answer?.speech).toBeTruthy();
    },
  );

  it('does not offer to forget what was not kept: a "forget that" after a refusal is not the memory\'s', async () => {
    const { store, say } = setup();
    store.refuse = 'full';
    await say('remember that the printer is on the second floor');
    store.refuse = null;
    expect(await say('forget that')).toBeNull();
  });
});

describe('MemoryAssistant: asking what is remembered', () => {
  it('says that there is nothing yet, and how to teach it', async () => {
    const { say } = setup();
    const answer = await say('what do you remember');
    expect(statusOf(answer?.cards ?? [])).toMatchObject({
      title: 'I do not remember anything yet',
      detail: expect.stringContaining('remember that') as string,
    });
    expect(answer?.speech).toBe('I do not remember anything yet.');
  });

  it('lists the newest first, numbered, and says only how many aloud', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    store.add('my cat is Mo');
    store.add('the printer is on the second floor');
    const answer = await say('what do you remember');
    const card = textOf(answer?.cards ?? []);
    expect(card.title).toBe('What I remember');
    expect(card.markdown).toBe(
      '1. the printer is on the second floor\n2. my cat is Mo\n3. I prefer Edge',
    );
    expect(answer?.speech).toBe('I remember 3 things.');
    expect(answer?.speech).not.toMatch(/Edge|Mo|printer/);
  });

  it('says one thing in the singular', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    expect((await say('what do you remember'))?.speech).toBe('I remember 1 thing.');
  });

  it('shows ten at most and says how many more there are, where they are', async () => {
    const { store, say } = setup();
    for (let n = 1; n <= 13; n += 1) store.add(`thing number ${n}`);
    const card = textOf((await say('what do you remember'))?.cards ?? []);
    const lines = card.markdown.split('\n');
    expect(lines.slice(0, 10).every((line, at) => line.startsWith(`${at + 1}. thing number`))).toBe(
      true,
    );
    expect(lines[0]).toBe('1. thing number 13');
    expect(card.markdown).not.toContain('thing number 3\n');
    expect(card.markdown).toMatch(/3 more in Settings > Memory/);
  });

  it('writes the words of the user so that the card shows them as they are: no list, heading or link is made of them', async () => {
    const { store, say } = setup();
    store.add('# my plan [click](https://example.test) *now* <b>x</b> 2. done');
    const card = textOf((await say('what do you remember'))?.cards ?? []);
    expect(card.markdown).toBe(
      '1. \\# my plan \\[click\\]\\(https://example\\.test\\) \\*now\\* \\<b\\>x\\</b\\> 2\\. done',
    );
  });

  it.each([...'\\`*_{}[]()#+-.!|<>~'])(
    'writes %j in the words of the user so that Markdown takes it for the character that it is',
    async (special) => {
      const { store, say } = setup();
      store.add(`a${special}b`);
      expect(textOf((await say('what do you remember'))?.cards ?? []).markdown).toBe(
        `1. a\\${special}b`,
      );
    },
  );

  it('lists what was made at one time with the one that is kept later first', async () => {
    const { store, say } = setup();
    store.add('first kept');
    store.add('second kept');
    for (const item of store.items) item.createdAt = 5_000;
    const card = textOf((await say('what do you remember'))?.cards ?? []);
    expect(card.markdown).toBe('1. second kept\n2. first kept');
  });

  it('drops the list that it showed when the memory is empty the next time: "forget that" is not about it', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    await say('what do you remember');
    store.items = [];
    await say('what do you remember');
    expect(await say('forget that')).toBeNull();
    expect(store.calls).toEqual([]);
  });

  it('works in a private session, which only forbids changes', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    store.private = true;
    expect(textOf((await say('what do you remember'))?.cards ?? []).markdown).toBe(
      '1. I prefer Edge',
    );
  });

  it.each([
    ['locked', 'I cannot open my memory'],
    ['damaged', 'My memory file is damaged'],
    ['unavailable', 'I cannot reach my memory right now'],
  ] as const)('says that it cannot read a memory that is %s', async (state, title) => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    store.state = state;
    const answer = await say('what do you remember');
    expect(statusOf(answer?.cards ?? []).title).toBe(title);
    expect(JSON.stringify(answer)).not.toContain('Edge');
  });
});

describe('MemoryAssistant: forgetting', () => {
  it('forgets what it has just remembered, when asked to forget that', async () => {
    const { store, say } = setup();
    await say('remember that my sister is called Maya');
    const answer = await say('forget that');
    expect(store.calls.at(-1)).toBe('forget memory-0001 1');
    expect(store.items).toEqual([]);
    expect(statusOf(answer?.cards ?? [])).toMatchObject({ tone: 'success', title: 'Forgotten' });
    expect(answer?.speech).toBe('Forgotten.');
  });

  it('forgets a thing once: the second "forget that" is not about it', async () => {
    const { store, say } = setup();
    await say('remember that my sister is called Maya');
    await say('forget that');
    expect(await say('forget that')).toBeNull();
    expect(store.calls.filter((call) => call.startsWith('forget '))).toHaveLength(1);
  });

  it('leaves "forget that" to the rest of the assistant when nothing was shown: it is what the user says to dismiss the bar', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    expect(await say('forget that')).toBeNull();
    expect(store.calls).toEqual([]);
  });

  it('asks which one when what was shown is several, and forgets none until it is told', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    store.add('my cat is Mo');
    await say('what do you remember');
    const answer = await say('forget that');
    expect(store.calls).toEqual([]);
    const card = textOf(answer?.cards ?? []);
    expect(card.title).toBe('Which one?');
    expect(card.markdown).toBe(
      '1. my cat is Mo\n2. I prefer Edge\n\nSay "forget number" and its number.',
    );
    expect(card.actions?.map((action) => action.label)).toEqual(['Forget 1', 'Forget 2']);
    expect(answer?.speech).toBe('Which one should I forget? Say forget number, and its number.');
    // The list is still the one that it showed: the number is of that list.
    const forgot = await say('forget number 2');
    expect(store.calls).toEqual(['forget memory-0001 1']);
    expect(statusOf(forgot?.cards ?? []).title).toBe('Forgotten');
  });

  it('forgets the one thing that was listed, when it is the only one', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    await say('what do you remember');
    await say('forget that');
    expect(store.calls).toEqual(['forget memory-0001 1']);
  });

  // p5-code-review P1 (CR5-7): a forget that was made while an older copy of the file could not be removed says so, in words that do not repeat what was forgotten, and is a warning
  // and not a plain success.
  it('says that an older copy of the file could not be removed yet, when what is forgotten is forgotten all the same', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    store.add('my cat is Mo');
    store.leftover = true;
    await say('what do you remember');
    const forgot = await say('forget number 1');
    expect(store.items.map((item) => item.text)).toEqual(['I prefer Edge']);
    const card = statusOf(forgot?.cards ?? []);
    expect(card.title).toBe('Forgotten, but an older copy is still on this PC');
    expect(card.tone).toBe('warning');
    expect(card.detail).toMatch(/another program/i);
    expect(card.detail).toMatch(/every change|every time/);
    expect(card.detail).not.toContain('my cat');
    expect(forgot?.speech).toBe('Forgotten, but an older copy could not be removed yet.');
  });

  it('says only "Forgotten" when there is no older copy that stays', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    await say('what do you remember');
    const forgot = await say('forget that');
    expect(statusOf(forgot?.cards ?? [])).toMatchObject({ title: 'Forgotten', tone: 'success' });
    expect(forgot?.speech).toBe('Forgotten.');
  });

  it('forgets the number of the list that was shown, and not of the memory as it is now', async () => {
    const { store, say } = setup();
    store.add('one');
    store.add('two');
    store.add('three');
    await say('what do you remember');
    // The list shown is 1 three, 2 two, 3 one; the memory changes behind it.
    store.add('four');
    await say('forget the third one');
    expect(store.calls).toEqual(['forget memory-0001 1']);
  });

  it('does not forget a thing that was edited after it was shown, and says so', async () => {
    const { store, say } = setup();
    const item = store.add('I prefer Edge');
    await say('what do you remember');
    item.version = 2;
    const answer = await say('forget number 1');
    expect(statusOf(answer?.cards ?? []).title).toBe('That has changed');
    expect(store.items).toHaveLength(1);
  });

  it('says that a thing is already gone, when the page forgot it first', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    await say('what do you remember');
    store.items = [];
    expect(statusOf((await say('forget number 1'))?.cards ?? []).title).toBe('Already forgotten');
  });

  it('does not keep the list that it showed once a forget of it went wrong: the numbers of it are not good any more', async () => {
    const { store, say } = setup();
    const item = store.add('I prefer Edge');
    await say('what do you remember');
    item.version = 2;
    expect(statusOf((await say('forget number 1'))?.cards ?? []).title).toBe('That has changed');
    expect(statusOf((await say('forget number 1'))?.cards ?? []).title).toBe('Which one?');
    expect(store.calls).toHaveLength(1);
  });

  it('forgets one thing by a number once: the numbers of the list that was shown are not good any more', async () => {
    const { store, say } = setup();
    store.add('one');
    store.add('two');
    await say('what do you remember');
    await say('forget number 1');
    const again = await say('forget number 1');
    expect(statusOf(again?.cards ?? []).title).toBe('Which one?');
    expect(store.calls).toHaveLength(1);
  });

  it('says which number is not in the list, and forgets nothing', async () => {
    const { store, say } = setup();
    store.add('one');
    store.add('two');
    await say('what do you remember');
    const answer = await say('forget number 3');
    expect(statusOf(answer?.cards ?? [])).toMatchObject({
      title: 'There is no number 3',
      detail: 'The list has 2.',
    });
    expect((await say('forget number 0'))?.cards[0]).toMatchObject({
      title: 'There is no number 0',
    });
    expect(store.calls).toEqual([]);
  });

  it('asks to be asked what it remembers first, when there is no list to take a number of', async () => {
    const { store, say } = setup();
    store.add('one');
    const answer = await say('forget number 1');
    expect(statusOf(answer?.cards ?? [])).toMatchObject({ title: 'Which one?' });
    expect(statusOf(answer?.cards ?? []).detail).toMatch(/what do you remember/);
    expect(store.calls).toEqual([]);
  });

  it('asks again for the list when one of the things that it listed is gone by the time that it is asked which', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge');
    store.add('my cat is Mo');
    await say('what do you remember');
    store.items.pop();
    const answer = await say('forget that');
    expect(statusOf(answer?.cards ?? []).title).toBe('That has changed');
    expect(await say('forget that')).toBeNull();
    expect(store.calls).toEqual([]);
  });

  it('forgets nothing of what was shown a while ago: the list is not good after five minutes', async () => {
    const { store, say } = setup();
    store.add('one');
    await say('what do you remember', AT);
    const later = new Date(AT.getTime() + 5 * 60_000 + 1);
    expect(await say('forget that', later)).toBeNull();
    expect(statusOf((await say('forget number 1', later))?.cards ?? []).title).toBe('Which one?');
    expect(store.calls).toEqual([]);
  });

  it('still forgets what was shown five minutes ago, to the millisecond', async () => {
    const { store, say } = setup();
    store.add('one');
    await say('what do you remember', AT);
    await say('forget that', new Date(AT.getTime() + 5 * 60_000));
    expect(store.calls).toEqual(['forget memory-0001 1']);
  });

  it('forgets nothing of what was shown before the memory changed in a way that matters: a forget, a private session, the switch', async () => {
    const { store, say } = setup();
    store.add('one');
    await say('what do you remember');
    store.generation += 1;
    expect(await say('forget that')).toBeNull();
    expect(store.calls).toEqual([]);
  });

  it.each([
    ['private', 'This is a private session'],
    ['locked', 'I cannot open my memory'],
    ['write-failed', 'I could not forget that'],
    ['unknown-outcome', 'I am not sure that was forgotten'],
  ] as const)(
    'says that it could not forget, when the memory refuses with %s',
    async (reason, title) => {
      const { store, say } = setup();
      store.add('one');
      await say('what do you remember');
      store.refuse = reason;
      const answer = await say('forget that');
      expect(statusOf(answer?.cards ?? []).title).toBe(title);
    },
  );

  it('does not forget everything from the bar: it says where that is done', async () => {
    const { store, say } = setup();
    store.add('one');
    const answer = await say('forget everything');
    expect(store.calls).toEqual([]);
    expect(statusOf(answer?.cards ?? [])).toMatchObject({
      title: 'Forgetting everything is done in Settings',
      detail: expect.stringContaining('Settings > Memory') as string,
    });
  });
});

// p5-code-review (P0): a card that is not a list (the "Remembered" card) took the place of the numbered list that was shown, so that "forget number 1" forgot
// the memory that had just been remembered, and not the one that the list showed as number 1.
describe('MemoryAssistant: the numbers of a list stay the numbers of the list, whatever is remembered after it', () => {
  it('forgets the memory that the list showed as number 1, though another was remembered after the list', async () => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    await say('what do you remember');
    await say('remember that my dog is Bo');
    const answer = await say('forget number 1');
    expect(store.calls.at(-1)).toBe('forget memory-0001 1');
    expect(store.items.map((item) => item.text)).toEqual(['my dog is Bo']);
    expect(statusOf(answer?.cards ?? []).title).toBe('Forgotten');
  });

  it('forgets what was just remembered when told to forget that, though a list was shown before it', async () => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    await say('what do you remember');
    await say('remember that my dog is Bo');
    await say('forget that');
    expect(store.calls.at(-1)).toBe('forget memory-0002 1');
    expect(store.items.map((item) => item.text)).toEqual(['my cat is Mo']);
  });

  it('asks which one when the list was shown after what was remembered: "that" is then the list', async () => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    await say('remember that my dog is Bo');
    await say('what do you remember');
    const answer = await say('forget that');
    expect(textOf(answer?.cards ?? []).title).toBe('Which one?');
    expect(store.calls.filter((call) => call.startsWith('forget '))).toEqual([]);
  });

  it('does not take a number of what was only remembered: it asks to be asked for the list first', async () => {
    const { store, say } = setup();
    await say('remember that my dog is Bo');
    const answer = await say('forget number 1');
    expect(statusOf(answer?.cards ?? []).title).toBe('Which one?');
    expect(statusOf(answer?.cards ?? []).detail).toMatch(/what do you remember/);
    expect(store.calls.filter((call) => call.startsWith('forget '))).toEqual([]);
  });

  it('forgets nothing by a number or by "that" once what was shown is forgotten: neither the list nor the last thing remembered is good any more', async () => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    await say('what do you remember');
    await say('remember that my dog is Bo');
    await say('forget number 1');
    expect(await say('forget that')).toBeNull();
    expect(statusOf((await say('forget number 1'))?.cards ?? []).title).toBe('Which one?');
    expect(store.calls.filter((call) => call.startsWith('forget '))).toHaveLength(1);
  });

  it('does not try again when the memory refused to forget: neither the list nor what was remembered is good after any answer', async () => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    await say('what do you remember');
    await say('remember that my dog is Bo');
    store.refuse = 'write-failed';
    expect(statusOf((await say('forget number 1'))?.cards ?? []).title).toBe(
      'I could not forget that',
    );
    store.refuse = null;
    expect(statusOf((await say('forget number 1'))?.cards ?? []).title).toBe('Which one?');
    expect(await say('forget that')).toBeNull();
    expect(store.items).toHaveLength(2);
  });

  it('is not about what was remembered a while ago, or before the memory changed in a way that matters', async () => {
    const { store, say } = setup();
    await say('remember that my dog is Bo', AT);
    const later = new Date(AT.getTime() + 5 * 60_000 + 1);
    expect(await say('forget that', later)).toBeNull();
    await say('remember that my cat is Mo', AT);
    store.generation += 1;
    expect(await say('forget that', AT)).toBeNull();
    expect(store.calls.filter((call) => call.startsWith('forget '))).toEqual([]);
  });

  it('is the browser that is kept, when another one is told: the card says to forget that first, though a list was shown before it', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, { key: 'default_browser', value: 'Edge' });
    store.add('I like tea');
    await say('what do you remember');
    await say('remember that my browser is Chrome');
    await say('forget that');
    expect(store.items.map((item) => item.text)).toEqual(['I like tea']);
  });
});

describe('MemoryAssistant: the buttons of a card are about the memory that the card shows', () => {
  /** What a button of the first card of an answer says. */
  const buttonOf = (answer: { cards: readonly Card[] } | null, at = 0): string => {
    const card = answer?.cards[0];
    const action = card?.actions?.[at];
    if (action?.type !== 'command') throw new Error(`no button at ${at}: ${JSON.stringify(card)}`);
    return action.text;
  };

  it('names the memory on the button of what was just remembered, with the version that it has', async () => {
    const { store, say } = setup();
    const answer = await say('remember that my cat is Mo');
    expect(buttonOf(answer)).toBe('forget memory memory-0001 version 1');
    expect(store.items.map((item) => item.id)).toEqual(['memory-0001']);
  });

  it('forgets the memory that a card shows when its button is pressed after another was remembered, and not the newest', async () => {
    const { store, say } = setup();
    const first = await say('remember that my cat is Mo');
    await say('remember that my sister is called Maya');
    expect(store.items.map((item) => item.text)).toEqual([
      'my cat is Mo',
      'my sister is called Maya',
    ]);
    const forgot = await say(buttonOf(first));
    expect(statusOf(forgot?.cards ?? []).title).toBe('Forgotten');
    expect(store.items.map((item) => item.text)).toEqual(['my sister is called Maya']);
    expect(store.calls.at(-1)).toBe('forget memory-0001 1');
  });

  it('says that it is forgotten already when the button is pressed again, and forgets nothing else', async () => {
    const { store, say } = setup();
    const first = await say('remember that my cat is Mo');
    await say('remember that my sister is called Maya');
    await say(buttonOf(first));
    const again = await say(buttonOf(first));
    expect(statusOf(again?.cards ?? []).title).toBe('Already forgotten');
    expect(store.items.map((item) => item.text)).toEqual(['my sister is called Maya']);
  });

  it('does not forget what was edited after the card was shown, and says so', async () => {
    const { store, say } = setup();
    const first = await say('remember that my cat is Mo');
    const [item] = store.items;
    if (item === undefined) throw new Error('nothing was kept');
    store.items = [{ ...item, version: 2, text: 'my cat is called Mo' }];
    const answer = await say(buttonOf(first));
    expect(statusOf(answer?.cards ?? []).title).toBe('That has changed');
    expect(store.items).toHaveLength(1);
  });

  it('names its own memory on each button of "Which one?", and a button that is pressed after the list has changed is still about its own', async () => {
    const { store, say } = setup();
    store.add('I prefer Edge', 3);
    store.add('my cat is Mo', 2);
    await say('what do you remember');
    const which = await say('forget that');
    // The list that was shown is 1 my cat is Mo (memory-0002, edited once), 2 I prefer Edge (memory-0001, edited twice).
    expect(buttonOf(which, 0)).toBe('forget memory memory-0002 version 2');
    expect(buttonOf(which, 1)).toBe('forget memory memory-0001 version 3');
    await say('remember that I like tea');
    const forgot = await say(buttonOf(which, 0));
    expect(statusOf(forgot?.cards ?? []).title).toBe('Forgotten');
    expect(store.items.map((item) => item.text)).toEqual(['I prefer Edge', 'I like tea']);
  });

  it('names the browser that is kept on the button that offers to forget it', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, { key: 'default_browser', value: 'Edge' });
    store.add('I like tea');
    const answer = await say('remember that my browser is Chrome');
    expect(statusOf(answer?.cards ?? []).title).toBe('I remember a different browser');
    expect(buttonOf(answer)).toBe('forget memory memory-0001 version 1');
    await say(buttonOf(answer));
    expect(store.items.map((item) => item.text)).toEqual(['I like tea']);
  });

  it('says that memory is off, and forgets nothing, when the button of a card is pressed with the switch off', async () => {
    const { store, say } = setup();
    const first = await say('remember that my cat is Mo');
    store.enabled = false;
    const answer = await say(buttonOf(first));
    expect(statusOf(answer?.cards ?? []).title).toBe('Memory is off');
    expect(store.items).toHaveLength(1);
    expect(store.calls).toEqual(['remember my cat is Mo fact']);
  });

  it('does not forget, and says that read-only mode is on, when the button of a card is pressed in read-only mode', async () => {
    const { store, readOnly, say } = setup();
    const first = await say('remember that my cat is Mo');
    readOnly.on = true;
    const answer = await say(buttonOf(first));
    expect(statusOf(answer?.cards ?? []).title).toBe('Read-only mode is on');
    expect(store.items).toHaveLength(1);
    expect(store.calls).toEqual(['remember my cat is Mo fact']);
  });

  it('says that this is a private session, and forgets nothing, when the button of a card is pressed in one', async () => {
    const { store, say } = setup();
    const first = await say('remember that my cat is Mo');
    store.private = true;
    const answer = await say(buttonOf(first));
    expect(statusOf(answer?.cards ?? []).title).toBe('This is a private session');
    expect(store.items).toHaveLength(1);
  });
});

describe('MemoryAssistant: when memory is off', () => {
  it.each([
    'remember that my cat is Mo',
    'what do you remember',
    'remember I prefer Edge',
    'forget number 1',
  ])('says that it is off, and does nothing, for %j', async (words) => {
    const { store, say } = setup();
    store.enabled = false;
    store.add('I prefer Edge');
    const answer = await say(words);
    expect(statusOf(answer?.cards ?? []).title).toBe('Memory is off');
    expect(answer?.speech).toBe('Memory is off.');
    // `remember` reaches the store, which refuses it; nothing else does.
    expect(store.calls.filter((call) => !call.startsWith('remember'))).toEqual([]);
    expect(store.items).toHaveLength(1);
  });

  it('leaves "forget that" to the rest of the assistant', async () => {
    const { store, say } = setup();
    store.enabled = false;
    expect(await say('forget that')).toBeNull();
  });
});

describe('MemoryAssistant: words that are not understood', () => {
  it.each([
    ['remember that', 'What should I remember?', /remember that/],
    ['remember that I like tea. Then open notepad', 'One thing at a time', /on its own/],
    ['remember that my password is hunter2', 'I do not keep secrets like that', /passwords/],
    ['remember I prefer Edge', 'Say it like this', /remember that/],
  ])('tells %j what to say, and does not pass it on', async (words, title, detail) => {
    const { store, say } = setup();
    const answer = await say(words);
    const card = statusOf(answer?.cards ?? []);
    expect(card.title).toBe(title);
    expect(card.detail).toMatch(detail);
    expect(store.calls).toEqual([]);
    expect(JSON.stringify(answer)).not.toMatch(/hunter2|Edge|\btea\b|notepad/);
  });
});

describe('MemoryAssistant: read-only mode', () => {
  const READ_ONLY = 'Read-only mode is on';

  it.each(['remember that my cat is Mo', 'forget number 1'])(
    'does not change the memory for %j, says that read-only mode is on, and does not touch the memory',
    async (words) => {
      const { store, readOnly, say } = setup();
      store.add('I prefer Edge');
      await say('what do you remember');
      readOnly.on = true;
      const answer = await say(words);
      expect(statusOf(answer?.cards ?? [])).toMatchObject({
        title: READ_ONLY,
        icon: 'lock',
        tone: 'warning',
      });
      expect(answer?.speech).toBe("Read-only mode is on, so I can't do that.");
      expect(store.calls).toEqual([]);
      expect(store.items).toHaveLength(1);
    },
  );

  it('does not forget what was shown, when "forget that" is said in read-only mode', async () => {
    const { store, readOnly, say } = setup();
    store.add('I prefer Edge');
    await say('what do you remember');
    readOnly.on = true;
    expect(statusOf((await say('forget that'))?.cards ?? []).title).toBe(READ_ONLY);
    expect(store.calls).toEqual([]);
    // The list is still what it was when the mode is off again.
    readOnly.on = false;
    await say('forget that');
    expect(store.calls).toEqual(['forget memory-0001 1']);
  });

  it('leaves "forget that" to the rest of the assistant when nothing was shown, read-only or not', async () => {
    const { readOnly, say } = setup();
    readOnly.on = true;
    expect(await say('forget that')).toBeNull();
  });

  it('still lists the memory and tells how to forget everything, which are no change', async () => {
    const { store, readOnly, say } = setup();
    store.add('I prefer Edge');
    readOnly.on = true;
    expect(textOf((await say('what do you remember'))?.cards ?? []).markdown).toBe(
      '1. I prefer Edge',
    );
    expect(statusOf((await say('forget everything'))?.cards ?? []).title).toBe(
      'Forgetting everything is done in Settings',
    );
  });

  describe('that comes on while a change is waiting behind another one', () => {
    /** A store whose changes wait until the test lets them, as they do in the real one when another change is under way. */
    function held() {
      const world = setup();
      let release: () => void = () => undefined;
      world.store.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { ...world, release };
    }

    it('does not keep a thing whose turn comes after read-only mode was turned on, though the mode was off when it was said', async () => {
      const { store, readOnly, say, release } = held();
      const answering = say('remember that my cat is Mo');
      readOnly.on = true;
      release();
      const answer = await answering;
      expect(statusOf(answer?.cards ?? [])).toMatchObject({
        title: 'Read-only mode is on',
        icon: 'lock',
        tone: 'warning',
      });
      expect(answer?.speech).toBe("Read-only mode is on, so I can't do that.");
      expect(store.items).toEqual([]);
    });

    it('does not forget a thing whose turn comes after read-only mode was turned on, and leaves the list that was shown as it was', async () => {
      const { store, readOnly, say } = setup();
      store.add('I prefer Edge');
      await say('what do you remember');
      let release: () => void = () => undefined;
      store.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const answering = say('forget that');
      readOnly.on = true;
      release();
      expect(statusOf((await answering)?.cards ?? []).title).toBe('Read-only mode is on');
      expect(store.items.map((item) => item.text)).toEqual(['I prefer Edge']);
    });

    it('does not keep a statement of the browser either, which is kept by the other way of the store, with its key', async () => {
      const { store, readOnly, say, release } = held();
      const answering = say('remember that my browser is Edge');
      readOnly.on = true;
      release();
      expect(statusOf((await answering)?.cards ?? []).title).toBe('Read-only mode is on');
      expect(store.items).toEqual([]);
    });

    it('keeps it when the mode is still off at its turn: the guard that it is given says nothing against it', async () => {
      const { store, say, release } = held();
      const answering = say('remember that my cat is Mo');
      release();
      expect(statusOf((await answering)?.cards ?? []).title).toBe('Remembered');
      expect(store.items.map((item) => item.text)).toEqual(['my cat is Mo']);
    });
  });
});

describe('MemoryAssistant: the switch is turned off while a forget is waiting behind another change (c-cor 183241 F3)', () => {
  /** The list is shown, and then the next change waits until the test lets it, as it does behind another change in the real store. */
  async function listed(...texts: string[]) {
    const world = setup();
    for (const text of texts) world.store.add(text);
    await world.say('what do you remember');
    let release: () => void = () => undefined;
    world.store.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { ...world, release };
  }

  it.each([
    ['by number', 'forget number 1'],
    ['by "forget that"', 'forget that'],
    ['by the button of its card', 'forget memory memory-0001 version 1'],
  ])(
    'does not forget what was asked for %s when the memory is off at its turn, and says that it is',
    async (_how, words) => {
      const { store, say, release } = await listed('my cat is Mo');
      const answering = say(words);
      store.enabled = false;
      release();
      const answer = await answering;
      expect(statusOf(answer?.cards ?? [])).toMatchObject({
        title: 'Memory is off',
        tone: 'warning',
      });
      expect(answer?.speech).toBe('Memory is off.');
      expect(store.items.map((item) => item.text)).toEqual(['my cat is Mo']);
    },
  );

  it('forgets it when the memory is still on at its turn', async () => {
    const { store, say, release } = await listed('my cat is Mo');
    const answering = say('forget number 1');
    release();
    expect(statusOf((await answering)?.cards ?? []).title).toBe('Forgotten');
    expect(store.items).toEqual([]);
  });
});

describe('MemoryAssistant: a change that the user stops while it waits behind another is not made (c-cor 183241 F2)', () => {
  function waiting() {
    const world = setup();
    let release: () => void = () => undefined;
    world.store.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { ...world, release, stop: new AbortController() };
  }

  // p5 delta code review (P1): a request whose change has begun cannot be stopped (a file is never left half written), and the emergency stop must not count it as one that
  // it stopped. The assistant tells when the turn of a change has come and nothing stood in its way: from then the change is made.
  describe('tells when the change of a request has begun', () => {
    /** Asks the memory, and says how many times it was told that the change had begun. */
    async function began(assistant: MemoryAssistant, words: string, signal?: AbortSignal) {
      const request = parseMemoryRequest(words);
      if (request === null) throw new Error(`not a request to the memory: ${words}`);
      let count = 0;
      await assistant.answer(request, AT, signal, () => {
        count += 1;
      });
      return count;
    }

    it('once for a new memory, once for a forget of what was shown, and never for a look', async () => {
      const { store, assistant, say } = setup();
      expect(await began(assistant, 'remember that my cat is Mo')).toBe(1);
      expect(await began(assistant, 'what do you remember')).toBe(0);
      await say('what do you remember');
      expect(await began(assistant, 'forget number 1')).toBe(1);
      expect(store.items).toEqual([]);
    });

    it('never for a request that was stopped before its turn, or that read-only mode or the switch stopped', async () => {
      const stopped = waiting();
      const first = began(stopped.assistant, 'remember that my cat is Mo', stopped.stop.signal);
      stopped.stop.abort();
      stopped.release();
      expect(await first).toBe(0);
      expect(stopped.store.items).toEqual([]);

      const readOnly = setup();
      readOnly.readOnly.on = true;
      expect(await began(readOnly.assistant, 'remember that my cat is Mo')).toBe(0);

      const off = setup();
      off.store.enabled = false;
      expect(await began(off.assistant, 'remember that my cat is Mo')).toBe(0);
    });

    it('not before the turn: a change that waits behind another has not begun', async () => {
      const { assistant, release } = waiting();
      let count = 0;
      const request = parseMemoryRequest('remember that my cat is Mo');
      if (request === null) throw new Error('a request');
      const answering = assistant.answer(request, AT, undefined, () => {
        count += 1;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(count).toBe(0);
      release();
      await answering;
      expect(count).toBe(1);
    });
  });

  it('does not keep what was asked for, and says that it was stopped and that nothing was changed', async () => {
    const { store, say, release, stop } = waiting();
    const answering = say('remember that my cat is Mo', AT, stop.signal);
    stop.abort();
    release();
    const answer = await answering;
    expect(statusOf(answer?.cards ?? [])).toMatchObject({ title: 'Stopped', tone: 'neutral' });
    expect(answer?.speech).toBe('Stopped. Nothing was changed.');
    expect(store.items).toEqual([]);
  });

  it('does not keep a statement of the browser either, which has its own key', async () => {
    const { store, say, release, stop } = waiting();
    const answering = say('remember that my browser is Edge', AT, stop.signal);
    stop.abort();
    release();
    expect(statusOf((await answering)?.cards ?? []).title).toBe('Stopped');
    expect(store.items).toEqual([]);
  });

  it.each([
    ['by number', 'forget number 1'],
    ['by "forget that"', 'forget that'],
    ['by the button of its card', 'forget memory memory-0001 version 1'],
  ])('does not forget what was asked for %s', async (_how, words) => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    await say('what do you remember');
    let free: () => void = () => undefined;
    store.hold = new Promise<void>((resolve) => {
      free = resolve;
    });
    const stop = new AbortController();
    const answering = say(words, AT, stop.signal);
    stop.abort();
    free();
    expect(statusOf((await answering)?.cards ?? []).title).toBe('Stopped');
    expect(store.items.map((item) => item.text)).toEqual(['my cat is Mo']);
  });

  it('makes a change whose request was not stopped, with the signal that it was given and with none', async () => {
    const first = waiting();
    const answering = first.say('remember that my cat is Mo', AT, first.stop.signal);
    first.release();
    expect(statusOf((await answering)?.cards ?? []).title).toBe('Remembered');
    expect(first.store.items.map((item) => item.text)).toEqual(['my cat is Mo']);

    const second = setup();
    expect(statusOf((await second.say('remember that my dog is Rex'))?.cards ?? []).title).toBe(
      'Remembered',
    );
  });

  it('is stopped before the memory is touched when the stop came first of all', async () => {
    const { store, say } = setup();
    const stop = new AbortController();
    stop.abort();
    const answer = await say('remember that my cat is Mo', AT, stop.signal);
    expect(statusOf(answer?.cards ?? []).title).toBe('Stopped');
    expect(store.items).toEqual([]);
  });
});

// c-cor 234612 F1 (P0): a change whose write had begun when the user stopped it is whole (a file is never left half written), and it finished after they had
// opened the bar again and asked what is remembered: the list showed the one memory that there was, and the change that they had stopped, whose answer they
// never saw, became what "forget that" meant. A change that was stopped makes no thing that "that" means: it is not offered, and not shown.
describe('MemoryAssistant: what the user stopped is not what "that" means, though it was made whole (c-cor 234612 F1)', () => {
  /** "my cat is Mo" is kept; a request to keep something else is begun (the turn of its change has come) and the user stops it while it is written. */
  async function stoppedWhileWritten(words: string) {
    const world = setup();
    world.store.add('my cat is Mo');
    let finish: () => void = () => undefined;
    world.store.writing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const stop = new AbortController();
    const teaching = world.say(words, AT, stop.signal);
    await Promise.resolve();
    stop.abort();
    world.store.writing = null;
    return { ...world, finish, teaching };
  }

  it('forgets the memory that the list showed, and not the one that was written after the stop, when told to forget that', async () => {
    const { store, say, finish, teaching } = await stoppedWhileWritten(
      'remember that my dog is Bo',
    );
    // The bar is opened again, and shows what there is: one memory.
    expect(textOf((await say('what do you remember'))?.cards ?? []).markdown).toBe(
      '1. my cat is Mo',
    );
    finish();
    await teaching;
    // The write was whole, and is not undone.
    expect(store.items.map((item) => item.text)).toEqual(['my cat is Mo', 'my dog is Bo']);
    const answer = await say('forget that');
    expect(statusOf(answer?.cards ?? []).title).toBe('Forgotten');
    expect(store.calls.at(-1)).toBe('forget memory-0001 1');
    expect(store.items.map((item) => item.text)).toEqual(['my dog is Bo']);
  });

  it('is not an answer of the memory, and forgets nothing, when told to forget that and nothing was shown: what the user stopped is not what they were shown', async () => {
    const { store, say, finish, teaching } = await stoppedWhileWritten(
      'remember that my dog is Bo',
    );
    finish();
    await teaching;
    expect(store.items).toHaveLength(2);
    // "forget that" with nothing shown is what the user says to dismiss the bar.
    expect(await say('forget that')).toBeNull();
    expect(store.items).toHaveLength(2);
  });

  it('does not make a statement of the browser that was stopped what "that" means either', async () => {
    const { store, say, finish, teaching } = await stoppedWhileWritten(
      'remember that my browser is Chrome',
    );
    finish();
    await teaching;
    expect(store.items.map((item) => item.text)).toEqual(['my cat is Mo', 'my browser is Chrome']);
    expect(await say('forget that')).toBeNull();
  });

  it('does not offer the old browser for forgetting when the user stopped the request whose answer says so: the card was never shown', async () => {
    const { store, say } = setup();
    const stop = new AbortController();
    // Another request keeps a browser between the look of this one and the turn of its change, and the user stops this one when its turn has come.
    store.onRemember = () => {
      store.onRemember = null;
      store.add('my browser is Edge', 1, { key: 'default_browser', value: 'Edge' });
    };
    store.afterTurn = () => stop.abort();
    const answer = await say('remember that my browser is Chrome', AT, stop.signal);
    expect(statusOf(answer?.cards ?? []).title).toBe('I remember a different browser');
    expect(await say('forget that')).toBeNull();
    expect(store.items).toHaveLength(1);
  });

  it('still makes "forget that" mean what was kept, and what is offered, when the request was not stopped', async () => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    store.writing = Promise.resolve();
    await say('remember that my dog is Bo', AT, new AbortController().signal);
    await say('forget that');
    expect(store.items.map((item) => item.text)).toEqual(['my cat is Mo']);
  });
});

describe('MemoryAssistant: what does not need the memory does not open it (c-cor 183241 F4)', () => {
  it.each([
    'remember that my cat is Mo',
    'what do you remember',
    'forget number 1',
    'forget memory memory-0001 version 1',
  ])('says that it is off for %j without asking what the memory holds', async (words) => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    store.enabled = false;
    store.viewCalls = 0;
    const answer = await say(words);
    expect(statusOf(answer?.cards ?? []).title).toBe('Memory is off');
    expect(store.viewCalls).toBe(0);
  });

  it('refuses a remember in a private session without asking what the memory holds', async () => {
    const { store, say } = setup();
    store.add('my cat is Mo');
    store.private = true;
    store.viewCalls = 0;
    const answer = await say('remember that my browser is Edge');
    expect(statusOf(answer?.cards ?? []).title).toBe('This is a private session');
    expect(store.viewCalls).toBe(0);
  });
});

describe('MemoryAssistant: what a request is made of', () => {
  it('answers with cards that have an id and the time of the request, and never with a task or a stream', async () => {
    const { say } = setup();
    const answer = await say('remember that I prefer Edge');
    expect(
      answer?.cards.every((card) => card.id.startsWith('card-') && card.createdAt === AT.getTime()),
    ).toBe(true);
    expect(answer?.cards.every((card) => card.kind === 'status' || card.kind === 'text')).toBe(
      true,
    );
  });

  it('keeps a text that is as long as the memory allows, whole', async () => {
    const { store, say } = setup();
    const long = `${'word '.repeat(59)}abcde`;
    expect(long).toHaveLength(MEMORY_LIMITS.textChars);
    await say(`remember that ${long}`);
    expect(store.calls).toEqual([`remember ${long} fact`]);
  });

  it('knows no request that is not one of the grammar', async () => {
    const { assistant } = setup();
    const odd = { type: 'something-else' } as unknown as MemoryRequest;
    await expect(assistant.answer(odd, AT)).rejects.toThrow();
  });
});

describe('MemoryAssistant: the browser of the user', () => {
  const EDGE = { key: 'default_browser', value: 'Edge' } as const;

  it.each([
    ['remember that my browser is Edge', 'my browser is Edge', 'Edge'],
    ['remember that I prefer Chrome', 'I prefer Chrome', 'Chrome'],
    ['remember that Firefox is my default browser', 'Firefox is my default browser', 'Firefox'],
    ['remember that I use Brave as my browser', 'I use Brave as my browser', 'Brave'],
    ['remember that my browser is Google Chrome', 'my browser is Google Chrome', 'Chrome'],
  ])(
    'keeps "%s" as a preference with its key and the name of the browser',
    async (words, text, value) => {
      const { store, say } = setup();
      const answer = await say(words);
      expect(store.typedCalls).toEqual([
        { text, kind: 'preference', typed: { key: 'default_browser', value } },
      ]);
      expect(statusOf(answer?.cards ?? []).title).toBe('Remembered');
      expect(answer?.speech).toBe('Remembered.');
    },
  );

  it.each([
    'remember that my cat is Mo',
    "remember that I don't use Edge",
    'remember that my browser is not Edge',
    'remember that I prefer Edge when it is not on battery',
    'remember that my browser is Edge or Chrome',
    'remember that I prefer Edge and Chrome',
    'remember that my browser is Netscape',
  ])('keeps "%s" as words, with no key that a command could read', async (words) => {
    const { store, say } = setup();
    await say(words);
    expect(store.typedCalls).toHaveLength(1);
    expect(store.typedCalls[0]).toMatchObject({ kind: 'fact', typed: undefined });
  });

  it('says that it knows already what it is told twice, and keeps nothing again', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    const answer = await say('remember that I prefer Microsoft Edge');
    expect(store.typedCalls).toEqual([]);
    const card = statusOf(answer?.cards ?? []);
    expect(card.title).toBe('I already remember that');
    expect(card.tone).toBe('neutral');
    expect(answer?.speech).toBe('I already know that.');
    expect(store.items).toHaveLength(1);
  });

  it('says that this is a private session, and nothing else, for a browser that is told in one: not that another is kept, and nothing is offered for forgetting', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    store.private = true;
    const answer = await say('remember that my browser is Chrome');
    const card = statusOf(answer?.cards ?? []);
    expect(card.title).toBe('This is a private session');
    expect(card.actions).toBeUndefined();
    expect(answer?.speech).toBe('This is a private session, so I did not change my memory.');
    expect(store.typedCalls).toEqual([]);
    // Nothing of the memory was shown: "forget that" is still what the user says to dismiss the bar.
    expect(await say('forget that')).toBeNull();
  });

  it('does not say that it remembers the same browser already, in a private session: it says that this is one', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    store.private = true;
    const answer = await say('remember that I prefer Microsoft Edge');
    expect(statusOf(answer?.cards ?? []).title).toBe('This is a private session');
    expect(store.typedCalls).toEqual([]);
  });

  it('says the same for words that are no browser, and does not ask the memory to keep them', async () => {
    const { store, say } = setup();
    store.private = true;
    const answer = await say('remember that my cat is Mo');
    expect(statusOf(answer?.cards ?? []).title).toBe('This is a private session');
    expect(store.typedCalls).toEqual([]);
  });

  it('is not troubled by a private session that is over: the browser is kept as before', async () => {
    const { store, say } = setup();
    store.private = true;
    await say('remember that my browser is Edge');
    store.private = false;
    const answer = await say('remember that my browser is Edge');
    expect(statusOf(answer?.cards ?? []).title).toBe('Remembered');
  });

  it('does not keep another browser beside the one that is kept: it says so, and offers to forget the old one', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    const answer = await say('remember that my browser is Chrome');
    expect(store.typedCalls).toEqual([]);
    const card = statusOf(answer?.cards ?? []);
    expect(card.title).toBe('I remember a different browser');
    expect(card.tone).toBe('warning');
    expect(card.detail).toContain('my browser is Edge');
    expect(card.actions).toEqual([
      { type: 'command', label: 'Forget it', text: 'forget memory memory-0001 version 1' },
    ]);
    // What is said aloud never holds what the user said.
    expect(answer?.speech).toBe('I remember a different browser. Forget that one first.');
    expect(store.items).toHaveLength(1);
  });

  // c-win 232603 F1: Opera and Opera GX are two apps (two shortcuts, two profiles): teaching the one when the other is kept is a different browser, and not
  // "I already remember that".
  it.each([
    ['Opera GX', 'Opera', 'my browser is Opera', 'remember that my browser is Opera GX'],
    ['Opera', 'Opera GX', 'my browser is Opera GX', 'remember that my browser is Opera'],
  ])(
    'says that a different browser is kept, and keeps nothing, when %s is taught and %s is kept',
    async (_taught, kept, text, words) => {
      const { store, say } = setup();
      store.add(text, 1, { key: 'default_browser', value: kept });
      const answer = await say(words);
      expect(store.typedCalls).toEqual([]);
      const card = statusOf(answer?.cards ?? []);
      expect(card.title).toBe('I remember a different browser');
      expect(card.detail).toContain(text);
      expect(store.items).toHaveLength(1);
    },
  );

  it('forgets the old browser when the user says so next, and takes the new one after that', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    await say('remember that my browser is Chrome');
    const forgotten = await say('forget that');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(store.items).toEqual([]);
    await say('remember that my browser is Chrome');
    expect(store.typedCalls).toEqual([
      {
        text: 'my browser is Chrome',
        kind: 'preference',
        typed: { key: 'default_browser', value: 'Chrome' },
      },
    ]);
  });

  it('offers the first of the browsers that are kept when there is more than one, and does not add a third', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    store.add('I prefer Firefox', 1, { key: 'default_browser', value: 'Firefox' });
    const answer = await say('remember that my browser is Brave');
    expect(store.typedCalls).toEqual([]);
    expect(statusOf(answer?.cards ?? []).title).toBe('I remember a different browser');
  });

  it('knows the browser that is kept when it is the same as another that is kept beside it', async () => {
    const { store, say } = setup();
    store.add('I prefer Firefox', 1, { key: 'default_browser', value: 'Firefox' });
    store.add('my browser is Edge', 1, EDGE);
    const answer = await say('remember that my browser is Edge');
    expect(statusOf(answer?.cards ?? []).title).toBe('I already remember that');
  });

  // p5-code-review P1: the assistant looks at what is kept before it asks the store, and two requests that are made together both look before either
  // is kept. The store looks again at the turn of the change, and says that the key is held: the assistant then says what is kept, as it would have.
  describe('a browser that is taught while another request is made for the same key', () => {
    it('says that a different browser is kept, and offers to forget it, and keeps nothing, when the other request got in first', async () => {
      const { store, say } = setup();
      store.onRemember = () => {
        store.onRemember = null;
        store.add('my browser is Edge', 1, EDGE);
      };
      const answer = await say('remember that my browser is Chrome');
      const card = statusOf(answer?.cards ?? []);
      expect(card.title).toBe('I remember a different browser');
      expect(card.actions).toEqual([
        { type: 'command', label: 'Forget it', text: 'forget memory memory-0001 version 1' },
      ]);
      expect(store.items.map((item) => item.text)).toEqual(['my browser is Edge']);
    });

    it('says that it knows the browser, and keeps nothing more, when the other request got in first with the same one', async () => {
      const { store, say } = setup();
      store.onRemember = () => {
        store.onRemember = null;
        store.add('I prefer Edge', 1, EDGE);
      };
      const answer = await say('remember that my browser is Edge');
      expect(statusOf(answer?.cards ?? []).title).toBe('I already remember that');
      expect(store.items.map((item) => item.text)).toEqual(['I prefer Edge']);
    });

    it('says in plain words that it could not keep it, when the key is held and what holds it is gone again by the time that it looks', async () => {
      const { store, say } = setup();
      store.refuse = 'held';
      const card = statusOf((await say('remember that my browser is Chrome'))?.cards ?? []);
      expect(card.title).toBe('I already have one like that');
      expect(card.tone).toBe('warning');
      expect(store.items).toEqual([]);
    });
  });

  it('is not troubled by what is kept as words about a browser', async () => {
    const { store, say } = setup();
    store.add('I do not like Chrome');
    await say('remember that my browser is Edge');
    expect(store.typedCalls).toHaveLength(1);
  });

  it('is not troubled by a key whose value is not the name of a browser that is known', async () => {
    const { store, say } = setup();
    store.add('my browser is Netscape', 1, { key: 'default_browser', value: 'Netscape' });
    await say('remember that my browser is Edge');
    expect(store.typedCalls).toHaveLength(1);
  });

  it('is not troubled by a thing that is kept under another key, whatever its value is', async () => {
    const { store, say } = setup();
    store.add('my colour is Edge', 1, { key: 'favourite_colour', value: 'Edge' });
    store.add('my colour is Chrome', 1, { key: 'favourite_colour', value: 'Chrome' });
    const answer = await say('remember that my browser is Edge');
    expect(statusOf(answer?.cards ?? []).title).toBe('Remembered');
    expect(store.typedCalls).toHaveLength(1);
  });

  it('lets the store say why when the memory cannot be read, and looks at nothing of it', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    store.state = 'locked';
    store.refuse = 'locked';
    const answer = await say('remember that my browser is Chrome');
    expect(store.typedCalls).toHaveLength(1);
    expect(statusOf(answer?.cards ?? []).title).toBe('I cannot open my memory');
  });

  it('is refused in read-only mode before it looks at anything, as every request that changes the memory is', async () => {
    const { store, readOnly, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    readOnly.on = true;
    const answer = await say('remember that my browser is Chrome');
    expect(statusOf(answer?.cards ?? []).title).toBe('Read-only mode is on');
    expect(store.typedCalls).toEqual([]);
  });

  it('is told that the memory is off, and keeps nothing', async () => {
    const { store, say } = setup();
    store.enabled = false;
    const answer = await say('remember that my browser is Edge');
    expect(statusOf(answer?.cards ?? []).title).toBe('Memory is off');
    expect(store.typedCalls).toEqual([]);
  });

  it('shows the memory that was kept as one that "forget that" is about', async () => {
    const { store, say } = setup();
    await say('remember that my browser is Edge');
    const forgotten = await say('forget that');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(store.items).toEqual([]);
  });
});

// c-adv 072510 F1 (P0): what "forget that" is about is what the last answer of the memory was about. A browser that is told again while it is kept already was answered with "I already remember that" and left
// the memory that was kept before it (the cat) as the one that "that" meant, so that "forget that" forgot the cat, of which the user had not spoken. The same for words that were refused or not understood.
describe('MemoryAssistant: "forget that" after an answer that kept nothing (c-adv 072510 F1)', () => {
  const EDGE = { key: 'default_browser', value: 'Edge' } as const;
  const texts = (store: { items: MemoryItem[] }): string[] => store.items.map((item) => item.text);

  it.each(['remember that I prefer Microsoft Edge', 'remember that my browser is Edge'])(
    'is the browser that is kept already and was told again (%s), and not the memory that was kept before it',
    async (words) => {
      const { store, say } = setup();
      store.add('my browser is Edge', 1, EDGE);
      await say('remember that my cat is called Mo');
      expect(texts(store)).toEqual(['my browser is Edge', 'my cat is called Mo']);

      const told = await say(words);
      expect(statusOf(told?.cards ?? []).title).toBe('I already remember that');
      const forgotten = await say('forget that');
      expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
      expect(texts(store)).toEqual(['my cat is called Mo']);
    },
  );

  it('is the browser that another request kept between the look and the turn of this one, and not the memory that was kept before it', async () => {
    const { store, say } = setup();
    await say('remember that my cat is called Mo');
    store.onRemember = () => {
      store.onRemember = null;
      store.add('my browser is Edge', 1, EDGE);
    };

    const told = await say('remember that my browser is Edge');
    expect(statusOf(told?.cards ?? []).title).toBe('I already remember that');
    const forgotten = await say('forget that');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it('is the old browser that is offered for forgetting when another is told, as it was, and not the memory that was kept before it', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    await say('remember that my cat is called Mo');
    const told = await say('remember that my browser is Chrome');
    expect(statusOf(told?.cards ?? []).title).toBe('I remember a different browser');
    await say('forget that');
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it.each([
    ['full', 'My memory is full'],
    ['invalid', 'That is too long to remember'],
  ] as const)(
    'is nothing after words that the memory refused (%s): the memory that was kept before them is not forgotten',
    async (reason, title) => {
      const { store, say } = setup();
      await say('remember that my cat is called Mo');
      store.refuse = reason;
      const told = await say('remember that my dog is called Bo');
      expect(statusOf(told?.cards ?? []).title).toBe(title);
      store.refuse = null;

      expect(await say('forget that')).toBeNull();
      expect(texts(store)).toEqual(['my cat is called Mo']);
    },
  );

  it.each(['remember that', 'remember that my password is hunter2'])(
    'is nothing after words that were not understood or are a secret (%s): the memory that was kept before them is not forgotten',
    async (words) => {
      const { store, say } = setup();
      await say('remember that my cat is called Mo');
      const told = await say(words);
      expect(told).not.toBeNull();

      expect(await say('forget that')).toBeNull();
      expect(texts(store)).toEqual(['my cat is called Mo']);
    },
  );

  it('keeps what "that" meant when the request was stopped: its answer was never shown, and the last thing that the user saw is the card of the memory that was kept', async () => {
    const { store, say } = setup();
    store.add('my browser is Edge', 1, EDGE);
    await say('remember that my cat is called Mo');
    const stopped = new AbortController();
    stopped.abort();
    await say('remember that my browser is Edge', AT, stopped.signal);
    await say('remember that', AT, stopped.signal);

    const forgotten = await say('forget that');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual(['my browser is Edge']);
  });

  it('is nothing after words that were refused when a list was shown before them: "forget that" asks nothing and forgets nothing, and the numbers of the list are still the numbers of the list', async () => {
    const { store, say } = setup();
    await say('remember that my cat is called Mo');
    await say('remember that my dog is called Bo');
    await say('what do you remember');
    store.refuse = 'full';
    await say('remember that my fish is called Finn');
    store.refuse = null;

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my cat is called Mo', 'my dog is called Bo']);
    // A request that names its memory is not "that": the list that was shown is what its numbers are of.
    const forgotten = await say('forget number 2');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual(['my dog is called Bo']);
  });
});

// c-cor 083709 F1 (P0): a list of one memory, then words that were refused, then "forget that": the memory of the list was forgotten, though the last thing that the user was told was about no memory.
describe('MemoryAssistant: "forget that" after an answer that is about no memory, though a list of one memory was shown before it (c-cor 083709 F1)', () => {
  const texts = (store: { items: MemoryItem[] }): string[] => store.items.map((item) => item.text);

  async function listedOne() {
    const world = setup();
    world.store.add('my cat is called Mo', 1);
    const shown = await world.say('what do you remember');
    expect(textOf(shown?.cards ?? []).title).toBe('What I remember');
    return world;
  }

  it('is nothing after "remember that" with nothing to remember: the sequence of the report', async () => {
    const { store, say } = await listedOne();
    const told = await say('remember that');
    expect(statusOf(told?.cards ?? []).title).toBe('What should I remember?');

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it.each([
    ['not understood', 'remember that', null],
    ['a secret', 'remember that my password is hunter2', null],
    ['full', 'remember that my dog is called Bo', 'full'],
    ['invalid', 'remember that my dog is called Bo', 'invalid'],
  ] as const)(
    'is nothing after words that the memory did not keep (%s)',
    async (_what, words, refuse) => {
      const { store, say } = await listedOne();
      store.refuse = refuse;
      const told = await say(words);
      expect(told).not.toBeNull();
      store.refuse = null;

      expect(await say('forget that')).toBeNull();
      expect(texts(store)).toEqual(['my cat is called Mo']);
    },
  );

  it('is nothing after a request for everything to be forgotten, which is answered by where to do it', async () => {
    const { store, say } = await listedOne();
    const told = await say('forget everything');
    expect(statusOf(told?.cards ?? []).title).toBe('Forgetting everything is done in Settings');

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it('is nothing after words that were refused in read-only mode, and when the mode is over', async () => {
    const { store, readOnly, say } = await listedOne();
    readOnly.on = true;
    const told = await say('remember that my dog is called Bo');
    expect(statusOf(told?.cards ?? []).title).toBe('Read-only mode is on');
    readOnly.on = false;

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it('is nothing after words that were refused in a private session, and when the session is over', async () => {
    const { store, say } = await listedOne();
    store.private = true;
    const told = await say('remember that my dog is called Bo');
    expect(statusOf(told?.cards ?? []).title).toBe('This is a private session');
    store.private = false;

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it('is nothing after the answer that the memory is off, and when it is on again', async () => {
    const { store, say } = await listedOne();
    store.enabled = false;
    const told = await say('remember that my dog is called Bo');
    expect(statusOf(told?.cards ?? []).title).toBe('Memory is off');
    store.enabled = true;

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it('is nothing after the answer that the memory cannot be read, and when it can be again', async () => {
    const { store, say } = await listedOne();
    store.state = 'locked';
    const told = await say('what do you remember');
    expect(statusOf(told?.cards ?? []).title).toBe('I cannot open my memory');
    store.state = 'ready';

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it('is nothing in read-only mode either: no answer that the mode is read-only, when there is nothing that "that" is about', async () => {
    const { store, readOnly, say } = await listedOne();
    await say('remember that');
    readOnly.on = true;

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it('leaves the numbers of the list as they were: "forget number 1" forgets the memory of the list', async () => {
    const { store, say } = await listedOne();
    await say('remember that');
    expect(await say('forget that')).toBeNull();

    const forgotten = await say('forget number 1');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual([]);
  });

  it('is the list again when the user asks for it again: what is shown anew is what "that" is about', async () => {
    const { store, say } = await listedOne();
    await say('remember that');
    await say('what do you remember');

    const forgotten = await say('forget that');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual([]);
  });

  it('is the memory that was kept after the words that were refused, and not nothing', async () => {
    const { store, say } = await listedOne();
    await say('remember that');
    await say('remember that my dog is called Bo');

    const forgotten = await say('forget that');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual(['my cat is called Mo']);
  });

  it('keeps what "that" meant when the request that was refused was stopped: its answer was never shown, and the list is the last thing that the user saw', async () => {
    const { store, say } = await listedOne();
    const stopped = new AbortController();
    stopped.abort();
    await say('remember that', AT, stopped.signal);
    await say('forget everything', AT, stopped.signal);

    const forgotten = await say('forget that');
    expect(statusOf(forgotten?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual([]);
  });
});

// c-adv 142029 F1 (P0), the third of one kind (c-adv 072510 F1, c-cor 083709 F1): a forget by a number that was refused (no number on the list, or no list) said so and left "that" about the memory that
// was kept last, and "forget that" then forgot it, though the user had never spoken of it. "That" is about what the last answer named, and nothing else: this is made for every answer in one place, and not
// where each of them is made, so that no answer, today's or one that is added, can leave "that" as an earlier one made it.
describe('MemoryAssistant: "forget that" is about what the last answer named (c-adv 142029 F1)', () => {
  const texts = (store: { items: MemoryItem[] }): string[] => store.items.map((item) => item.text);

  it.each([false, true])(
    'a forget by a number that is not there leaves "that" about nothing, whether a list was shown before the memory was kept (%s)',
    async (listShown) => {
      const { store, say } = setup();
      await say('remember that my dog is Bo');
      if (listShown) await say('what do you remember');
      await say('remember that my cat is Mo');
      const failed = await say('forget number 2');
      expect(failed?.cards[0]).toMatchObject({
        title: listShown ? 'There is no number 2' : 'Which one?',
      });
      expect(await say('forget that')).toBeNull();
      expect(texts(store)).toEqual(['my dog is Bo', 'my cat is Mo']);
      expect(store.calls.filter((call) => call.startsWith('forget '))).toEqual([]);
    },
  );

  it('keeps the numbers of the list that was shown good after a number that is not on it: the corrected number forgets what the list showed', async () => {
    const { store, say } = setup();
    store.add('my dog is Bo');
    await say('what do you remember');
    await say('remember that my cat is Mo');
    expect(statusOf((await say('forget number 7'))?.cards ?? []).title).toBe(
      'There is no number 7',
    );
    expect(statusOf((await say('forget number 1'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual(['my cat is Mo']);
  });

  it.each([
    ['a number', 'forget number 1'],
    ['the button of a card', 'forget memory memory-0001 version 1'],
  ])(
    'a forget by %s that read-only mode refused leaves "that" about nothing once it is over',
    async (_how, words) => {
      const { store, readOnly, say } = setup();
      await say('remember that my dog is Bo');
      await say('what do you remember');
      await say('remember that my cat is Mo');
      readOnly.on = true;
      expect(statusOf((await say(words))?.cards ?? []).title).toBe('Read-only mode is on');
      readOnly.on = false;
      expect(await say('forget that')).toBeNull();
      expect(texts(store)).toEqual(['my dog is Bo', 'my cat is Mo']);
    },
  );

  it('keeps what "that" meant when the request that was refused was stopped: its answer was never shown', async () => {
    const { store, say } = setup();
    await say('remember that my dog is Bo');
    await say('remember that my cat is Mo');
    const stopped = new AbortController();
    stopped.abort();
    await say('forget number 3', AT, stopped.signal);
    expect(statusOf((await say('forget that'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual(['my dog is Bo']);
  });

  it('does not tell the stop that a change has begun for an answer that changes nothing', async () => {
    const { assistant } = setup();
    let began = 0;
    for (const words of ['remember that', 'forget everything', 'forget number 4']) {
      const request = parseMemoryRequest(words);
      if (request === null) throw new Error(`not a request to the memory: ${words}`);
      await assistant.answer(request, AT, undefined, () => {
        began += 1;
      });
    }
    expect(began).toBe(0);
  });

  // The rules of "that", written again as a model and held to every order of requests: what was kept last, or the list that was shown after it, and nothing that a refused or an
  // unrelated answer came between; the numbers are those of the list that was shown last, until something is forgotten. A write may be slow, and end, kept or refused, after other answers
  // ended (c-adv 193510 F1): what "that" is about is what the answer that ENDED last named.
  describe('over any order of requests', () => {
    const EVERYTHING = [
      'remember',
      'remember',
      'show',
      'show',
      'number',
      'number',
      'that',
      'that',
      'refused',
      'all',
      'exact',
      'readOnly',
      'slowStart',
      'slowStart',
      'slowEnd',
      'slowEnd',
      'wait',
      'wait',
      'stopped',
      'stopped',
    ] as const;
    type Operation = (typeof EVERYTHING)[number];
    /** Any order. */
    const anyOrder = (random: Random): readonly Operation[] =>
      random.list(6, 40, () => random.pick(EVERYTHING));
    /**
     * What overlaps and what time does to it (c-cor 201401 F1): a write is asked for and waits, answers end before it while the clock moves (a list, a memory kept), the write ends, kept or refused, and the clock
     * goes on across the five minutes of what was asked for, where "that" is said.
     */
    const overlapping = (random: Random): readonly Operation[] => [
      'remember',
      'slowStart',
      ...random.list(1, 3, () => random.pick(['wait', 'show', 'remember'] as const)),
      'slowEnd',
      ...random.list(1, 2, () => random.pick(['wait', 'show'] as const)),
      'wait',
      'that',
      'that',
    ];

    const followTheModel =
      (planOf: (random: Random) => readonly Operation[]) =>
      async (random: Random): Promise<void> => {
        const { store, readOnly, say: sayAt, card } = setup();
        /** The time of the requests, which moves between them: what was shown is good for five minutes from the request that it was shown for. */
        let clock = AT.getTime();
        const say = (words: string) => sayAt(words, new Date(clock));
        let kept = 0;
        /** What the user was last told, and when its request was made: the list that the numbers are of, and what "that" is about (the last answer that ended named it, and nothing older takes its place). */
        interface Seen {
          ids: string[];
          at: number;
        }
        const model = { listed: null as Seen | null, subject: null as Seen | null };
        const fresh = (seen: Seen | null): Seen | null =>
          seen !== null && clock - seen.at <= 5 * 60_000 ? seen : null;
        const expectedIds = new Set<string>();
        let slow: { answer: ReturnType<typeof say>; release: () => void; at: number } | null = null;
        /** The write that was slow ends, kept or refused: it is the answer that ended last, whatever ended while it waited, and it was asked for when the write began. */
        const endSlow = async (label: string, refuse: boolean): Promise<void> => {
          if (slow === null) return;
          const { answer, release, at } = slow;
          slow = null;
          store.refuse = refuse ? 'write-failed' : null;
          release();
          const said = await answer;
          store.refuse = null;
          store.slow = null;
          if (refuse || readOnly.on) {
            model.subject = { ids: [], at };
            expect(statusOf(said?.cards ?? []).title, label).toBe(
              readOnly.on ? 'Read-only mode is on' : 'I could not save that',
            );
          } else {
            const item = store.items.at(-1);
            if (item === undefined) throw new Error(`${label}: nothing was kept`);
            expectedIds.add(item.id);
            model.subject = { ids: [item.id], at };
          }
        };
        const plan = planOf(random);
        for (let step = 0; step < plan.length; step += 1) {
          const operation = plan[step];
          if (operation === undefined) break;
          const label = `step ${step}: ${operation}`;
          switch (operation) {
            case 'wait': {
              // To a moment that matters, most of the time: the end of the five minutes of something that was asked for (a write that waits, the list, what was kept), to the millisecond on either side of it; else a little.
              const marks = [model.listed?.at, model.subject?.at, slow?.at].filter(
                (at): at is number => at !== undefined,
              );
              const mark = marks.length > 0 && random.chance(0.8) ? random.pick(marks) : undefined;
              const small = random.pick([0, 1, 100]);
              if (mark === undefined) clock += small + random.pick([1, 1_000, 60_000]);
              else clock = Math.max(clock + small, mark + 5 * 60_000 + random.int(-1, 1));
              break;
            }
            case 'slowStart': {
              if (slow !== null || readOnly.on) break;
              kept += 1;
              const text = `I keep thing ${kept}`;
              let release: () => void = () => undefined;
              store.slow = {
                text,
                until: new Promise<void>((resolve) => {
                  release = resolve;
                }),
              };
              slow = { answer: say(`remember that ${text}`), release, at: clock };
              break;
            }
            case 'slowEnd':
              await endSlow(label, random.chance(0.5));
              break;
            case 'remember': {
              kept += 1;
              const said = await say(`remember that I keep thing ${kept}`);
              if (readOnly.on) {
                model.subject = { ids: [], at: clock };
                expect(statusOf(said?.cards ?? []).title, label).toBe('Read-only mode is on');
              } else {
                const item = store.items.at(-1);
                if (item === undefined) throw new Error(`${label}: nothing was kept`);
                expectedIds.add(item.id);
                model.subject = { ids: [item.id], at: clock };
              }
              break;
            }
            case 'show': {
              await say('what do you remember');
              const newest = [...store.items].reverse().slice(0, 10);
              if (newest.length === 0) {
                model.listed = null;
                model.subject = null;
              } else {
                model.listed = { ids: newest.map((item) => item.id), at: clock };
                model.subject = model.listed;
              }
              break;
            }
            case 'number': {
              const number = random.int(0, 12);
              await say(`forget number ${number}`);
              const chosen = readOnly.on ? undefined : fresh(model.listed)?.ids[number - 1];
              if (chosen !== undefined) {
                expectedIds.delete(chosen);
                model.listed = null;
                model.subject = null;
              } else {
                model.subject = { ids: [], at: clock };
              }
              break;
            }
            case 'that': {
              // What the answer that ended last named, if it is good still: and nothing older when it is not.
              const shown = fresh(model.subject);
              const answer = await say('forget that');
              if (shown === null || shown.ids.length === 0) {
                expect(answer, label).toBeNull();
              } else if (readOnly.on || shown.ids.length > 1) {
                expect(answer, label).not.toBeNull();
              } else {
                expect(statusOf(answer?.cards ?? []).title, label).toBe('Forgotten');
                expectedIds.delete(shown.ids[0] ?? '');
                model.listed = null;
                model.subject = null;
              }
              break;
            }
            case 'refused': {
              await say('remember that');
              model.subject = { ids: [], at: clock };
              break;
            }
            case 'all': {
              await say('forget everything');
              model.subject = { ids: [], at: clock };
              break;
            }
            case 'exact': {
              const id = random.chance(0.7)
                ? random.pick(['memory-0001', ...expectedIds])
                : 'memory-9999';
              const item = store.items.find((one) => one.id === id);
              await say(`forget memory ${id} version 1`);
              if (readOnly.on) {
                model.subject = { ids: [], at: clock };
              } else {
                if (item !== undefined) expectedIds.delete(id);
                model.listed = null;
                model.subject = null;
              }
              break;
            }
            case 'readOnly':
              readOnly.on = !readOnly.on;
              break;
            case 'stopped': {
              // Stopped while its card is made: what it changes is changed, and nothing of what it said is published. A forget makes what was shown before no good all the same.
              const stop = new AbortController();
              const stopWith = (words: string) => sayAt(words, new Date(clock), stop.signal);
              card.made = () => stop.abort();
              const what = random.pick(['remember', 'show', 'number', 'that'] as const);
              if (what === 'remember') {
                kept += 1;
                await stopWith(`remember that I keep thing ${kept}`);
                const item = store.items.at(-1);
                if (!readOnly.on && item !== undefined) expectedIds.add(item.id);
              } else if (what === 'show') {
                await stopWith('what do you remember');
              } else {
                const number = random.int(1, 3);
                const shown = fresh(what === 'that' ? model.subject : model.listed);
                const chosen =
                  what === 'that'
                    ? shown?.ids.length === 1
                      ? shown.ids[0]
                      : undefined
                    : shown?.ids[number - 1];
                await stopWith(what === 'that' ? 'forget that' : `forget number ${number}`);
                if (!readOnly.on && chosen !== undefined) {
                  expectedIds.delete(chosen);
                  model.listed = null;
                  model.subject = null;
                }
              }
              card.made = null;
              break;
            }
          }
          expect(store.items.map((item) => item.id).sort(), label).toEqual([...expectedIds].sort());
        }
        await endSlow('the end', random.chance(0.5));
        expect(store.items.map((item) => item.id).sort()).toEqual([...expectedIds].sort());
      };

    propertyAsync(
      'forgets with "that" or by a number exactly what the model says, and never anything else',
      followTheModel(anyOrder),
    );

    propertyAsync(
      'forgets exactly what the model says when a write waits, other answers end before it, and the clock moves across the five minutes of what was asked for',
      followTheModel(overlapping),
    );
  });
});

// c-adv 193510 F1 (P0), the fourth of one kind: the answers of the memory overlap (a list is shown while a memory waits to be written), and what an answer named was told by a count that all the answers
// made together, so a refusal that came after a list took the list for what it had named, and "forget that" deleted the memory that the list showed, though the last thing that the user was told was that
// nothing was saved. Each answer now says for itself, when it ends, whether it named anything.
describe('MemoryAssistant: "forget that" is about what the answer that ended last named, when the answers overlap (c-adv 193510 F1)', () => {
  const texts = (store: { items: MemoryItem[] }): string[] => store.items.map((item) => item.text);

  /** A request to keep `text` whose write waits: its answer comes when `release` is called. */
  function slowWrite(
    store: FakeStore,
    say: ReturnType<typeof setup>['say'],
    text: string,
    signal?: AbortSignal,
  ) {
    let release: () => void = () => undefined;
    store.slow = {
      text,
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    return { answer: say(`remember that ${text}`, AT, signal), release: () => release() };
  }

  it('does not forget the memory that a list showed while a write waited, when the write was refused: the refusal is the last thing that the user was told', async () => {
    const { store, say } = setup();
    store.add('my dog is Bo');
    const write = slowWrite(store, say, 'my cat is Mo');
    expect(textOf((await say('what do you remember'))?.cards ?? []).markdown).toContain(
      'my dog is Bo',
    );
    store.refuse = 'write-failed';
    write.release();
    expect(statusOf((await write.answer)?.cards ?? []).title).toBe('I could not save that');
    store.refuse = null;

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my dog is Bo']);
    expect(store.calls.filter((call) => call.startsWith('forget '))).toEqual([]);
  });

  it('does not forget the memory that a quick request kept while a write waited, when the write was refused', async () => {
    const { store, say } = setup();
    store.add('my dog is Bo');
    const write = slowWrite(store, say, 'my cat is Mo');
    expect(statusOf((await say('remember that my bird is Jo'))?.cards ?? []).title).toBe(
      'Remembered',
    );
    store.refuse = 'write-failed';
    write.release();
    await write.answer;
    store.refuse = null;

    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my dog is Bo', 'my bird is Jo']);
  });

  it('is the memory that the write kept when it ended after a list was shown: it is the last thing that the user was told of', async () => {
    const { store, say } = setup();
    store.add('my dog is Bo');
    const write = slowWrite(store, say, 'my cat is Mo');
    await say('what do you remember');
    write.release();
    expect(statusOf((await write.answer)?.cards ?? []).title).toBe('Remembered');

    expect(statusOf((await say('forget that'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual(['my dog is Bo']);
  });

  it('keeps the numbers of the list that was shown while the write waited: a refusal is not a list, and "forget number 1" is still about what the list showed', async () => {
    const { store, say } = setup();
    store.add('my dog is Bo');
    const write = slowWrite(store, say, 'my cat is Mo');
    await say('what do you remember');
    store.refuse = 'write-failed';
    write.release();
    await write.answer;
    store.refuse = null;

    expect(statusOf((await say('forget number 1'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual([]);
  });

  it('keeps what "that" meant when the request that waited was stopped: its answer was never shown, and the list is the last thing that the user saw', async () => {
    const { store, say } = setup();
    store.add('my dog is Bo');
    const stopped = new AbortController();
    const write = slowWrite(store, say, 'my cat is Mo', stopped.signal);
    await say('what do you remember');
    stopped.abort();
    write.release();
    expect(statusOf((await write.answer)?.cards ?? []).title).toBe('Stopped');

    expect(statusOf((await say('forget that'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(store)).toEqual([]);
  });

  // c-cor 201401 F1 (P0): the nothing that the refusal left "that" about was made at the time that its request began, which is before the list that was shown while the write waited, so it went stale first, and "that"
  // fell back to the list that had not: the memory that the list showed was deleted, though the last thing that the user was told was that nothing was saved.
  describe('when what the last answer named goes stale before what an older answer named', () => {
    const MINUTES_5 = 5 * 60_000;
    const after = (ms: number): Date => new Date(AT.getTime() + ms);

    /** A write that is asked for at AT and waits, a list that is shown 100 ms later, and the write ending as `ends` says: kept, or refused. */
    async function writeOverListed(ends: 'kept' | 'refused') {
      const w = setup();
      w.store.add('my dog is Bo');
      const write = slowWrite(w.store, w.say, 'my cat is Mo');
      await w.say('what do you remember', after(100));
      w.store.refuse = ends === 'refused' ? 'write-failed' : null;
      write.release();
      await write.answer;
      w.store.refuse = null;
      return w;
    }

    it('is about nothing, and not the list, when the refusal is stale and the list is not (the five minutes of the refusal are over, the list was shown 100 ms after the request of the refusal)', async () => {
      const { store, say } = await writeOverListed('refused');

      expect(await say('forget that', after(MINUTES_5 + 1))).toBeNull();

      expect(texts(store)).toEqual(['my dog is Bo']);
      expect(store.calls.filter((call) => call.startsWith('forget '))).toEqual([]);
    });

    it('is about nothing, and not the list, the second time that it is said as well: what went stale is let go, and nothing older takes its place', async () => {
      const { store, say } = await writeOverListed('refused');

      expect(await say('forget that', after(MINUTES_5 + 1))).toBeNull();
      expect(await say('forget that', after(MINUTES_5 + 2))).toBeNull();

      expect(texts(store)).toEqual(['my dog is Bo']);
    });

    it('is about nothing, and not the list, when the memory that the write kept is stale and the list is not', async () => {
      const { store, say } = await writeOverListed('kept');

      expect(await say('forget that', after(MINUTES_5 + 1))).toBeNull();

      expect(texts(store)).toEqual(['my dog is Bo', 'my cat is Mo']);
    });

    it('is still the memory that the write kept, in the five minutes of it, to the millisecond', async () => {
      const { store, say } = await writeOverListed('kept');

      expect(statusOf((await say('forget that', after(MINUTES_5)))?.cards ?? []).title).toBe(
        'Forgotten',
      );

      expect(texts(store)).toEqual(['my dog is Bo']);
    });

    it('keeps the numbers of the list until the list itself is stale: the refusal that went stale first takes nothing from them', async () => {
      const { store, say } = await writeOverListed('refused');

      expect(await say('forget that', after(MINUTES_5 + 1))).toBeNull();

      const answer = await say('forget number 1', after(MINUTES_5 + 50));
      expect(statusOf(answer?.cards ?? []).title).toBe('Forgotten');
      expect(texts(store)).toEqual([]);
    });

    it('is not what a list that went stale is about, after a "forget that" that found it stale: "forget number 1" asks for the list again', async () => {
      const { store, say } = await writeOverListed('refused');

      expect(await say('forget that', after(MINUTES_5 + 101))).toBeNull();

      const answer = await say('forget number 1', after(MINUTES_5 + 102));
      expect(statusOf(answer?.cards ?? []).title).toBe('Which one?');
      expect(texts(store)).toEqual(['my dog is Bo']);
    });
  });

  // The same fall back to an older answer, without an overlap: "forget that" said when a list that was changed under it asked to be asked for again was about the memory that was kept before the list.
  it('is about nothing after "That has changed", and not about the memory that was kept before the list', async () => {
    const { store, say } = setup();
    await say('remember that my dog is Bo');
    store.add('my cat is Mo');
    await say('what do you remember');
    expect(textOf((await say('forget that'))?.cards ?? []).title).toBe('Which one?');
    // One of the two goes without the assistant, while the user is asked which: asking again for the list is what the user is told.
    store.items = store.items.filter((one) => one.text !== 'my cat is Mo');

    expect(statusOf((await say('forget that'))?.cards ?? []).title).toBe('That has changed');
    expect(await say('forget that')).toBeNull();
    expect(texts(store)).toEqual(['my dog is Bo']);
  });
});

// c-adv 044752 F1 (P0): what an answer said of "that" was published the moment that it was decided, and the look at whether the answer was stopped came after, only for an answer that named nothing:
// a stopped answer that was never shown, or one that had ended after another, was what "forget that" deleted.
describe('MemoryAssistant: what "that" is is said at the end of an answer, and only of one that is shown (c-adv 044752 F1)', () => {
  const texts = (store: { items: MemoryItem[] }): string[] => store.items.map((item) => item.text);

  /** Says `words` and stops the request while its card is made: after everything that the answer decided, and before it ends. */
  async function sayStopped(world: ReturnType<typeof setup>, words: string) {
    const stop = new AbortController();
    world.card.made = () => stop.abort();
    await world.say(words, AT, stop.signal);
    expect(stop.signal.aborted).toBe(true);
  }

  it('does not make a memory that a stopped request kept what "that" is: it stays what the last answer that was shown said', async () => {
    const world = setup();
    await world.say('remember that my fish is Di');
    await sayStopped(world, 'remember that my dog is Bo');
    // The change is made whole, though its answer was not shown.
    expect(texts(world.store)).toEqual(['my fish is Di', 'my dog is Bo']);

    expect(statusOf((await world.say('forget that'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(world.store)).toEqual(['my dog is Bo']);
  });

  it('does not make a list that was stopped what "that" is', async () => {
    const world = setup();
    world.store.add('my cat is Mo');
    await world.say('remember that my fish is Di');
    await sayStopped(world, 'what do you remember');

    expect(statusOf((await world.say('forget that'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(world.store)).toEqual(['my cat is Mo']);
  });

  it('keeps the numbers of the list that was shown when a list that was asked for after it was stopped', async () => {
    const world = setup();
    world.store.add('my cat is Mo');
    await world.say('what do you remember');
    world.store.add('my dog is Bo');
    await sayStopped(world, 'what do you remember');

    expect(statusOf((await world.say('forget number 1'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(world.store)).toEqual(['my dog is Bo']);
  });

  it('is what the answer that ended last said, though another answer decided in between: the memory that was kept, and not the list that ended before it', async () => {
    const world = setup();
    world.store.add('my cat is Mo');
    const completed: string[] = [];
    let listing: Promise<unknown> = Promise.resolve();
    // The list is asked for while the answer of the remember is made, after it has decided what "that" is, and it ends before that answer does.
    world.card.made = () => {
      listing = world.say('what do you remember').then(() => completed.push('listed'));
    };
    await world.say('remember that my dog is Bo').then(() => completed.push('remembered'));
    await listing;
    expect(completed).toEqual(['listed', 'remembered']);

    expect(statusOf((await world.say('forget that'))?.cards ?? []).title).toBe('Forgotten');
    expect(texts(world.store)).toEqual(['my cat is Mo']);
  });
});
