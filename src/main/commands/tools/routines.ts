/**
 * Meetings and the routine of a day (TO-17) by the words of the user. A meeting is a stretch in which what is said is noted: each note and action item is saved at once as an ordinary note (so nothing is
 * lost if Beekeeper is closed), and "end the meeting" gives the summary, with a button that sets a reminder for tomorrow for each of its first action items. "Wrap up my day" says what waits tomorrow and
 * what was noted today. No model is used and nothing is sent; nothing is scheduled or started that the user did not say. Off until Settings > Tools > "Meetings and daily routines" is on.
 */
import type { CardAction, CommandResult, NoteItem, TextCard } from '@shared/cards';
import { StoreLockedError } from '@shared/storeLocked';
import { ReadOnlyError } from '../../assistant/readOnlyServices';
import type { Meeting, Routines } from '../../hive/tools/routines/service';
import {
  MEETING_MAX_MS,
  MAX_MEETING_LINES,
  meetingLabel,
  meetingRef,
} from '../../hive/tools/routines/service';
import { MAX_NOTE_LENGTH } from '../../services/notes';
import { count, restoreCase, snippet, statusCard } from '../productivity/shared';
import { formatDuration } from '../timeparse';
import { defineCommand, type RunContext, type TimerRecord } from '../types';
import { handOn } from './handOn';
import { parseRoutine, type ParsedRoutine } from './routinesWords';

type Slots = ParsedRoutine & { said: string };

const SELF = 'routines';
const SWITCH_LABEL = 'Meetings and daily routines';
/** How many action items get a button of their own, and how long what it says may be (a reminder's words). */
const MAX_REMINDER_BUTTONS = 5;
const MAX_REMINDER_WORDS = 200;
const MAX_LISTED = 5;

const clock = meetingLabel;
const list = (lines: readonly string[]): string => lines.map((line) => `- ${line}`).join('\n');

function status(
  ctx: RunContext,
  title: string,
  detail: string,
  more: { speech?: string; actions?: CardAction[]; warning?: boolean; failed?: boolean } = {},
): CommandResult {
  return {
    cards: [
      statusCard(ctx, {
        tone: more.warning === true ? 'warning' : 'success',
        icon: 'note',
        title,
        detail,
        ...(more.actions === undefined ? {} : { actions: more.actions }),
      }),
    ],
    speech: more.speech ?? `${title}.`,
    ...(more.failed === true ? { failed: true } : {}),
    ...(more.actions === undefined ? { autoCloseMs: 4000 } : { pin: true }),
  };
}

function textCard(
  ctx: RunContext,
  title: string,
  markdown: string,
  speech: string,
  actions: CardAction[],
): CommandResult {
  const card: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    title,
    markdown,
    copyText: markdown.replace(/\*\*/g, ''),
    ...(actions.length === 0 ? {} : { actions }),
  };
  return { cards: [card], speech, pin: true };
}

const END_BUTTON: CardAction = {
  type: 'command',
  label: 'End the meeting',
  text: 'end the meeting',
};

function start(ctx: RunContext, routines: Routines, durationMs: number | undefined): CommandResult {
  const now = ctx.now.getTime();
  const running = routines.meeting(now);
  if (running !== null) {
    return status(ctx, 'A meeting is already on', `It began at ${clock(running.startedAt)}.`, {
      actions: [END_BUTTON],
      warning: true,
    });
  }
  if (durationMs !== undefined && (durationMs < 60_000 || durationMs > MEETING_MAX_MS)) {
    return status(ctx, 'That is no length of a meeting', 'Say between a minute and 12 hours.', {
      warning: true,
      failed: true,
    });
  }
  let timerId: string | null = null;
  let timerNote = '';
  if (durationMs !== undefined) {
    try {
      timerId = ctx.services.timers.startTimer({ durationMs, label: 'Meeting ends' }).id;
      timerNote = ` I'll tell you when the ${formatDuration(durationMs)} are up.`;
    } catch (error) {
      if (!(error instanceof StoreLockedError)) throw error;
      timerNote = ' I could not set a timer for its end: the file of your timers is in use.';
    }
  }
  routines.start({ startedAt: now, plannedMs: durationMs ?? null, timerId });
  const hold: CardAction[] =
    durationMs === undefined
      ? []
      : [
          {
            type: 'command',
            label: `Start focus mode for ${formatDuration(durationMs)}`,
            text: `focus for ${formatDuration(durationMs)}`,
          },
        ];
  return status(
    ctx,
    'Meeting started',
    `Say "meeting note ..." or "action item ...", and "end the meeting" for the summary.${timerNote}`,
    { speech: 'Meeting started.', actions: [...hold, END_BUTTON] },
  );
}

