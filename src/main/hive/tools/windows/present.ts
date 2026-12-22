/**
 * What the user is shown when windows are arranged, in the bar. Only the names of programs are said, never the title of a window (it may hold the name of a document), and every word that
 * says what was done or why not is ours.
 */
import type { Card, CardAction } from '@shared/cards';
import type { MonitorTarget, Operation } from '@shared/hive/tools/windows/types';
import { PLACE_WORDS, TILE_WORDS } from '@shared/hive/tools/windows/words';
import { statusCard } from '../../../commands/lib/status';
import type { RunContext } from '../../../commands/types';
import type {
  ArrangeFailure,
  ArrangeOutcome,
  ArrangeRefusal,
  UndoOutcome,
  UndoResult,
  WindowResult,
} from './service';

/** "notepad", "chrome and notepad", "chrome, code and notepad", and "5 windows" when there are many. */
export function namesOf(apps: readonly string[]): string {
  const unique = [...new Set(apps)];
  if (apps.length > 3) return `${String(apps.length)} windows`;
  if (unique.length === 1) {
    return apps.length === 1
      ? (unique[0] ?? 'a window')
      : `${String(apps.length)} ${unique[0] ?? ''} windows`;
  }
  const last = unique.at(-1) ?? '';
  return `${unique.slice(0, -1).join(', ')} and ${last}`;
}

export function refusalCard(ctx: RunContext, reason: ArrangeRefusal): Card {
  if (reason === 'read-only') {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'lock',
      title: 'Read-only mode is on',
      detail: 'No window is moved while it is on. You can turn it off in Settings > Guardian.',
    });
  }
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'settings',
    title: 'Arranging windows is off',
    detail:
      'Turn it on in Settings > Tools. It moves, sizes and minimizes windows when you ask, and puts them back when you say so.',
  });
}

/** The monitors that a window is asked to go to, in the words of a title. */
const MONITOR_PLACES: Readonly<Record<MonitorTarget, string>> = {
  next: 'another monitor',
  previous: 'another monitor',
  left: 'the monitor on the left',
  right: 'the monitor on the right',
  second: 'the second monitor',
  last: 'the last monitor',
};

/** What was asked, in the words of a title: "Snap to the left half" and the like, for a request that could not be done. */
function asked(operation: Operation): string {
  switch (operation.kind) {
    case 'snap':
      return `Snap to ${PLACE_WORDS[operation.where]}`;
    case 'state':
      return operation.state === 'maximize'
        ? 'Maximize'
        : operation.state === 'minimize'
          ? 'Minimize'
          : 'Restore';
    case 'monitor':
      return `Move to ${MONITOR_PLACES[operation.to]}`;
    case 'tile':
      return 'Tile the windows';
  }
}

const FAILURES: Readonly<
  Record<Exclude<ArrangeFailure, ArrangeRefusal>, { title: string; detail: string }>
> = {
  'unknown-window': {
    title: 'I do not know which window you mean',
    detail:
      '"This window" is the one that was in front when you opened the bar. Click the window, open the bar again and say it, or say the name of the program.',
  },
  'own-window': {
    title: 'That is one of my own windows',
    detail: 'Click the window you want to arrange, open the bar again and say it.',
  },
  'not-arrangeable': {
    title: 'I cannot arrange that window',
    detail:
      'It is the desktop, the taskbar, a window that is too small, or one of a program that I cannot tell.',
  },
  'gone-window': {
    title: 'That window is not on the screen any more',
    detail: 'It was closed or minimized. Click the window, open the bar again and say it.',
  },
  'cannot-look': {
    title: 'I could not look at your windows',
    detail: 'Windows did not answer. Try again in a moment.',
  },
  'no-windows': {
    title: 'There is no window to arrange',
    detail: 'I did not find a window of the programs that you named, or none that I can arrange.',
  },
  'no-monitor': {
    title: 'I could not tell where your monitors are',
    detail: 'Try again in a moment.',
  },
  'too-many': {
    title: 'That is more windows than fit one layout',
    detail: 'Name the programs that you want arranged, or close some windows.',
  },
  'one-monitor': {
    title: 'You have only one monitor',
    detail: 'There is no other monitor to move the window to.',
  },
  'no-monitor-that-way': {
    title: 'There is no monitor that way',
    detail:
      'The window is already on the monitor that is furthest that way. "Move this window to my next monitor" goes round all of them.',
  },
  stopped: { title: 'Stopped', detail: 'What was done before the stop is left as it is.' },
};

