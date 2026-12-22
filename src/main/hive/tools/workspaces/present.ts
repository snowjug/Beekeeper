/**
 * What the user is shown of workspaces (TO-11), in the bar. A workspace holds what the user typed or what was read off the screen (the name of a program, of a file, the site of a page), so each name is
 * shown as text and never as markup (in a code span, on one line and cut) and the words around it are ours. No title of a window is ever read, kept or shown.
 */
import type { Card, CardAction, TextCard } from '@shared/cards';
import { normalizeInput } from '@shared/assistant/normalize';
import { parseWorkspace } from '@shared/hive/tools/workspaces/grammar';
import { WINDOWS_SWITCH_LABEL } from '@shared/hive/tools/windows/words';
import {
  describeItem,
  MAX_ITEMS,
  MAX_NAME,
  MAX_WORKSPACES,
  placeWords,
  shownApp,
  workspaceKey,
  WORKSPACES_SWITCH_LABEL,
  type Workspace,
  type WorkspaceItem,
} from '@shared/hive/tools/workspaces/model';
import { parseSafeExternalUrl } from '@shared/url';
import { statusCard } from '../../../commands/lib/status';
import type { RunContext } from '../../../commands/types';
import { codeSpan, shownText } from '../files/present';
import type {
  CaptureOutcome,
  ItemResult,
  SlotResult,
  StartOutcome,
  WorkspaceRefusal,
} from './service';

type Ctx = Pick<RunContext, 'newId' | 'now'>;

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** The name of a workspace as it is said in a sentence of ours. */
const nameOf = (workspace: Pick<Workspace, 'name'>): string => shownText(workspace.name, MAX_NAME);

/** The longest that a path or an address is shown in a line. */
const MAX_SHOWN = 120;

/** What is said of a workspace that was kept and that the file does not have yet. */
const NOT_ON_DISK =
  'The file that holds your workspaces could not be written yet, so it will be gone if Beekeeper closes before it can. Beekeeper tries again until it can.';

const clip = (text: string): string =>
  text.length <= MAX_SHOWN ? text : `${text.slice(0, MAX_SHOWN - 1)}\u2026`;

/** The address of a page as it is shown to be asked about: the site and the path, and a mark where a query or a fragment follows, never what they say (it may hold a code or a name). */
function addressOf(url: string): string {
  const parsed = parseSafeExternalUrl(url);
  if (parsed === null) return 'a web address';
  return `${parsed.origin}${parsed.pathname}${parsed.search === '' ? '' : '?\u2026'}${parsed.hash === '' ? '' : '#\u2026'}`;
}

/**
 * What each item of a workspace is, as a line of the list that a person is asked about or told what a workspace holds: a program by its name and the place of its window, a file by its full path, a page by
 * its address. Each name is in a code span, and the words around it are ours.
 */
function itemLine(item: WorkspaceItem): string {
  switch (item.kind) {
    case 'app':
      return describeItem(item, (name) => codeSpan(name));
    case 'file':
      return `the file ${codeSpan(clip(item.path))}`;
    case 'url':
      return `the page ${codeSpan(clip(addressOf(item.url)))}`;
  }
}

/** What each item is, as plain words in a sentence: the program, the name of the file, the site of the page. */
const itemWords = (item: WorkspaceItem): string => describeItem(item);

/** Whether the words "start my <name> workspace" are read back as the start of this workspace: only then is a button or a hint offered that says them. */
function sayable(name: string): boolean {
  const parsed = parseWorkspace(normalizeInput(`start my ${name} workspace`).text);
  return parsed?.action === 'start' && workspaceKey(parsed.name) === workspaceKey(name);
}

function startAction(workspace: Workspace): CardAction[] {
  return sayable(workspace.name)
    ? [{ type: 'command', label: 'Start it', text: `start my ${workspace.name} workspace` }]
    : [];
}

function listOf(items: readonly WorkspaceItem[]): TextCard['markdown'] {
  return items.map((item, index) => `${String(index + 1)}. ${itemLine(item)}`).join('\n');
}