/** What a line of a meeting is saved as, in the notes. */
function noteOf(kind: 'note' | 'action', body: string, meeting: Meeting | null): string {
  if (meeting === null) return kind === 'action' ? `Action: ${body}` : `Meeting note: ${body}`;
  const at = clock(meeting.startedAt);
  return kind === 'action' ? `Action (meeting ${at}): ${body}` : `Meeting ${at}: ${body}`;
}

function note(
  ctx: RunContext,
  routines: Routines,
  kind: 'note' | 'action',
  body: string,
): CommandResult {
  const now = ctx.now.getTime();
  const meeting = routines.meeting(now);
  const text = noteOf(kind, body, meeting);
  if (text.length > MAX_NOTE_LENGTH) {
    return status(ctx, 'That is too long', `A note has up to ${MAX_NOTE_LENGTH} characters.`, {
      warning: true,
      failed: true,
    });
  }
  const outcome = meeting === null ? 'none' : routines.add(now, { kind, text: body });
  let saved = true;
  try {
    ctx.services.notes.add(text);
  } catch (error) {
    // A file that another program holds cannot be written: the note is not said to be saved.
    if (!(error instanceof StoreLockedError)) throw error;
    saved = false;
  }
  const what = kind === 'action' ? 'Action item' : 'Meeting note';
  if (!saved) {
    const kept = outcome === 'added' ? ' It is kept for the summary of this meeting.' : '';
    return status(
      ctx,
      `${what} not saved to your notes`,
      `The file of your notes is in use by another program.${kept}`,
      { warning: true, failed: outcome !== 'added' },
    );
  }
  if (outcome === 'full') {
    return status(
      ctx,
      `${what} saved to your notes`,
      `The summary of this meeting holds ${MAX_MEETING_LINES} lines and has them all.`,
    );
  }
  const detail = meeting === null ? `${body} (no meeting is on, so it is a note)` : body;
  return status(ctx, `${what} noted`, detail, { speech: 'Noted.' });
}

const notesOf = (meeting: Meeting, kind: 'note' | 'action'): string[] =>
  meeting.lines.filter((line) => line.kind === kind).map((line) => line.text);

const numbered = (lines: readonly string[]): string =>
  lines.map((line, index) => `${(index + 1).toString()}. ${line}`).join('\n');

function sections(meeting: Meeting): string[] {
  const notes = notesOf(meeting, 'note');
  const actions = notesOf(meeting, 'action');
  return [
    ...(notes.length === 0 ? [] : [`**Notes**\n${list(notes)}`]),
    // Numbered as the buttons of the summary are, so that each button is known from the others (c-ui 173820 F1).
    ...(actions.length === 0 ? [] : [`**Action items**\n${numbered(actions)}`]),
    ...(meeting.lines.length === 0 ? ['Nothing was noted.'] : []),
  ];
}

function show(ctx: RunContext, routines: Routines): CommandResult {
  const meeting = routines.meeting(ctx.now.getTime());
  if (meeting === null) {
    return status(ctx, 'No meeting is on', 'What was noted in one is in your notes.', {
      warning: true,
      actions: [{ type: 'command', label: 'Show meeting notes', text: 'search notes for meeting' }],
    });
  }
  const markdown = [`**Meeting since ${clock(meeting.startedAt)}**`, ...sections(meeting)];
  return textCard(
    ctx,
    'Meeting notes',
    markdown.join('\n\n'),
    `${count(meeting.lines.length, 'line')} so far.`,
    [END_BUTTON],
  );
}

/** Cancels the timer of the meeting's planned end, and says whether it may still go off. In read-only mode it is not tried: the refusal would take the place of the summary (c-adv 164344 F3). */
function timerLeft(ctx: RunContext, meeting: Meeting): boolean {
  const { timerId, plannedMs, startedAt } = meeting;
  if (timerId === null) return false;
  const stillDue = plannedMs !== null && ctx.now.getTime() < startedAt + plannedMs;
  if (ctx.settings.readOnly === true) return stillDue;
  try {
    ctx.services.timers.cancel(timerId);
    return false;
  } catch (error) {
    if (!(error instanceof StoreLockedError) && !(error instanceof ReadOnlyError)) throw error;
    return stillDue;
  }
}

