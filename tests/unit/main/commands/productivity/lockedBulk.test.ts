/**
 * The commands that delete the notes or cancel the timers, the alarms and the reminders, while a program has their file
 * open (c-cor 191447 F2 and c-wire 202037 F1, P1): a file that cannot be read shows nothing, and the commands took that
 * for the truth. "No notes to delete" and "There is nothing to cancel" were said while every note and every alarm was on
 * the disk, and the alarms came back and rang after the program let go, though the user had asked for them to be
 * cancelled. A request that deletes or cancels asks first whether the file can be read, and says that it is in use when
 * it cannot.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import type { CommandResult, ConversationTurn, StatusCard } from '@shared/cards';
import type { Logger } from '@shared/logger';
import { StoreLockedError } from '@shared/storeLocked';
import { alarmCommand } from '@main/commands/productivity/alarm';
import { notesCommand } from '@main/commands/productivity/notes';
import { reminderCommand } from '@main/commands/productivity/reminder';
import { timerCommand } from '@main/commands/productivity/timer';
import { normalizeInput } from '@main/commands/text';
import type { AnyCommandModule, NotesService, TimersService } from '@main/commands/types';
import { locks } from '../../services/lockedFiles';
import { createFakeServices, runContext, turn } from '../helpers';
import { FakeClock } from './fakes';

vi.mock('node:fs', async (original) => {
  const { faultyFs } = await import('../../services/lockedFiles');
  return faultyFs(await original<typeof NodeFs>());
});
vi.mock('node:fs/promises', async (original) => {
  const { faultyFsPromises } = await import('../../services/lockedFiles');
  return faultyFsPromises(await original<typeof NodeFsPromises>());
});

const { createNotesService, openNotesStore } = await import('@main/services/notes');
const { TimersServiceImpl, openTimersStore } = await import('@main/services/timers');

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const START = new Date(2026, 11, 21, 12, 0, 0).getTime();

let dir: string;
let clock: FakeClock;
/** The stores that a test opened: what they hold is written before the folder is taken away. */
const opened: Array<{ flushSync(): void }> = [];

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-locked-bulk-'));
  clock = new FakeClock(START);
  locks.reset();
  // The store asks for a file that cannot be read at most four times a second, by the clock that it is given.
  vi.spyOn(Date, 'now').mockImplementation(() => clock.time);
  // A file that is held when the store starts is waited for, half a second in all: no test waits for it.
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
});

