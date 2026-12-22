import { describe, expect, it } from 'vitest';
import type { Card, StatusCard, TextCard } from '@shared/cards';
import type { Snap } from '@shared/hive/tools/windows/types';
import type { Workspace, WorkspaceItem } from '@shared/hive/tools/workspaces/model';
import { SAYABLE_NAME_RULE } from '@shared/hive/tools/workspaces/sayable';
import {
  captureFailureCard,
  deletedCard,
  deleteWords,
  listCards,
  previewCards,
  refusalCard,
  replaceChangedCard,
  replaceWords,
  savedCard,
  showCards,
  startedCard,
  startFailureCard,
  startWords,
  unknownCard,
} from '@main/hive/tools/workspaces/present';
import type { ItemResult, SlotResult, StartOutcome } from '@main/hive/tools/workspaces/service';
import { workspace } from './support';

const ctx = { newId: () => 'card', now: new Date(2026, 10, 10, 15, 42, 0) };

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};
const text = (card: Card | undefined): TextCard => {
  if (card?.kind !== 'text') throw new Error('not a text card');
  return card;
};

const app = (name: string, slot?: Snap): WorkspaceItem =>
  slot === undefined ? { kind: 'app', app: name } : { kind: 'app', app: name, slot };
const file = (path: string): WorkspaceItem => ({ kind: 'file', path });
const page = (url: string): WorkspaceItem => ({ kind: 'url', url });

const writing = workspace('writing', [
  app('Word', 'left'),
  file('C:\\Users\\me\\private folder\\plan.docx'),
  page('https://docs.example.com/draft?token=abc123#top'),
]);

function started(
  items: readonly ItemResult[],
  slots: readonly SlotResult[] = [],
  halted?: 'off' | 'read-only',
  one: Workspace = writing,
): Extract<StartOutcome, { ok: true }> {
  return { ok: true, workspace: one, items, slots, ...(halted === undefined ? {} : { halted }) };
}

const opened = (item: WorkspaceItem): ItemResult => ({ item, result: 'opened' });