function end(ctx: RunContext, routines: Routines): CommandResult {
  const now = ctx.now.getTime();
  const meeting = routines.end(now);
  if (meeting === null) {
    return status(ctx, 'No meeting is on', 'Say "start a meeting" to begin one.', {
      warning: true,
    });
  }
  const stillRings = timerLeft(ctx, meeting)
    ? 'The timer for its end could not be cancelled, so it may still go off.'
    : '';
  const notes = notesOf(meeting, 'note');
  const actions = notesOf(meeting, 'action');
  const length = formatDuration(
    Math.max(1, Math.round((now - meeting.startedAt) / 60_000)) * 60_000,
  );
  const markdown = [
    `**Meeting** ${clock(meeting.startedAt)} to ${clock(now)} (${length})`,
    ...sections(meeting),
    ...(actions.length > MAX_REMINDER_BUTTONS
      ? [`Only the first ${MAX_REMINDER_BUTTONS} action items have a reminder button.`]
      : []),
    ...(stillRings === '' ? [] : [stillRings]),
  ];
  const buttons = actions.slice(0, MAX_REMINDER_BUTTONS).map((action, index): CardAction => ({
    type: 'command',
    label: `Remind me tomorrow (item ${(index + 1).toString()}): ${snippet(action, 32)}`,
    // The number of the item and not its words: the words of a reminder would lose "daily" and the like, and a time in them would be taken for its time.
    text: `remind me about action item ${(index + 1).toString()} of the ${meetingRef(meeting.startedAt)} meeting`,
  }));
  const said = `The meeting is over: ${count(notes.length, 'note')} and ${count(actions.length, 'action item')}.`;
  return textCard(
    ctx,
    'Meeting summary',
    markdown.join('\n\n'),
    stillRings === '' ? said : `${said} ${stillRings}`,
    buttons,
  );
}

function remind(ctx: RunContext, routines: Routines, item: number, ref: string): CommandResult {
  const found = routines.actionItem(ref, item);
  if (found === null) {
    return status(
      ctx,
      'I no longer have that action item',
      'It is in your notes. Say "remind me tomorrow at 9am to ..." with its words.',
      { warning: true, failed: true },
    );
  }
  const at = new Date(
    ctx.now.getFullYear(),
    ctx.now.getMonth(),
    ctx.now.getDate() + 1,
    9,
  ).getTime();
  const words = snippet(found.text, MAX_REMINDER_WORDS);
  if (found.set) return status(ctx, 'That reminder is set already', words);
  try {
    ctx.services.timers.schedule({ at, label: words, type: 'reminder' });
  } catch (error) {
    if (!(error instanceof StoreLockedError)) throw error;
    return status(ctx, 'The reminder was not set', 'The file of your timers is in use.', {
      warning: true,
      failed: true,
    });
  }
  routines.markReminded(ref, item);
  return status(ctx, `I'll remind you tomorrow at ${clock(at)}`, words);
}

/** What a list of the notes or of the timers gives, or null while another program holds its file (nothing is then told to be there or not). `assert` asks the service that first. */
function readable<T>(assert: () => void, read: () => T): T | null {
  try {
    assert();
    return read();
  } catch (error) {
    if (error instanceof StoreLockedError) return null;
    throw error;
  }
}

const describeTimer = (record: TimerRecord): string => {
  const name = record.label.trim() || (record.type === 'timer' ? 'Timer' : 'Reminder');
  return `${name} at ${clock(record.endsAt)}`;
};