export function refusalCard(ctx: Ctx, reason: WorkspaceRefusal): Card {
  if (reason === 'read-only') {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'lock',
      title: 'Read-only mode is on',
      detail:
        'No workspace is started and none is made while it is on. You can turn it off in Settings > Guardian.',
    });
  }
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'settings',
    title: 'Workspaces are off',
    detail: `Turn on "${WORKSPACES_SWITCH_LABEL}" in Settings > Tools. A workspace opens a few apps, files and web pages together when you ask, and nothing is ever closed.`,
  });
}

export function lockedCard(ctx: Ctx): Card {
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'warning',
    title: 'I cannot use your workspaces right now',
    detail: 'The file that holds them is in use by another program. Try again in a moment.',
  });
}

export function listCards(ctx: Ctx, workspaces: readonly Workspace[]): Card[] {
  if (workspaces.length === 0) {
    return [
      statusCard(ctx, {
        tone: 'neutral',
        icon: 'app',
        title: 'You have no workspaces yet',
        detail:
          'Arrange your windows as you like, then say "save my windows as writing" to keep them as a workspace called writing.',
      }),
    ];
  }
  const example = workspaces.find((workspace) => sayable(workspace.name));
  const rows = workspaces
    .map(
      (workspace, index) =>
        `${String(index + 1)}. ${codeSpan(nameOf(workspace))} \u00b7 ${plural(workspace.items.length, 'thing')}`,
    )
    .join('\n');
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    markdown: rows,
    announce: `Your workspaces, ${String(workspaces.length)}.`,
  };
  return [
    statusCard(ctx, {
      tone: 'success',
      icon: 'app',
      title: 'Your workspaces',
      detail:
        `${plural(workspaces.length, 'workspace')}.` +
        (example === undefined ? '' : ` Say "start my ${nameOf(example)} workspace" to open one.`),
    }),
    list,
  ];
}

export function showCards(ctx: Ctx, workspace: Workspace): Card[] {
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    markdown: listOf(workspace.items),
    announce: `The ${nameOf(workspace)} workspace, ${plural(workspace.items.length, 'thing')}.`,
    actions: startAction(workspace),
  };
  return [
    statusCard(ctx, {
      tone: 'neutral',
      icon: 'app',
      title: `The ${nameOf(workspace)} workspace`,
      detail: `${plural(workspace.items.length, 'thing')}, opened in this order. Nothing is closed.`,
    }),
    list,
  ];
}

/** There is no workspace of that name: the ones that there are are named, so that the user can see which was meant. */
export function unknownCard(ctx: Ctx, name: string, workspaces: readonly Workspace[]): Card {
  const names = workspaces.slice(0, 5).map((workspace) => nameOf(workspace));
  const more = workspaces.length - names.length;
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'search',
    title: `I do not have a workspace called ${shownText(name, MAX_NAME)}`,
    detail:
      workspaces.length === 0
        ? 'You have none yet. Say "list my workspaces" to see them, or "save my windows as" and a name to keep the windows that are open.'
        : `Your workspaces: ${names.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}.`,
  });
}

/** What will open, before it is asked whether to open it: the program, the file or the page, in order, and never a title of a window. */
export function previewCards(ctx: Ctx, workspace: Workspace): Card[] {
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    markdown: listOf(workspace.items),
    announce: `The ${nameOf(workspace)} workspace opens ${plural(workspace.items.length, 'thing')}.`,
  };
  return [
    statusCard(ctx, {
      tone: 'neutral',
      icon: 'app',
      title: `The ${nameOf(workspace)} workspace opens ${plural(workspace.items.length, 'thing')}`,
      detail: 'One after the other, in this order. Nothing is closed.',
    }),
    list,
  ];
}

/** The title and the words of the question that asks whether to start it. */
export function startWords(workspace: Workspace): { title: string; detail: string } {
  return {
    title: `Start the ${nameOf(workspace)} workspace?`,
    detail: `It opens ${plural(workspace.items.length, 'thing')}, one after the other. Nothing is closed.`,
  };
}

const HALTED: Readonly<Record<WorkspaceRefusal, string>> = {
  off: 'Workspaces were turned off while this was done, so what was not reached was left alone',
  'read-only':
    'Read-only mode was turned on while this was done, so what was not reached was left alone',
};

/** What a file that was not opened was told, in the words of a person: the files tools are off, or Guardian does not let files be read. */
function whyNotOpened(why: string | undefined): string {
  switch (why) {
    case 'off':
      return 'looking for files is off (Settings > Tools)';
    case 'denied':
      return 'reading files is off (Settings > Guardian)';
    case 'address':
      return 'it is not a web address that can be opened';
    default:
      return 'it may not be opened';
  }
}

