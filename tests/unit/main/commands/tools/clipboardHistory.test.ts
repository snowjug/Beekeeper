import { describe, expect, it } from 'vitest';
import type { Card, ConversationTurn, StatusCard, TextCard } from '@shared/cards';
import { allCommands, createCommandEngine } from '@main/commands';
import { clipboardHistoryCommand } from '@main/commands/tools/clipboardHistory';
import type { ConfirmRequest } from '@main/commands/types';
import {
  chrome,
  historyWorld,
  notepad,
  type HistoryWorld,
} from '../../hive/tools/clipboard/support';
import { createFakeServices, matchOf, NOW, parseContext, runContext, turn } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string, turns: readonly ConversationTurn[] = []): string | null =>
  engine.parse(text, parseContext(turns))?.command.id ?? null;

const SHOWN = [turn('clipboard-history', 'show my clipboard history')];

/** A history with three copies (the newest, "gamma", first), inside the services that a command is given. */
async function world(options: Parameters<typeof historyWorld>[0] = {}) {
  const held: HistoryWorld = historyWorld(options);
  held.clock.now = NOW.getTime();
  await held.baseline();
  for (const [text, from] of [
    ['alpha', notepad],
    ['beta', chrome],
    ['gamma', notepad],
  ] as const) {
    held.clock.now += 1_000;
    await held.copyAndPoll(text, from);
  }
  const services = createFakeServices(allCommands, {
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
      },
      clipboard: held.history,
    },
  });
  return { ...held, services, ctx: runContext({ services, now: NOW, signal: held.signal }) };
}

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};
const text = (card: Card | undefined): TextCard => {
  if (card?.kind !== 'text') throw new Error('not a text card');
  return card;
};

function asked(services: Awaited<ReturnType<typeof world>>['services']): ConfirmRequest {
  const calls = (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } })
    .mock.calls;
  const [request] = calls.at(-1) ?? [];
  if (request === undefined) throw new Error('nothing was asked');
  return request;
}

describe('the words that ask for the history', () => {
  it.each([
    'show my clipboard history',
    'clipboard history',
    'show clipboard history',
    'show me my clipboard',
    'list my clipboard history',
    'see my clipboard history',
    'show my recent copies',
    'what did I copy',
    'what did i copy earlier',
    'what have I copied',
    'what was on my clipboard before',
    'show what I copied',
    'please show my clipboard history',
  ])('"%s"', (words) => {
    const found = matchOf(clipboardHistoryCommand, words);
    expect(found?.slots).toEqual({ action: 'list', query: '' });
    expect(idFor(words)).toBe('clipboard-history');
  });

  it.each([
    ['find invoice in my clipboard history', 'invoice'],
    ['search my clipboard for the tracking number', 'the tracking number'],
    ['search clipboard history for iban', 'iban'],
    ['look for priya in my clipboard', 'priya'],
    // The phrases of the docs and the checklist of Windows: the request begins with the name of the history.
    ['clipboard history search for http', 'http'],
    ['clipboard history search for invoice', 'invoice'],
    ['clipboard history find the tracking number', 'the tracking number'],
    ['my clipboard search for iban', 'iban'],
  ])('"%s" is a search for "%s"', (words, query) => {
    expect(matchOf(clipboardHistoryCommand, words)?.slots).toEqual({ action: 'list', query });
    expect(idFor(words)).toBe('clipboard-history');
  });

  it('does not take "clipboard history search for" with nothing after it for a search', () => {
    expect(matchOf(clipboardHistoryCommand, 'clipboard history search for')).toBeNull();
    expect(matchOf(clipboardHistoryCommand, 'clipboard history search')).toBeNull();
  });

  it.each([
    ['copy clipboard item 2', { action: 'recopy', number: 2 }],
    ['copy item 3 from my clipboard history', { action: 'recopy', number: 3 }],
    ['copy number 1 again from my clipboard', { action: 'recopy', number: 1 }],
    ['put clipboard item 2 back on my clipboard', { action: 'recopy', number: 2 }],
    ['pin clipboard item 4', { action: 'pin', number: 4 }],
    ['unpin clipboard item 4', { action: 'unpin', number: 4 }],
    ['pin item 2 in my clipboard history', { action: 'pin', number: 2 }],
    ['delete clipboard item 2', { action: 'delete', number: 2 }],
    ['remove item 5 from my clipboard history', { action: 'delete', number: 5 }],
  ])('"%s"', (words, slots) => {
    expect(matchOf(clipboardHistoryCommand, words)?.slots).toEqual(slots);
    expect(idFor(words)).toBe('clipboard-history');
  });

  it.each([
    'clear my clipboard history',
    'clear clipboard history',
    'delete my clipboard history',
    'wipe my clipboard',
    'erase all of my clipboard history',
    'clear my copy history',
  ])('"%s" clears it', (words) => {
    expect(matchOf(clipboardHistoryCommand, words)?.slots).toEqual({ action: 'clear' });
    expect(idFor(words)).toBe('clipboard-history');
  });

  it('takes a bare number as an item only right after the list: "delete item 2" could be about anything else', () => {
    for (const words of [
      'copy number 2',
      'copy item 2 again',
      'copy 2 again',
      'pin number 3',
      'delete item 2',
    ]) {
      expect(matchOf(clipboardHistoryCommand, words), words).toBeNull();
      expect(idFor(words), words).not.toBe('clipboard-history');
      const after = matchOf(clipboardHistoryCommand, words, parseContext(SHOWN));
      expect(after?.score, words).toBe(0.93);
      expect(idFor(words, SHOWN), words).toBe('clipboard-history');
    }
  });

  it('does not take a bare number after a list that is old, or after an answer that was not the list', () => {
    const old = [{ ...SHOWN[0], at: NOW.getTime() - 10 * 60_000 - 1 } as ConversationTurn];
    expect(matchOf(clipboardHistoryCommand, 'copy number 2', parseContext(old))).toBeNull();
    const other = [turn('weather', 'weather in paris')];
    expect(matchOf(clipboardHistoryCommand, 'copy number 2', parseContext(other))).toBeNull();
  });

  it.each([
    'copy that',
    'copy the answer',
    'copy my clipboard',
    'clipboard',
    'open notepad',
    'show my history',
    'what did i say',
    'what time is it',
    'delete my notes',
    'clear my notes',
    'pin it',
    'copy number',
    'copy item x',
    'search for clipboard managers',
    'find the clipboard icon',
  ])('"%s" is not for the history', (words) => {
    expect(idFor(words)).not.toBe('clipboard-history');
  });

  it('keeps "copy that" and "copy the clipboard" for the command that copies the last answer', () => {
    expect(idFor('copy that')).toBe('copy-that');
    expect(idFor('copy the clipboard')).toBe('copy-that');
  });
});

