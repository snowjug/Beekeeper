/**
 * What the user is shown of focus mode (TO-16), in the bar. The names of the programs that are kept minimized are the user's own words and are shown as text and never as markup (in a code span, on one line).
 * Nothing of a window or of a notice that was held is shown but how many were held.
 */
import type { Card, CardAction } from '@shared/cards';
import {
  clampFocusMs,
  DEFAULT_FOCUS_MS,
  FOCUS_GROUP_TITLE,
  FOCUS_SWITCH_LABEL,
  leftWords,
  MAX_FOCUS_APP_NAME,
  minutesLeft,
} from '@shared/hive/tools/focus/model';
import { WINDOWS_SWITCH_LABEL } from '@shared/hive/tools/windows/words';
import { formatClock } from '../../../commands/timeparse';
import { statusCard } from '../../../commands/lib/status';
import type { RunContext } from '../../../commands/types';
import { codeSpan, shownText } from '../files/present';
import type { ActiveFocus, Ended, FocusRefusal } from './service';

type Ctx = Pick<RunContext, 'newId' | 'now'>;

const END_ACTION: CardAction = { type: 'command', label: 'End focus', text: 'end focus' };

const heldWords = (count: number): string =>
  count === 1 ? '1 notice was held back.' : `${String(count)} notices were held back.`;

/** "`slack`", "`slack` and `Discord`", "`a`, `b` and `c`". */
function namesOf(apps: readonly string[]): string {
  const names = apps.map((app) => codeSpan(shownText(app, MAX_FOCUS_APP_NAME)));
  const last = names.at(-1);
  if (last === undefined || names.length === 1) return last ?? '';
  return `${names.slice(0, -1).join(', ')} and ${last}`;
}

const WINDOWS_NOT_SWITCHED =
  "Windows' Do Not Disturb is not switched on: it is in Settings > System > Notifications.";

function keepingWords(focus: ActiveFocus): string {
  switch (focus.keeping) {
    case 'keeping':
      return `${namesOf(focus.apps)} ${focus.apps.length === 1 ? 'is' : 'are'} kept minimized: bring a window back yourself and it is left alone.`;
    case 'windows-off':
      return `Arranging windows is off, so no program is kept minimized (turn on "${WINDOWS_SWITCH_LABEL}" in Settings > Tools).`;
    case 'unavailable':
      return 'No program is kept minimized: arranging windows is not there.';
    case 'cannot-look':
      return 'The windows cannot be looked at now, so no program is kept minimized for the moment.';
    case 'stopped':
      return 'Keeping windows out of the way was stopped. Say "focus for 25 minutes" to begin again.';
    case 'none':
      return `Name the programs to keep minimized in Settings > Tools > ${FOCUS_GROUP_TITLE}.`;
  }
}

/** What the answer to "focus for 25 minutes" says: how long, what is held and what is not switched, what is kept out of the way, and the way out. */
export function startedCard(ctx: Ctx, focus: ActiveFocus, options: { restarted: boolean }): Card {
  const length = leftWords(focus.endsAt - focus.startedAt);
  const title = options.restarted
    ? `Focus started again for ${length}`
    : `Focus is on for ${length}`;
  return {
    ...statusCard(ctx, {
      tone: 'success',
      icon: 'moon',
      title,
      detail: `Beekeeper's own notices that arrive by themselves are held back. ${WINDOWS_NOT_SWITCHED} ${keepingWords(focus)} Say "end focus" to stop.`,
      actions: [END_ACTION],
    }),
    // The history of the bar keeps the first words of an answer: the programs that were named are not among them.
    summary: title,
  };
}

const DND_TITLE = 'I cannot switch on Do Not Disturb in Windows';

/**
 * What the answer to "do not disturb" is: no program can switch the Do Not Disturb of Windows on, and what focus mode does is not that (it holds Beekeeper's own notices and keeps the windows of the programs that
 * were named out of the way, and does not stop what other programs say), so focus mode is not begun by those words: the person is told, and may begin it with a button, for the time that they said.
 */