function itemProblem(result: ItemResult): string | null {
  const who = result.item.kind === 'app' ? shownApp(result.item.app) : itemWords(result.item);
  switch (result.result) {
    case 'opened':
    case 'stopped':
      return null;
    case 'not-found':
      return `${who}: no installed app comes to that name`;
    case 'unclear':
      return `${who}: more than one app comes to that name, so I opened none of them`;
    case 'refused':
      return `${who}: ${whyNotOpened(result.why)}`;
    case 'failed':
      return `${who}: it could not be opened`;
  }
}

function slotProblem(slot: SlotResult): string | null {
  switch (slot.result) {
    case 'no-window':
      return `${slot.app}: I did not see its window, so it is not ${placeWords(slot.slot)}`;
    case 'not-arranged':
      return `${slot.app}: its window could not be put ${placeWords(slot.slot)}`;
    case 'windows-off':
      return `${slot.app}: arranging windows is off, so its window was left where it is`;
    case 'placed':
    case 'stopped':
      return null;
  }
}

/** What came of starting a workspace: what was opened, what was not and why, and where the windows went. Titles of windows are not in it, and a name is told only as the workspace had it. */
export function startedCard(ctx: Ctx, outcome: Extract<StartOutcome, { ok: true }>): Card {
  const name = nameOf(outcome.workspace);
  const total = outcome.items.length;
  const opened = outcome.items.filter(({ result }) => result === 'opened').length;
  const reached = outcome.items.filter(({ result }) => result !== 'stopped').length;
  const problems = [...outcome.items.map(itemProblem), ...outcome.slots.map(slotProblem)].filter(
    (problem): problem is string => problem !== null,
  );
  const cut =
    outcome.items.some(({ result }) => result === 'stopped') ||
    outcome.slots.some(({ result }) => result === 'stopped');
  if (outcome.halted !== undefined) problems.unshift(HALTED[outcome.halted]);
  else if (cut)
    problems.unshift('It was stopped before it was done, and what was not reached was left alone');
  const detail = problems.length === 0 ? undefined : `${problems.join('. ')}.`;

  if (opened === 0) {
    // The stop (or the switch) came before the first item: that is no failure of the workspace.
    const none = reached === 0;
    const calm = none && outcome.halted === undefined;
    return statusCard(ctx, {
      tone: calm ? 'neutral' : 'warning',
      icon: calm ? 'stop' : 'warning',
      title: none ? 'Nothing was opened' : `I could not open the ${name} workspace`,
      ...(detail === undefined ? {} : { detail }),
    });
  }
  if (opened === total && problems.length === 0) {
    return statusCard(ctx, {
      tone: 'success',
      icon: 'check',
      title: `Opened the ${name} workspace`,
      detail: `${plural(total, 'thing')} ${total === 1 ? 'is' : 'are'} open.`,
    });
  }
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'warning',
    title:
      opened === total
        ? `Opened the ${name} workspace`
        : `Opened ${String(opened)} of ${plural(total, 'thing')} in the ${name} workspace`,
    ...(detail === undefined ? {} : { detail }),
  });
}

export function startFailureCard(
  ctx: Ctx,
  reason: Extract<StartOutcome, { ok: false }>['reason'],
): Card {
  if (reason === 'off' || reason === 'read-only') return refusalCard(ctx, reason);
  if (reason === 'changed') {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'info',
      title: 'That changed after you were asked',
      detail: 'Ask again to start it as it is now.',
    });
  }
  if (reason === 'unknown') {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'info',
      title: 'That workspace is not there any more',
      detail: 'It was deleted. Say "list my workspaces" to see what you have.',
    });
  }
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'stop',
    title: 'Stopped',
    detail: 'Nothing was opened.',
  });
}

/** What a yes to the question about replacing a workspace says when the switch or the mode moved after it was asked: it is no start, and nothing was replaced. */
export function replaceChangedCard(ctx: Ctx): Card {
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'info',
    title: 'That changed after you were asked',
    detail: 'Nothing was replaced. Ask again to keep the windows that are open then.',
  });
}