describe('what is said of a workspace that was started', () => {
  it('says what is open when everything opened and every window is in its place', () => {
    const card = status(
      startedCard(
        ctx,
        started(writing.items.map(opened), [{ app: 'Word', slot: 'left', result: 'placed' }]),
      ),
    );
    expect(card.tone).toBe('success');
    expect(card.title).toBe('Opened the writing workspace');
    expect(card.detail).toBe('3 things are open.');
    expect(card.actions).toBeUndefined();
  });

  it('says "is" of one thing', () => {
    const one = workspace('solo', [app('notepad')]);
    expect(
      status(startedCard(ctx, started([opened(app('notepad'))], [], undefined, one))).detail,
    ).toBe('1 thing is open.');
  });

  it('says what was not opened and why, in the words of a person, by the name that the workspace has', () => {
    const all = workspace('mix', [
      app('Word'),
      app('Excel'),
      app('Slack'),
      file('C:\\Users\\me\\a.docx'),
      file('C:\\Users\\me\\b.docx'),
      page('https://example.com/x'),
      app('Code'),
    ]);
    const [word, excel, slack, a, b, url, code] = all.items as [
      WorkspaceItem,
      WorkspaceItem,
      WorkspaceItem,
      WorkspaceItem,
      WorkspaceItem,
      WorkspaceItem,
      WorkspaceItem,
    ];
    const card = status(
      startedCard(
        ctx,
        started(
          [
            opened(word),
            { item: excel, result: 'not-found' },
            { item: slack, result: 'unclear' },
            { item: a, result: 'refused', why: 'off' },
            { item: b, result: 'refused', why: 'denied' },
            { item: url, result: 'refused', why: 'address' },
            { item: code, result: 'failed' },
          ],
          [],
          undefined,
          all,
        ),
      ),
    );
    expect(card.tone).toBe('warning');
    expect(card.title).toBe('Opened 1 of 7 things in the mix workspace');
    expect(card.detail).toBe(
      [
        'Excel: no installed app comes to that name',
        'Slack: more than one app comes to that name, so I opened none of them',
        'the file a.docx: looking for files is off (Settings > Tools)',
        'the file b.docx: reading files is off (Settings > Guardian)',
        'the page example.com: it is not a web address that can be opened',
        'Code: it could not be opened.',
      ].join('. '),
    );
  });

  it('says when nothing could be opened', () => {
    const one = workspace('solo', [app('Excel')]);
    const card = status(
      startedCard(ctx, started([{ item: app('Excel'), result: 'not-found' }], [], undefined, one)),
    );
    expect(card.tone).toBe('warning');
    expect(card.title).toBe('I could not open the solo workspace');
  });

  it('says where a window did not go, and still says that the program is open', () => {
    const card = status(
      startedCard(
        ctx,
        started(
          [opened(app('Word', 'left')), opened(app('Code', 'right'))],
          [
            { app: 'Word', slot: 'left', result: 'no-window' },
            { app: 'Code', slot: 'right', result: 'not-arranged' },
          ],
          undefined,
          workspace('two', [app('Word', 'left'), app('Code', 'right')]),
        ),
      ),
    );
    expect(card.tone).toBe('warning');
    expect(card.title).toBe('Opened the two workspace');
    expect(card.detail).toBe(
      'Word: I did not see its window, so it is not on the left half. Code: its window could not be put on the right half.',
    );
  });

  it('says that a window was left where it is because the arranging of windows is off, and not as a failure of the workspace', () => {
    const card = status(
      startedCard(
        ctx,
        started(
          [opened(app('Word', 'left'))],
          [{ app: 'Word', slot: 'left', result: 'windows-off' }],
          undefined,
          workspace('one', [app('Word', 'left')]),
        ),
      ),
    );
    expect(card.tone).toBe('warning');
    expect(card.title).toBe('Opened the one workspace');
    expect(card.detail).toBe('Word: arranging windows is off, so its window was left where it is.');
  });

  it('says that the switch or read-only mode ended it, and does not list each item that was not reached', () => {
    const items: ItemResult[] = [
      opened(writing.items[0] as WorkspaceItem),
      { item: writing.items[1] as WorkspaceItem, result: 'stopped' },
      { item: writing.items[2] as WorkspaceItem, result: 'stopped' },
    ];
    const off = status(startedCard(ctx, started(items, [], 'off')));
    expect(off.tone).toBe('warning');
    expect(off.title).toBe('Opened 1 of 3 things in the writing workspace');
    expect(off.detail).toBe(
      'Workspaces were turned off while this was done, so what was not reached was left alone.',
    );
    const readOnly = status(startedCard(ctx, started(items, [], 'read-only')));
    expect(readOnly.detail).toBe(
      'Read-only mode was turned on while this was done, so what was not reached was left alone.',
    );
  });

  it('says that nothing was opened when the stop came first, and is calm about it', () => {
    const stopped = status(
      startedCard(
        ctx,
        started(writing.items.map((item): ItemResult => ({ item, result: 'stopped' }))),
      ),
    );
    expect(stopped.tone).toBe('neutral');
    expect(stopped.icon).toBe('stop');
    expect(stopped.title).toBe('Nothing was opened');
    expect(stopped.detail).toBe(
      'It was stopped before it was done, and what was not reached was left alone.',
    );
    const halted = status(
      startedCard(
        ctx,
        started(
          writing.items.map((item): ItemResult => ({ item, result: 'stopped' })),
          [],
          'off',
        ),
      ),
    );
    expect(halted.tone).toBe('warning');
    expect(halted.title).toBe('Nothing was opened');
  });

  it('says that what was opened before a stop stays, and that the rest was left alone', () => {
    const card = status(
      startedCard(
        ctx,
        started([
          opened(writing.items[0] as WorkspaceItem),
          { item: writing.items[1] as WorkspaceItem, result: 'stopped' },
          { item: writing.items[2] as WorkspaceItem, result: 'stopped' },
        ]),
      ),
    );
    expect(card.tone).toBe('warning');
    expect(card.title).toBe('Opened 1 of 3 things in the writing workspace');
    expect(card.detail).toBe(
      'It was stopped before it was done, and what was not reached was left alone.',
    );
  });

  it('never says a title of a window, a folder of a file or what follows the site of a page', () => {
    const card = startedCard(
      ctx,
      started(writing.items.map((item): ItemResult => ({ item, result: 'failed' }))),
    );
    const said = JSON.stringify(card);
    expect(said).toContain('plan.docx');
    expect(said).toContain('docs.example.com');
    expect(said).not.toContain('private folder');
    expect(said).not.toContain('token');
    expect(said).not.toContain('abc123');
  });
});