afterEach(() => {
  locks.reset();
  for (const store of opened.splice(0)) store.flushSync();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** The notes that a user kept, newest first as the file holds them. */
function keepNotes(...texts: string[]): void {
  writeFileSync(
    join(dir, 'notes.json'),
    JSON.stringify({
      version: 1,
      notes: texts.map((text, index) => ({ id: `kept-${index}`, text, createdAt: START - index })),
    }),
  );
}

type Kind = 'timer' | 'alarm' | 'reminder';

/** The timers that a user kept, each running and due `in` milliseconds after the start of the test. */
function keepTimers(...records: Array<{ type: Kind; label: string; in: number }>): void {
  writeFileSync(
    join(dir, 'timers.json'),
    JSON.stringify({
      version: 1,
      records: records.map((record, index) => ({
        id: `kept-${index}`,
        type: record.type,
        label: record.label,
        durationMs: record.in,
        startedAt: START,
        endsAt: START + record.in,
        state: 'running',
      })),
    }),
  );
}

function open() {
  const notesStore = openNotesStore(join(dir, 'notes.json'), quiet());
  const timersStore = openTimersStore(join(dir, 'timers.json'), quiet());
  opened.push(notesStore, timersStore);
  const notes = createNotesService({ store: notesStore, now: clock.now });
  const timers = new TimersServiceImpl({
    store: timersStore,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    logger: quiet(),
  });
  const rang: string[] = [];
  timers.onFire((record) => rang.push(record.label));
  timers.start();
  return { notes, timers, rang };
}

/** Runs a command on what the user typed, as the engine does, over the real services. */
async function say(
  kept: { notes: NotesService; timers: TimersService },
  command: AnyCommandModule,
  text: string,
  turns: readonly ConversationTurn[] = [],
): Promise<CommandResult> {
  const match = command.match(normalizeInput(text), { now: new Date(clock.time), turns });
  if (match === null) throw new Error(`${command.id} did not match "${text}"`);
  const services = { ...createFakeServices(), notes: kept.notes, timers: kept.timers };
  return command.run(match.slots, runContext({ now: new Date(clock.time), services }));
}

const statusOf = (result: CommandResult): StatusCard => result.cards[0] as StatusCard;

/** The program lets go of the files, and the next look at one is a moment later than the last. */
const unlock = (): void => {
  locks.release();
  clock.advance(300);
};

const IN_USE = 'in use by another program. Try again in a moment.';

describe('deleting notes, while a program has the file of the notes open', () => {
  it('says that the file is in use for the last note and for all of them, and deletes none', async () => {
    keepNotes('call mum', 'buy milk');
    locks.hold('notes.json', ['read']);
    const kept = open();

    const clear = await say(kept, notesCommand, 'clear all my notes');
    expect(statusOf(clear)).toMatchObject({
      tone: 'error',
      title: 'Your notes were not deleted',
      detail: `The file of your notes is ${IN_USE}`,
    });
    expect(clear.failed).toBe(true);
    // It does not ask "Delete all 0 notes?" or "Delete all notes?" either: what is there is not known.
    expect(clear.context).toBeUndefined();

    const last = await say(kept, notesCommand, 'delete my last note');
    expect(statusOf(last)).toMatchObject({ tone: 'error', title: 'Your note was not deleted' });
    expect(last.failed).toBe(true);
    // Heard, not only shown: the card goes after a few seconds (c-cor 042546 F2).
    expect(last.speech).toBe(
      'Your note was not deleted: the file of your notes is in use by another program.',
    );

    unlock();
    expect(kept.notes.list().notes.map((note) => note.text)).toEqual(['call mum', 'buy milk']);
  });

  it('asks and deletes as it did once the program lets go of the file, as the same words are said again', async () => {
    keepNotes('call mum', 'buy milk');
    locks.hold('notes.json', ['read']);
    const kept = open();
    expect((await say(kept, notesCommand, 'clear all my notes')).failed).toBe(true);
    unlock();

    const question = await say(kept, notesCommand, 'clear all my notes');
    expect(statusOf(question).title).toBe('Delete all 2 notes?');
    const answered = turn('notes', 'clear all my notes', {
      at: clock.time,
      ...(question.context === undefined ? {} : { context: question.context }),
    });
    const done = await say(kept, notesCommand, 'yes', [answered]);
    expect(statusOf(done).title).toBe('Deleted all 2 notes');
    expect(kept.notes.list().total).toBe(0);
  });

  it('says that there is nothing to delete when the file can be read and holds nothing, or is not there', async () => {
    const missing = open();
    expect(statusOf(await say(missing, notesCommand, 'clear all my notes'))).toMatchObject({
      title: 'No notes to delete',
    });
    expect((await say(missing, notesCommand, 'clear all my notes')).failed).toBeUndefined();
    expect(statusOf(await say(missing, notesCommand, 'delete my last note')).title).toBe(
      'No notes to delete',
    );

    keepNotes();
    const empty = open();
    expect(statusOf(await say(empty, notesCommand, 'clear all my notes')).title).toBe(
      'No notes to delete',
    );
  });
});

const KINDS = [
  { type: 'timer', command: timerCommand, one: 'cancel my timer', all: 'cancel all timers' },
  { type: 'alarm', command: alarmCommand, one: 'cancel my alarm', all: 'cancel all alarms' },
  {
    type: 'reminder',
    command: reminderCommand,
    one: 'cancel my reminder',
    all: 'cancel all reminders',
  },
] as const;

describe.each(KINDS)(
  'cancelling $type, while a program has the file of the timers open',
  (kind) => {
    it.each([kind.one, kind.all])(
      'says that the file is in use for "%s", cancels none, and the one that was kept rings when the program lets go',
      async (words) => {
        keepTimers({ type: kind.type, label: 'kept one', in: 10 * MINUTE });
        locks.hold('timers.json', ['read']);
        const kept = open();

        const result = await say(kept, kind.command, words);
        expect(statusOf(result)).toMatchObject({
          tone: 'error',
          title: 'Nothing was cancelled',
          detail: `The file of your timers, alarms and reminders is ${IN_USE}`,
        });
        expect(result.failed).toBe(true);

        // The look that the service takes by itself arms what the file holds once it can be read, and what was asked
        // to be cancelled is there, and rings at its time.
        locks.release();
        clock.advance(2 * SECOND);
        expect(kept.timers.list().map((record) => record.label)).toEqual(['kept one']);
        clock.advance(10 * MINUTE);
        expect(kept.rang).toEqual(['kept one']);
      },
    );

    it.each([kind.one, kind.all])(
      'cancels for "%s" as it did when the file can be read, and the one that was cancelled does not ring',
      async (words) => {
        keepTimers({ type: kind.type, label: 'kept one', in: 10 * MINUTE });
        locks.hold('timers.json', ['read']);
        const kept = open();
        expect((await say(kept, kind.command, words)).failed).toBe(true);
        unlock();

        const result = await say(kept, kind.command, words);
        expect(result.failed).toBeUndefined();
        expect(statusOf(result).title).not.toBe('Nothing was cancelled');
        expect(kept.timers.list()).toEqual([]);
        clock.advance(10 * MINUTE);
        expect(kept.rang).toEqual([]);
      },
    );

    it('says that there is nothing to cancel when the file can be read and holds none of them, or is not there', async () => {
      const missing = open();
      const none = await say(missing, kind.command, kind.all);
      expect(statusOf(none).detail).toBe('There is nothing to cancel.');
      expect(none.failed).toBeUndefined();

      keepTimers({
        type: kind.type === 'timer' ? 'alarm' : 'timer',
        label: 'of another kind',
        in: 10 * MINUTE,
      });
      const other = open();
      expect(statusOf(await say(other, kind.command, kind.all)).detail).toBe(
        'There is nothing to cancel.',
      );
      expect(other.timers.list()).toHaveLength(1);
    });
  },
);

describe('cancelling several, when the file is taken in the middle of them', () => {
  it('says how many were cancelled, and not that none were', async () => {
    keepTimers(
      { type: 'alarm', label: 'first', in: 10 * MINUTE },
      { type: 'alarm', label: 'second', in: 20 * MINUTE },
    );
    const kept = open();
    let cancels = 0;
    const timers = new Proxy(kept.timers, {
      get(target, key) {
        if (key !== 'cancel') return Reflect.get(target, key, target) as unknown;
        return (id: string): boolean => {
          cancels += 1;
          if (cancels === 2) throw new StoreLockedError();
          return target.cancel(id);
        };
      },
    });

    const result = await say({ notes: kept.notes, timers }, alarmCommand, 'cancel all alarms');

    expect(cancels).toBe(2);
    expect(statusOf(result)).toMatchObject({
      tone: 'error',
      title: 'Only 1 alarm was cancelled',
      detail: `The file of your timers, alarms and reminders is ${IN_USE}`,
    });
    expect(result.failed).toBe(true);
    expect(kept.timers.list()).toHaveLength(1);
  });

  it('is not made into a failure of another kind: any other error is raised as it was', async () => {
    keepTimers({ type: 'alarm', label: 'first', in: 10 * MINUTE });
    const kept = open();
    const timers = new Proxy(kept.timers, {
      get(target, key) {
        if (key !== 'cancel') return Reflect.get(target, key, target) as unknown;
        return (): boolean => {
          throw new Error('the disk is full');
        };
      },
    });

    await expect(
      say({ notes: kept.notes, timers }, alarmCommand, 'cancel my alarm'),
    ).rejects.toThrow('the disk is full');
  });
});