function wrap(ctx: RunContext, routines: Routines): CommandResult {
  const now = ctx.now;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const after = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2).getTime();
  const running = readable(
    () => ctx.services.timers.assertReadable?.(),
    () =>
      ctx.services.timers
        .list()
        .filter((record) => record.state === 'running')
        .sort((a, b) => a.endsAt - b.endsAt),
  );
  const noted = readable(
    () => ctx.services.notes.assertReadable?.(),
    () => ctx.services.notes.list(undefined, 1000).notes.filter((one) => one.createdAt >= today),
  );
  const meeting = routines.meeting(now.getTime());

  const due = (from: number, to: number): TimerRecord[] =>
    (running ?? []).filter((record) => record.endsAt >= from && record.endsAt < to);
  const tomorrows = due(tomorrow, after);
  const later = due(now.getTime(), tomorrow);
  const actionFirst = (notes: readonly NoteItem[]): NoteItem[] => [
    ...notes.filter((one) => one.text.startsWith('Action')),
    ...notes.filter((one) => !one.text.startsWith('Action')),
  ];
  const section = (heading: string, lines: readonly string[]): string[] => {
    if (lines.length === 0) return [];
    const more = lines.length - MAX_LISTED;
    const shown = [...lines.slice(0, MAX_LISTED), ...(more > 0 ? [`and ${more} more`] : [])];
    return [`**${heading}**\n${list(shown)}`];
  };
  const parts = [
    ...section('Tomorrow', tomorrows.map(describeTimer)),
    ...section('Still to come today', later.map(describeTimer)),
    ...section(
      'Noted today',
      actionFirst(noted ?? []).map((one) => snippet(one.text, 100)),
    ),
    ...(running === null ? ['I could not read your reminders: their file is in use.'] : []),
    ...(noted === null ? ['I could not read your notes: their file is in use.'] : []),
    ...(meeting === null ? [] : [`A meeting has been on since ${clock(meeting.startedAt)}.`]),
  ];
  const speech = [
    running === null
      ? 'I could not read your reminders.'
      : tomorrows.length === 0
        ? 'Nothing is set for tomorrow.'
        : `${count(tomorrows.length, 'reminder or timer')} for tomorrow.`,
    noted === null ? '' : `${count(noted.length, 'note')} today.`,
  ]
    .filter((line) => line !== '')
    .join(' ');
  return textCard(
    ctx,
    'Your day, wrapped up',
    parts.length === 0 ? 'Nothing is waiting, and nothing was noted today.' : parts.join('\n\n'),
    speech,
    [
      { type: 'command', label: 'My reminders', text: 'show my reminders' },
      { type: 'command', label: 'My notes', text: 'show my notes' },
      ...(meeting === null ? [] : [END_BUTTON]),
    ],
  );
}

function offCard(ctx: RunContext): CommandResult {
  return status(
    ctx,
    `${SWITCH_LABEL} is off`,
    `Turn on "${SWITCH_LABEL}" in Settings > Tools. Meeting notes and action items are then saved as ordinary notes on this PC.`,
    { warning: true, speech: 'Meetings and daily routines are off.' },
  );
}

export const routinesCommand = defineCommand<Slots>({
  id: SELF,
  number: 68,
  group: 'productivity',
  title: 'Meetings and your day',
  icon: 'note',
  examples: [
    'Start a meeting for 30 minutes',
    'Meeting note: we ship on Friday',
    'Action item: send the report',
    'End the meeting',
    'Wrap up my day',
  ],

  match(input) {
    const parsed = parseRoutine(input.text);
    if (parsed === null) return null;
    const slots = parsed.slots;
    // The words of a note are read in lower case; it is kept as it was said.
    if (slots.action === 'note' || slots.action === 'action') {
      return {
        slots: { ...slots, body: restoreCase(input.raw, slots.body), said: input.raw },
        score: parsed.score,
      };
    }
    return { slots: { ...slots, said: input.raw }, score: parsed.score };
  },

  async run(slots, ctx): Promise<CommandResult> {
    const routines = ctx.services.tools?.routines;
    // With the switch off the words may be about something else, and are left to what would have taken them. A meeting that is under way can still be ended and looked at, and a button of an ended
    // meeting is ours whatever the switch says.
    const off = routines === undefined || routines.unavailable() !== null;
    const underway =
      routines !== undefined &&
      (slots.action === 'end' || slots.action === 'show') &&
      routines.meeting(ctx.now.getTime()) !== null;
    if (routines === undefined || (off && !underway && slots.action !== 'remind')) {
      return slots.action === 'remind' ? offCard(ctx) : handOn(SELF, slots.said, ctx, offCard(ctx));
    }
    switch (slots.action) {
      case 'start':
        return start(ctx, routines, slots.durationMs);
      case 'note':
      case 'action':
        return note(ctx, routines, slots.action, slots.body);
      case 'show':
        return show(ctx, routines);
      case 'end':
        return end(ctx, routines);
      case 'wrap':
        return wrap(ctx, routines);
      case 'remind':
        return remind(ctx, routines, slots.item, slots.meeting);
    }
  },
});