describe('the history in the bar', () => {
  it('is off until the user turns it on: the card says so and where, and nothing is read', async () => {
    const { ctx } = await world({ policy: { enabled: false } });
    const result = await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    expect(status(result.cards[0]).title).toBe('The clipboard history is off');
    expect(status(result.cards[0]).detail).toContain('Settings > Tools');
  });

  it('says that it is off where there is no history at all (no way to look at the clipboard)', async () => {
    const services = createFakeServices(allCommands);
    const result = await clipboardHistoryCommand.run(
      { action: 'list', query: '' },
      runContext({ services }),
    );
    expect(status(result.cards[0]).title).toBe('The clipboard history is off');
  });

  it('is paused in a private session', async () => {
    const { ctx, flags } = await world();
    flags.private = true;
    const result = await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    expect(status(result.cards[0]).title).toBe('The clipboard history is paused');
  });

  it('lists what was copied, the newest first, and says how many in a card that has none of it', async () => {
    const { ctx } = await world();
    const result = await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    const first = status(result.cards[0]);
    expect(first.title).toBe('Your clipboard history');
    expect(first.detail).toBe('3 items, newest first.');
    const list = text(result.cards[1]);
    expect(list.markdown).toContain('1. `gamma`');
    expect(list.markdown).toContain('2. `beta`');
    expect(list.markdown).toContain('3. `alpha`');
    expect(list.markdown).toContain('chrome');
    expect(list.markdown).toContain('just now');
    expect(result.speech).toBe(
      'There are 3 items in your clipboard history. They are on the screen.',
    );
  });

  it('says that the pinned items come first when one is pinned, as the list shows them, and not "newest first": an older pinned item is above a newer one', async () => {
    const { ctx, history } = await world();
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    // "alpha" is the oldest, and number 3 of the list: pinned, it goes above the newer ones.
    expect(history.pin({ number: 3 }, true).ok).toBe(true);
    const result = await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    const first = status(result.cards[0]);
    expect(first.detail).toBe('3 items, pinned first, then the newest.');
    expect(text(result.cards[1]).markdown.split('\n')[0]).toContain('1. `alpha`');
    // When none is pinned the card says what it always said.
    expect(history.pin({ number: 1 }, false).ok).toBe(true);
    const plain = await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    expect(status(plain.cards[0]).detail).toBe('3 items, newest first.');
  });

  it('says that the first ones of the list are shown, and not the newest, when there are more items than a list holds', async () => {
    const w = await world();
    for (let index = 0; index < 11; index += 1) {
      w.clock.now += 1_000;
      await w.copyAndPoll(`filler copy ${String(index)}`);
    }
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, w.ctx);
    expect(w.history.pin({ number: 10 }, true).ok).toBe(true);
    const result = await clipboardHistoryCommand.run({ action: 'list', query: '' }, w.ctx);
    expect(status(result.cards[0]).detail).toBe(
      '14 items, pinned first, then the newest. Showing the first 10.',
    );
  });

  it('keeps every word that was copied out of what is remembered of the answer, said aloud, announced and copied', async () => {
    const { ctx, clipboard, history } = await world();
    clipboard.copy('the secret plan of the quarter');
    await history.poll();
    const result = await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    const list = text(result.cards[1]);
    expect(list.markdown).toContain('the secret plan of the quarter');
    // What the history of the bar keeps is the first card; the turn keeps the context; the voice says the speech.
    const first = status(result.cards[0]);
    expect(`${first.title} ${first.detail ?? ''}`).not.toContain('secret');
    expect(result.context).toBeUndefined();
    expect(result.speech).not.toContain('secret');
    expect(list.announce).toBe('Clipboard history, 4 items.');
    expect(list.announce).not.toContain('secret');
    expect(list.copyText).toBeUndefined();
    expect(JSON.stringify(result.cards.slice(0, 1))).not.toContain('secret');
  });

  it('shows a text as text: in a code span, with nothing that a reader could turn into a link or a picture', async () => {
    const { ctx, history, clipboard } = await world();
    clipboard.copy('[click here](https://evil.example) ![x](https://evil.example/p.png) `tick`');
    await history.poll();
    const result = await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    const list = text(result.cards[1]);
    // A fence of two backticks, with a space inside it, since the text has one and ends with one.
    expect(list.markdown.startsWith('1. `` [click here](https://evil.example) ')).toBe(true);
    expect(list.markdown.split('\n')[0]?.trimEnd().endsWith('`tick` ``')).toBe(true);
  });

  it('finds the items that hold the words, and says when none does without repeating them', async () => {
    const { ctx } = await world();
    const found = await clipboardHistoryCommand.run({ action: 'list', query: 'bet' }, ctx);
    expect(status(found.cards[0]).title).toBe('1 copy holds those words');
    expect(text(found.cards[1]).markdown).toContain('`beta`');
    const none = await clipboardHistoryCommand.run({ action: 'list', query: 'zzzz' }, ctx);
    const card = status(none.cards[0]);
    expect(card.title).toBe('Nothing in the history holds those words');
    expect(card.detail).toBe('I looked through 3 items.');
    expect(`${card.title}${card.detail ?? ''}`).not.toContain('zzzz');
  });

  it('says so when nothing was copied yet', async () => {
    const { ctx } = await world({ start: true });
    await ctx.services.tools?.clipboard?.clear();
    const result = await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    expect(status(result.cards[0]).title).toBe('Nothing has been copied yet');
  });

  it('puts an item back on the clipboard by its number in the list that was shown, and says nothing of its words', async () => {
    const { ctx, clipboard } = await world();
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    const result = await clipboardHistoryCommand.run({ action: 'recopy', number: 3 }, ctx);
    expect(clipboard.writes).toEqual(['alpha']);
    const card = status(result.cards[0]);
    expect(card.title).toBe('Copied to the clipboard');
    expect(card.detail).toBe('Item 3: text, 5 characters, from notepad.');
    expect(result.speech).toBe('Copied.');
  });

  it('pins, unpins and deletes an item by its number', async () => {
    const { ctx, history } = await world();
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    const pinned = await clipboardHistoryCommand.run({ action: 'pin', number: 2 }, ctx);
    expect(status(pinned.cards[0]).title).toBe('Pinned');
    // The retention is said where the person pins: a pinned item is kept for a week, the others for a day.
    expect(status(pinned.cards[0]).detail).toContain('Pinned items are kept for a week');
    const unpinned = await clipboardHistoryCommand.run({ action: 'unpin', number: 2 }, ctx);
    expect(status(unpinned.cards[0]).title).toBe('Unpinned');
    expect(status(unpinned.cards[0]).detail).not.toContain('week');
    const deleted = await clipboardHistoryCommand.run({ action: 'delete', number: 2 }, ctx);
    expect(status(deleted.cards[0]).title).toBe('Deleted from the history');
    expect(history.status().count).toBe(2);
  });

  it('says that a file that is no longer to be kept is still there when it cannot be removed, and not that the item may come back', async () => {
    const { ctx, storage } = await world({ storage: true });
    if (storage === undefined) throw new Error('A storage was asked for.');
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    storage.eraseResult = false;
    const deleted = await clipboardHistoryCommand.run({ action: 'delete', number: 2 }, ctx);
    const card = status(deleted.cards[0]);
    expect(card.title).toBe('Deleted from the list, but not from the disk');
    expect(card.detail).toContain('could not be removed');
    expect(card.detail).not.toContain('may be there again');
    expect(deleted.autoCloseMs).toBeUndefined();
  });

  it('says that a deleted item may come back when the file on the disk could not be written, and does not close by itself', async () => {
    const { ctx, storage } = await world({ storage: true, policy: { keepOnDisk: true } });
    if (storage === undefined) throw new Error('A storage was asked for.');
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    storage.writeFailed = true;
    const deleted = await clipboardHistoryCommand.run({ action: 'delete', number: 2 }, ctx);
    const card = status(deleted.cards[0]);
    expect(card.tone).toBe('warning');
    expect(card.title).toBe('Deleted from the list, but not from the disk');
    expect(card.detail).toContain('may be there again');
    expect(deleted.speech).toBe('Deleted, but the file on the disk could not be updated.');
    expect(deleted.autoCloseMs).toBeUndefined();
    // When the file could be written, it is the plain answer as before.
    storage.writeFailed = false;
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    const again = await clipboardHistoryCommand.run({ action: 'delete', number: 1 }, ctx);
    expect(status(again.cards[0]).title).toBe('Deleted from the history');
    expect(again.autoCloseMs).toBe(2500);
  });

  it.each([
    ['stale', 'I have no list to take that number from'],
    ['not-found', 'That item is not there'],
  ] as const)(
    'says what is wrong when the number is %s, and that it failed',
    async (reason, title) => {
      const { ctx } = await world();
      if (reason === 'not-found')
        await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
      const result = await clipboardHistoryCommand.run(
        { action: 'pin', number: reason === 'stale' ? 1 : 9 },
        ctx,
      );
      expect(status(result.cards[0]).title).toBe(title);
      expect(result.failed).toBe(true);
    },
  );

  it('says that read-only mode is on when it refuses to pin or to copy', async () => {
    const { ctx, policy } = await world();
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    policy.readOnly = true;
    const refused = await clipboardHistoryCommand.run({ action: 'pin', number: 1 }, ctx);
    expect(status(refused.cards[0]).title).toBe('Read-only mode is on');
  });

  it('says that five items are pinned already when a sixth is asked for', async () => {
    const { ctx, history, clipboard } = await world();
    for (const word of ['delta', 'epsilon', 'zeta']) {
      clipboard.copy(word);
      await history.poll();
    }
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    for (let number = 1; number <= 5; number += 1) {
      await clipboardHistoryCommand.run({ action: 'pin', number }, ctx);
    }
    const sixth = await clipboardHistoryCommand.run({ action: 'pin', number: 6 }, ctx);
    expect(status(sixth.cards[0]).title).toBe('Five items are pinned already');
    expect(sixth.failed).toBe(true);
  });

  it('does not put anything on the clipboard when it is stopped', async () => {
    const { ctx, clipboard, services } = await world();
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    const stopped = new AbortController();
    stopped.abort();
    const result = await clipboardHistoryCommand.run(
      { action: 'recopy', number: 1 },
      runContext({ services, signal: stopped.signal }),
    );
    expect(status(result.cards[0]).title).toBe('Stopped');
    expect(clipboard.writes).toEqual([]);
  });

  it('says that the clipboard could not be written', async () => {
    const { ctx, clipboard } = await world();
    await clipboardHistoryCommand.run({ action: 'list', query: '' }, ctx);
    clipboard.write = () => Promise.reject(new Error('The clipboard is open in another program.'));
    const result = await clipboardHistoryCommand.run({ action: 'recopy', number: 1 }, ctx);
    expect(status(result.cards[0]).title).toBe('I could not put it on the clipboard');
  });
});