/** The words of the question that asks whether a workspace that is kept is to be replaced by the windows on the screen. */
export function replaceWords(existing: Workspace): { title: string; detail: string } {
  return {
    title: `Replace the ${nameOf(existing)} workspace?`,
    detail: `It holds ${plural(existing.items.length, 'thing')} now. The programs that are open now, and where their windows are, take its place.`,
  };
}

/** The words of the question that asks whether a workspace is to be deleted: it is the person's own list, and cannot be brought back. */
export function deleteWords(workspace: Workspace): { title: string; detail: string } {
  return {
    title: `Delete the ${nameOf(workspace)} workspace?`,
    detail: `It holds ${plural(workspace.items.length, 'thing')}. The apps, files and pages that it opens are not touched, and a workspace that is deleted cannot be brought back.`,
  };
}

export function savedCard(
  ctx: Ctx,
  workspace: Workspace,
  replaced: boolean,
  left: number,
  onDisk = true,
): Card {
  const name = nameOf(workspace);
  const done = replaced ? 'Replaced' : 'Saved';
  const held =
    `${plural(workspace.items.length, 'thing')}: ${workspace.items.map(itemWords).join('; ')}.` +
    (left > 0
      ? ` ${plural(left, 'more program')} did not fit, as a workspace holds up to ${String(MAX_ITEMS)}.`
      : '') +
    ' Minimized windows, and windows on other desktops, are not kept.' +
    (sayable(workspace.name) ? ` Say "start my ${name} workspace" to open it.` : '');
  if (!onDisk) {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'warning',
      title: `${done} the ${name} workspace, but only in memory`,
      detail: `${NOT_ON_DISK} ${held}`,
    });
  }
  return statusCard(ctx, {
    tone: 'success',
    icon: 'check',
    title: `${done} the ${name} workspace`,
    detail: held,
  });
}

export function captureFailureCard(
  ctx: Ctx,
  reason: Extract<CaptureOutcome, { ok: false }>['reason'],
  name: string,
): Card {
  switch (reason) {
    case 'off':
    case 'read-only':
      return refusalCard(ctx, reason);
    case 'windows-off':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'settings',
        title: 'Arranging windows is off',
        detail: `Turn on "${WINDOWS_SWITCH_LABEL}" in Settings > Tools: it is how I look at which programs are open.`,
      });
    case 'private':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'lock',
        title: 'A private session is on',
        detail:
          'I do not keep a record of which programs are open while it is on. Ask again after it ends.',
      });
    case 'locked':
      return lockedCard(ctx);
    case 'invalid':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'info',
        title: 'I cannot keep it by that name',
        detail: `A name is one line of up to ${String(MAX_NAME)} characters.`,
      });
    case 'too-many':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'info',
        title: `You have ${String(MAX_WORKSPACES)} workspaces already`,
        detail:
          'Delete one, in Settings > Tools or by saying "delete the" and its name and "workspace", and ask again.',
      });
    case 'exists':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'info',
        title: `There is a workspace called ${shownText(name, MAX_NAME)} already`,
        detail: `Say "replace my ${shownText(name, MAX_NAME)} workspace with my windows" to replace it.`,
      });
    case 'unknown':
      return startFailureCard(ctx, 'unknown');
    case 'cannot-look':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'info',
        title: 'I could not look at your windows',
        detail: 'Windows did not answer. Try again in a moment.',
      });
    case 'no-windows':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'info',
        title: 'There is no window to keep',
        detail:
          'I did not find a window that I can arrange. Open the programs of the workspace, put them where you want them, and ask again.',
      });
    case 'stopped':
      return startFailureCard(ctx, 'stopped');
  }
}

/** What a deletion says: it is gone from the list, and `onDisk` says whether the file has it yet (it is written within a moment, and again later when it could not be). */
export function deletedCard(ctx: Ctx, workspace: Workspace, onDisk = true): Card {
  return statusCard(ctx, {
    tone: onDisk ? 'success' : 'warning',
    icon: onDisk ? 'trash' : 'warning',
    title: `Deleted the ${nameOf(workspace)} workspace`,
    detail: onDisk
      ? 'The apps, files and pages that it opened are not touched.'
      : 'It is gone from your list, but the file that holds the list could not be written yet. Beekeeper tries again until it can.',
  });
}