describe('what is said when a workspace is not started', () => {
  it.each([
    ['off', 'Workspaces are off'],
    ['read-only', 'Read-only mode is on'],
  ] as const)('%s', (reason, title) => {
    expect(status(refusalCard(ctx, reason)).title).toBe(title);
    expect(status(startFailureCard(ctx, reason)).title).toBe(title);
  });

  it('points to the switch by the name that Settings gives it', () => {
    const detail = status(refusalCard(ctx, 'off')).detail;
    expect(detail).toContain('Turn on "Start workspaces" in Settings > Tools.');
    // There is no switch of that name: the one of arranging windows is another row.
    expect(detail).not.toContain('Arrange my windows');
    expect(status(captureFailureCard(ctx, 'windows-off', 'Writing')).detail).toContain(
      'Turn on "Arrange my windows" in Settings > Tools',
    );
  });

  it('says of a replacing that was asked about before the switch or the mode moved that nothing was replaced, and not that nothing was started', () => {
    const card = status(replaceChangedCard(ctx));
    expect(card.title).toBe('That changed after you were asked');
    expect(card.detail).toBe(
      'Nothing was replaced. Ask again to keep the windows that are open then.',
    );
  });

  it('says which workspace was changed or deleted when a replacing is refused for that', () => {
    const card = status(captureFailureCard(ctx, 'changed', 'Writing'));
    expect(card.title).toBe('That changed after you were asked');
    expect(card.detail).toBe(
      'The Writing workspace was changed or deleted, so nothing was replaced. Ask again to keep the windows that are open then.',
    );
  });

  it('says that a workspace that was deleted meanwhile is gone, that a stop opened nothing, and that a question that is old is not answered', () => {
    expect(status(startFailureCard(ctx, 'unknown')).title).toBe(
      'That workspace is not there any more',
    );
    expect(status(startFailureCard(ctx, 'stopped')).title).toBe('Stopped');
    const changed = status(startFailureCard(ctx, 'changed'));
    expect(changed.title).toBe('That changed after you were asked');
    expect(changed.detail).toBe('Ask again to start it as it is now.');
  });
});