describe('clearing the history', () => {
  it('asks first, and forgets nothing before the click', async () => {
    const { ctx, services, history } = await world();
    const result = await clipboardHistoryCommand.run({ action: 'clear' }, ctx);
    const question = asked(services);
    expect(question.action).toBe('clipboard-history');
    expect(question.title).toBe('Clear 3 copied items?');
    expect(question.detail).toBe('They are forgotten. This cannot be undone.');
    expect(question.danger).toBe(false);
    expect(history.status().count).toBe(3);
    expect(result.pin).toBe(true);
    expect(result.speech).toContain('Please confirm');
  });

  it('names the files only when the history keeps some', async () => {
    const { ctx, services } = await world({ storage: true, policy: { keepOnDisk: true } });
    await clipboardHistoryCommand.run({ action: 'clear' }, ctx);
    expect(asked(services).detail).toBe(
      'They are forgotten, and what is kept of them on the disk is removed. This cannot be undone.',
    );
  });

  it('names the files when one could not be removed, though the history no longer keeps any', async () => {
    const { ctx, services, history, policy, storage } = await world({
      storage: true,
      policy: { keepOnDisk: true },
    });
    if (storage === undefined) throw new Error('A storage was asked for.');
    storage.eraseResult = false;
    policy.keepOnDisk = false;
    history.refresh();
    await new Promise((resolve) => setImmediate(resolve));
    expect(history.status()).toMatchObject({ keepOnDisk: false, diskProblem: true });
    await clipboardHistoryCommand.run({ action: 'clear' }, ctx);
    expect(asked(services).detail).toBe(
      'They are forgotten, and what is kept of them on the disk is removed. This cannot be undone.',
    );
  });

  it('forgets everything once it is confirmed, and says how many', async () => {
    const { ctx, services, history } = await world();
    await clipboardHistoryCommand.run({ action: 'clear' }, ctx);
    const question = asked(services);
    await question.run(new AbortController().signal);
    expect(history.status().count).toBe(0);
    const card = status(question.outcome?.());
    expect(card.title).toBe('The clipboard history is cleared');
    expect(card.detail).toBe('3 items forgotten.');
  });

  it('says so when a file could not be removed', async () => {
    const { ctx, services, storage } = await world({ storage: true, policy: { keepOnDisk: true } });
    if (storage === undefined) throw new Error('A storage was asked for.');
    await clipboardHistoryCommand.run({ action: 'clear' }, ctx);
    storage.eraseResult = false;
    const question = asked(services);
    await question.run(new AbortController().signal);
    expect(status(question.outcome?.()).title).toBe('Cleared, but a file is still there');
  });

  it('does not ask when there is nothing to forget', async () => {
    const { ctx, services, history } = await world();
    await history.clear();
    const result = await clipboardHistoryCommand.run({ action: 'clear' }, ctx);
    expect(status(result.cards[0]).title).toBe('The history is empty already');
    expect(
      (services.confirm.request as unknown as { mock: { calls: unknown[] } }).mock.calls,
    ).toHaveLength(0);
  });

  it('asks to remove what is on the disk though the list is empty, when the list could not be kept there as it is', async () => {
    const { ctx, services, history, storage } = await world({
      storage: true,
      policy: { keepOnDisk: true },
    });
    if (storage === undefined) throw new Error('A storage was asked for.');
    await history.clear();
    // As when the file could not be read or written: it may hold what the empty list does not.
    storage.writeFailed = true;
    await clipboardHistoryCommand.run({ action: 'clear' }, ctx);
    const question = asked(services);
    expect(question.title).toBe('Clear what is kept on the disk?');
    expect(question.detail).toBe(
      'What Beekeeper keeps of your clipboard on the disk is removed. This cannot be undone.',
    );
    await question.run(new AbortController().signal);
    expect(storage.erased).toBe(2);
  });

  it('says that the history is off when it is off, and has nothing to clear', async () => {
    const { ctx } = await world({ policy: { enabled: false } });
    const result = await clipboardHistoryCommand.run({ action: 'clear' }, ctx);
    expect(status(result.cards[0]).title).toBe('The clipboard history is off');
  });
});