export function doNotDisturbCard(
  ctx: Ctx,
  options: { durationMs?: number; unavailable: FocusRefusal | null },
): Card {
  const said = options.durationMs === undefined ? null : clampFocusMs(options.durationMs);
  const ms = said?.ok === true ? said.ms : DEFAULT_FOCUS_MS;
  const length = leftWords(ms);
  // The label and the words that the button sends are one time: counted up to whole minutes, as what is left of a focus is.
  const minutes = minutesLeft(ms);
  const why =
    options.unavailable === 'off'
      ? ` Turn on "${FOCUS_SWITCH_LABEL}" in Settings > Tools > ${FOCUS_GROUP_TITLE} to use it.`
      : options.unavailable === 'read-only'
        ? ' Read-only mode is on, so it cannot begin now.'
        : '';
  return {
    ...statusCard(ctx, {
      tone: 'neutral',
      icon: 'moon',
      title: DND_TITLE,
      detail: `Windows keeps it in Settings > System > Notifications, and no program can switch it on for you. Focus mode holds Beekeeper's own notices and keeps the programs that you named minimized, for a time that you say. It does not stop the notices of other programs.${why}`,
      ...(options.unavailable === null
        ? {
            actions: [
              {
                type: 'command',
                label: `Start focus for ${length}`,
                text: `focus for ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}`,
              },
            ],
          }
        : {}),
    }),
    summary: DND_TITLE,
  };
}

/** What is said to "how long is left in focus mode". */
export function statusOfCard(ctx: Ctx, focus: ActiveFocus, now: number): Card {
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'moon',
    title: `${leftWords(focus.endsAt - now)} of focus left`,
    detail: `It ends at ${formatClock(new Date(focus.endsAt), ctx.now)}.${focus.keeping === 'stopped' ? ` ${keepingWords(focus)}` : ''}`,
    actions: [END_ACTION],
  });
}

export function extendedCard(ctx: Ctx, focus: ActiveFocus, now: number): Card {
  return statusCard(ctx, {
    tone: 'success',
    icon: 'moon',
    title: `Focus has ${leftWords(focus.endsAt - now)} left`,
    detail: `It ends at ${formatClock(new Date(focus.endsAt), ctx.now)}.`,
    actions: [END_ACTION],
  });
}

/** What is said when focus ends by the words of the person: how long it ran and how many notices it held back, and none of their words. */
export function endedCard(ctx: Ctx, ended: Ended): Card {
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'check',
    title: ended.ranMs < 30_000 ? 'Focus ended' : `Focus ended after ${leftWords(ended.ranMs)}`,
    ...(ended.held.count === 0 ? {} : { detail: heldWords(ended.held.count) }),
  });
}

export function notOnCard(ctx: Ctx, options: { doNotDisturb: boolean }): Card {
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'moon',
    title: 'Focus is not on',
    detail: options.doNotDisturb
      ? `Beekeeper does not change the Do Not Disturb of Windows: it is in Settings > System > Notifications. Say "focus for 25 minutes" to begin focus mode, which holds Beekeeper's own notices.`
      : 'Say "focus for 25 minutes" to begin one.',
  });
}

export function refusalCard(ctx: Ctx, reason: FocusRefusal): Card {
  if (reason === 'read-only') {
    return statusCard(ctx, {
      tone: 'neutral',
      icon: 'lock',
      title: 'Read-only mode is on',
      detail:
        'Focus does not begin while it is on: it keeps windows out of the way. You can turn it off in Settings > Guardian.',
    });
  }
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'settings',
    title: 'Focus mode is off',
    detail: `Turn on "${FOCUS_SWITCH_LABEL}" in Settings > Tools > ${FOCUS_GROUP_TITLE}. It holds Beekeeper's own notices that arrive by themselves, and keeps the windows of programs that you name minimized, for a time that you say.`,
  });
}

export function startFailureCard(ctx: Ctx, reason: FocusRefusal | 'short' | 'long'): Card {
  if (reason === 'off' || reason === 'read-only') return refusalCard(ctx, reason);
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'warning',
    title:
      reason === 'short'
        ? 'Focus lasts a minute at the least'
        : 'Focus lasts eight hours at the most',
    detail: 'Say how long, for example "focus for 25 minutes" or "focus for an hour".',
  });
}

export function extendFailureCard(
  ctx: Ctx,
  reason: FocusRefusal | 'short' | 'long' | 'not-on',
): Card {
  if (reason === 'off' || reason === 'read-only') return refusalCard(ctx, reason);
  if (reason === 'not-on') {
    return statusCard(ctx, {
      tone: 'neutral',
      icon: 'moon',
      title: 'Focus is not on',
      detail: 'There is nothing to extend. Say "focus for 25 minutes" to begin one.',
    });
  }
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'warning',
    title: reason === 'short' ? 'Focus is extended by a minute at the least' : 'That is too long',
    ...(reason === 'long'
      ? { detail: 'A focus is eight hours at the most, all of it together.' }
      : { detail: 'Say how long, for example "extend focus by 10 minutes".' }),
  });
}

/** What ending says when focus was not on: nothing was ended, and nothing was wrong. */
export function endFailureCard(ctx: Ctx): Card {
  return notOnCard(ctx, { doNotDisturb: false });
}