export function failureCard(ctx: RunContext, reason: ArrangeFailure, operation?: Operation): Card {
  if (reason === 'off' || reason === 'read-only') return refusalCard(ctx, reason);
  const words = FAILURES[reason];
  return statusCard(ctx, {
    tone: reason === 'stopped' ? 'neutral' : 'warning',
    icon: reason === 'stopped' ? 'stop' : 'info',
    title: words.title,
    detail: operation === undefined ? words.detail : `${asked(operation)}. ${words.detail}`,
  });
}

const PROBLEMS: Readonly<Record<Exclude<WindowResult, 'moved' | 'unchanged'>, string>> = {
  refused: 'Windows refused (a program that runs as administrator cannot be moved)',
  'not-where-put': 'it did not stay where it was put (it has a size of its own)',
  gone: 'it was closed',
  failed: 'it could not be moved',
  stopped: 'it was not reached before the stop',
  blocked: 'your rules for apps keep a task from touching it',
};

const UNDO_ACTION: CardAction = {
  type: 'command',
  label: 'Put them back',
  text: 'put my windows back',
};

/** The words of what was done: "Snapped notepad to the left half". */
function doneWords(outcome: Extract<ArrangeOutcome, { ok: true }>): string {
  const apps = outcome.windows
    .filter(
      (window) =>
        window.result === 'moved' ||
        window.result === 'not-where-put' ||
        window.result === 'unchanged',
    )
    .map((window) => window.app);
  const who = namesOf(apps);
  const { operation } = outcome;
  switch (operation.kind) {
    case 'snap':
      return `Snapped ${who} to ${PLACE_WORDS[operation.where]}`;
    case 'state':
      return `${operation.state === 'maximize' ? 'Maximized' : operation.state === 'minimize' ? 'Minimized' : 'Restored'} ${who}`;
    case 'monitor':
      return `Moved ${who} to your ${operation.to} monitor`;
    case 'tile':
      return apps.length < 2 ? `Arranged ${who}` : `Put ${who} ${TILE_WORDS[operation.how]}`;
  }
}

/** What is said when the switch or read-only mode ended a request that was under way: the windows that it did not reach are not named one by one. */
const HALTED: Readonly<Record<ArrangeRefusal, string>> = {
  'read-only':
    'Read-only mode was turned on while this was done, so the windows that were not reached were left as they are',
  off: 'Arranging windows was turned off while this was done, so the windows that were not reached were left as they are',
};

/** What came of an arrangement, counted as the card counts it: the windows that moved, those that were where they were asked to be already, and what could not be done. */
function accountOf(outcome: Extract<ArrangeOutcome, { ok: true }>): {
  moved: number;
  there: number;
  problems: string[];
} {
  const problems = outcome.windows
    .filter(
      (window) =>
        window.result !== 'moved' &&
        window.result !== 'unchanged' &&
        !(window.result === 'stopped' && outcome.halted !== undefined),
    )
    .map((window) => `${window.app}: ${PROBLEMS[window.result as keyof typeof PROBLEMS]}`);
  if (outcome.halted !== undefined) problems.unshift(HALTED[outcome.halted]);
  if (outcome.missing.length > 0) {
    problems.push(`no window of ${namesOf(outcome.missing)} to arrange`);
  }
  return {
    moved: outcome.windows.filter((window) => window.result === 'moved').length,
    there: outcome.windows.filter((window) => window.result === 'unchanged').length,
    problems,
  };
}

const ARRANGE_FAILED = 'I could not arrange the windows';
const ALREADY_THERE = 'Already there';