describe('the lists', () => {
  it('names the workspaces that there are, with what each holds, and the words that start one', () => {
    const cards = listCards(ctx, [writing, workspace('play', [app('Steam')], 2)]);
    expect(status(cards[0]).title).toBe('Your workspaces');
    expect(status(cards[0]).detail).toBe(
      '2 workspaces. Say "start my writing workspace" to open one.',
    );
    expect(text(cards[1]).markdown).toBe('1. `writing` \u00b7 3 things\n2. `play` \u00b7 1 thing');
    expect(text(cards[1]).announce).toBe('Your workspaces, 2.');
  });

  it('says how to make the first when there is none', () => {
    const cards = listCards(ctx, []);
    expect(cards).toHaveLength(1);
    expect(status(cards[0]).title).toBe('You have no workspaces yet');
    expect(status(cards[0]).detail).toContain('save my windows as writing');
  });

  it('shows a name as text and never as markup, whatever characters it has', () => {
    const odd = workspace('a `b` *c* [d](https://evil.example)', [app('x')]);
    const rows = text(listCards(ctx, [odd])[1]).markdown;
    expect(rows).toBe('1. ``a `b` *c* [d](https://evil.example)`` \u00b7 1 thing');
    const showed = text(
      showCards(ctx, workspace('w', [app('`*bold*`'), app('plain')]))[1],
    ).markdown;
    expect(showed).toBe('1. `` `*bold*` ``\n2. `plain`');
  });

  it('shows what each item is: the program and the place of its window, the file by its path, the page by its address, and never what is behind the question mark', () => {
    const cards = showCards(ctx, writing);
    expect(status(cards[0]).title).toBe('The writing workspace');
    expect(status(cards[0]).detail).toBe('3 things, opened in this order. Nothing is closed.');
    expect(text(cards[1]).markdown).toBe(
      [
        '1. `Word`, on the left half',
        '2. the file `C:\\Users\\me\\private folder\\plan.docx`',
        '3. the page `https://docs.example.com/draft?…#…`',
      ].join('\n'),
    );
    expect(JSON.stringify(cards)).not.toContain('token');
    expect(JSON.stringify(cards)).not.toContain('abc123');
  });

  it('says an address that cannot be read as "a web address", and never as it is', () => {
    const odd = workspace('odd', [page('not an address')]);
    expect(text(showCards(ctx, odd)[1]).markdown).toBe('1. the page `a web address`');
  });

  it('cuts a path that is longer than a line holds, and no sooner', () => {
    const exact = `C:\\${'a'.repeat(117)}`;
    const longer = `C:\\${'a'.repeat(118)}`;
    expect(exact).toHaveLength(120);
    const shown = (path: string): string =>
      text(showCards(ctx, workspace('w', [file(path)]))[1]).markdown;
    expect(shown(exact)).toBe(`1. the file \`${exact}\``);
    expect(shown(longer)).toBe(`1. the file \`${longer.slice(0, 119)}\u2026\``);
  });

  it('offers to start it by a button only when the words of the button are read back as that workspace', () => {
    expect(text(showCards(ctx, writing)[1]).actions).toEqual([
      { type: 'command', label: 'Start it', text: 'start my writing workspace' },
    ]);
    // A name with a mark that the words cannot say: no button, and no hint in the list.
    const odd = workspace('what (not)', [app('x')]);
    expect(text(showCards(ctx, odd)[1]).actions).toEqual([]);
    expect(status(listCards(ctx, [odd])[0]).detail).toBe('1 workspace.');
  });

  it('names the workspaces that there are when the one that was asked for is not there', () => {
    const card = status(unknownCard(ctx, 'wrting', [writing, workspace('play', [app('x')], 2)]));
    expect(card.title).toBe('I do not have a workspace called wrting');
    expect(card.detail).toBe('Your workspaces: writing, play.');
    const many = Array.from({ length: 8 }, (_, index) =>
      workspace(`w${String(index)}`, [app('x')], index + 1),
    );
    expect(status(unknownCard(ctx, 'nope', many)).detail).toBe(
      'Your workspaces: w0, w1, w2, w3, w4 and 3 more.',
    );
    expect(status(unknownCard(ctx, 'nope', [])).detail).toContain('You have none yet');
  });
});

describe('the words that ask before a workspace is started or replaced', () => {
  it('says what a start does, and that nothing is closed', () => {
    expect(startWords(writing)).toEqual({
      title: 'Start the writing workspace?',
      detail: 'It opens 3 things, one after the other. Nothing is closed.',
    });
    const cards = previewCards(ctx, writing);
    expect(status(cards[0]).title).toBe('The writing workspace opens 3 things');
    expect(text(cards[1]).markdown.split('\n')).toHaveLength(3);
  });

  it('says what a replacement takes away and what takes its place', () => {
    expect(replaceWords(writing)).toEqual({
      title: 'Replace the writing workspace?',
      detail:
        'It holds 3 things now. The programs that are open now, and where their windows are, take its place.',
    });
  });

  it('says what a deletion takes away, and that what the workspace opened is not touched', () => {
    expect(deleteWords(writing)).toEqual({
      title: 'Delete the writing workspace?',
      detail:
        'It holds 3 things. The apps, files and pages that it opens are not touched, and a workspace that is deleted cannot be brought back.',
    });
  });
});

describe('what is said of a workspace that was kept, replaced or deleted', () => {
  it('says what it holds, what was left out of it and how to start it', () => {
    const card = status(savedCard(ctx, writing, false, 0));
    expect(card.title).toBe('Saved the writing workspace');
    expect(card.detail).toBe(
      '3 things: Word, on the left half; the file plan.docx; the page docs.example.com. Minimized windows, and windows on other desktops, are not kept. Say "start my writing workspace" to open it.',
    );
    expect(status(savedCard(ctx, writing, true, 0)).title).toBe('Replaced the writing workspace');
    expect(status(savedCard(ctx, writing, false, 3)).detail).toContain(
      '3 more programs did not fit, as a workspace holds up to 8.',
    );
    expect(status(savedCard(ctx, writing, false, 1)).detail).toContain(
      '1 more program did not fit, as a workspace holds up to 8.',
    );
    expect(status(savedCard(ctx, writing, false, 0)).detail).not.toContain('did not fit');
  });

  it('says that a workspace is kept in memory only when the file does not have it yet, in a warning, and what is kept is still told', () => {
    const card = status(savedCard(ctx, writing, false, 0, false));
    expect(card.tone).toBe('warning');
    expect(card.icon).toBe('warning');
    expect(card.title).toBe('Saved the writing workspace, but only in memory');
    expect(card.detail).toBe(
      'The file that holds your workspaces could not be written yet, so it will be gone if Beekeeper closes before it can. Beekeeper tries again until it can. 3 things: Word, on the left half; the file plan.docx; the page docs.example.com. Minimized windows, and windows on other desktops, are not kept. Say "start my writing workspace" to open it.',
    );
    expect(status(savedCard(ctx, writing, true, 0, false)).title).toBe(
      'Replaced the writing workspace, but only in memory',
    );
    const written = status(savedCard(ctx, writing, false, 0));
    expect(written.tone).toBe('success');
    expect(written.detail).not.toContain('only in memory');
  });

  it('says that a deletion leaves what the workspace opened alone, and tells the truth when the file does not have it yet', () => {
    const card = status(deletedCard(ctx, writing));
    expect(card.title).toBe('Deleted the writing workspace');
    expect(card.tone).toBe('success');
    expect(card.detail).toBe('The apps, files and pages that it opened are not touched.');
    const unwritten = status(deletedCard(ctx, writing, false));
    expect(unwritten.title).toBe('Deleted the writing workspace');
    expect(unwritten.tone).toBe('warning');
    expect(unwritten.detail).toContain('could not be written yet');
  });

  it('says which names are allowed when a workspace cannot be kept by the name that was given', () => {
    const card = status(captureFailureCard(ctx, 'invalid', 'Work (client A)'));
    expect(card.title).toBe('I cannot keep it by that name');
    expect(card.detail).toBe(SAYABLE_NAME_RULE);
  });

  it.each([
    ['invalid', 'I cannot keep it by that name'],
    ['too-many', 'You have 20 workspaces already'],
    ['exists', 'There is a workspace called writing already'],
    ['unknown', 'That workspace is not there any more'],
    ['locked', 'I cannot use your workspaces right now'],
    ['cannot-look', 'I could not look at your windows'],
    ['no-windows', 'There is no window to keep'],
    ['windows-off', 'Arranging windows is off'],
    ['private', 'A private session is on'],
    ['stopped', 'Stopped'],
    ['off', 'Workspaces are off'],
    ['read-only', 'Read-only mode is on'],
  ] as const)('a capture that ends as %s', (reason, title) => {
    expect(status(captureFailureCard(ctx, reason, 'writing')).title).toBe(title);
  });

  it.each([
    ['off', 'neutral'],
    ['windows-off', 'neutral'],
    ['private', 'neutral'],
    ['read-only', 'warning'],
    ['cannot-look', 'warning'],
  ] as const)('tells %s as a %s card: what to switch on, and not a failure', (reason, tone) => {
    expect(status(captureFailureCard(ctx, reason, 'writing')).tone).toBe(tone);
  });
});