export function arrangedCard(
  ctx: RunContext,
  outcome: Extract<ArrangeOutcome, { ok: true }>,
): Card {
  const { moved, there, problems } = accountOf(outcome);
  if (moved === 0 && there === 0) {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'warning',
      title: ARRANGE_FAILED,
      detail: problems.join('. ') + '.',
    });
  }
  return statusCard(ctx, {
    tone: problems.length === 0 ? 'success' : 'warning',
    icon: problems.length === 0 ? 'check' : 'warning',
    title: moved === 0 ? ALREADY_THERE : doneWords(outcome),
    ...(problems.length === 0 && moved > 0
      ? {}
      : {
          detail:
            moved === 0 && problems.length === 0
              ? 'The windows are where you asked.'
              : problems.join('. ') + '.',
        }),
    ...(outcome.undoable ? { actions: [UNDO_ACTION] } : {}),
  });
}

/** What is read aloud when a request ended, and what that means for the bar. */
export interface Told {
  speech: string;
  /** The bar may go away by itself: a window was moved (or put back), or the windows were where they were asked to be and there is nothing else to read. */
  closes: boolean;
  /** None of what was asked was done. */
  failed: boolean;
}

/**
 * What is read aloud when windows were arranged. "Done." only when a window moved: when every window was refused, could not be moved or was gone, the words are those of the card (that it could not arrange the
 * windows, and why), and the bar stays up for them to be read. Windows that were where they were asked to be already are told so.
 */
export function arrangedTold(outcome: Extract<ArrangeOutcome, { ok: true }>): Told {
  const { moved, there, problems } = accountOf(outcome);
  if (moved > 0) return { speech: 'Done.', closes: true, failed: false };
  if (there > 0 && problems.length === 0) {
    return { speech: `${ALREADY_THERE}.`, closes: true, failed: false };
  }
  const title = there > 0 ? ALREADY_THERE : ARRANGE_FAILED;
  return { speech: `${title}. ${problems.join('. ')}.`, closes: false, failed: there === 0 };
}

const UNDO_PROBLEMS: Readonly<Record<Exclude<UndoResult, 'restored'>, string>> = {
  'moved-since': 'moved since, so I left it where it is',
  gone: 'was closed',
  failed: 'could not be put back',
  stopped: 'was not reached before the stop',
};

/** What came of putting windows back, counted as the card counts it: the windows that were put back, and what could not be done. */
function undoAccountOf(outcome: Extract<UndoOutcome, { ok: true }>): {
  restored: { app: string; result: UndoResult }[];
  problems: string[];
} {
  const restored = outcome.windows.filter((window) => window.result === 'restored');
  const problems = outcome.windows
    .filter(
      (window) =>
        window.result !== 'restored' &&
        !(window.result === 'stopped' && outcome.halted !== undefined),
    )
    .map((window) => `${window.app} ${UNDO_PROBLEMS[window.result as keyof typeof UNDO_PROBLEMS]}`);
  if (outcome.halted !== undefined) problems.unshift(HALTED[outcome.halted]);
  return { restored, problems };
}

const UNDO_FAILED = 'I could not put the windows back';

export function undoneCard(ctx: RunContext, outcome: Extract<UndoOutcome, { ok: true }>): Card {
  const { restored, problems } = undoAccountOf(outcome);
  if (restored.length === 0) {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'warning',
      title: UNDO_FAILED,
      detail: problems.join('. ') + '.',
    });
  }
  return statusCard(ctx, {
    tone: problems.length === 0 ? 'success' : 'warning',
    icon: problems.length === 0 ? 'check' : 'warning',
    title: `Put ${namesOf(restored.map((window) => window.app))} back`,
    ...(problems.length === 0 ? {} : { detail: problems.join('. ') + '.' }),
  });
}

/** What is read aloud when windows were put back: "Done." only when a window was, and otherwise the words of the card (that it could not, and why) with the bar left up. */
export function undoneTold(outcome: Extract<UndoOutcome, { ok: true }>): Told {
  const { restored, problems } = undoAccountOf(outcome);
  if (restored.length > 0) return { speech: 'Done.', closes: true, failed: false };
  return { speech: `${UNDO_FAILED}. ${problems.join('. ')}.`, closes: false, failed: true };
}

export function nothingToUndoCard(ctx: RunContext): Card {
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'info',
    title: 'There is no arrangement to put back',
    detail: 'I keep the last 10 for half an hour, and none after Beekeeper closes.',
  });
}
