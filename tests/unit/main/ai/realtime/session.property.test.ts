import { expect } from 'vitest';
import {
  IDLE_TIMEOUT_MS,
  MAX_BUFFERED_INPUT_MS,
  MAX_QUEUED_OUTPUT_MS,
  MAX_SESSION_MS,
  RealtimeFailure,
} from '@main/ai/realtime/types';
import { propertyAsync } from '../../../support/property';
import {
  audio,
  chunk,
  ended,
  LEAK,
  setup,
  settle,
  started,
  words,
  type FakeConnection,
  type World,
} from './support';

interface Known {
  next: number;
  acceptedMs: number;
  handedMs: number;
}

/** A check that costs nothing while it holds: one run makes thousands of them. */
function must(condition: boolean, what: string): void {
  if (!condition) throw new Error(what);
}

type SessionEvent = World['events'][number];

/** The events after which a session is not what it was: what it does next is no longer what is being checked. */
const endsTheConnection = (event: SessionEvent): boolean =>
  event.type === 'closed' || event.type === 'disconnected' || event.type === 'error';

/**
 * Whatever order the owner, the provider and the clock act in, the promises of the session hold: one live connection at most,
 * nothing written after the end, queues within their caps, no more played than was handed over, nothing heard after the owner
 * interrupts until a new answer starts, nothing left behind (timers, connections) once it has ended, and an interruption that
 * the provider reports cuts the answer that it names and no other: what waits of an older answer is still heard, and a late
 * one, about an answer that was played out to its end, cuts nothing.
 */
propertyAsync(
  'keeps its promises through any order of what the owner, the provider and the clock do',
  async (random) => {
    const world = setup({ local: random.chance(0.5) });
    const known = new Map<string, Known>();
    const cancelled: string[] = [];
    // The answers of this connection that the provider has ended.
    const finished: string[] = [];
    let active: string | null = null;
    let muted = false;
    let counter = 0;
    let seen = 0;
    let logged = 0;
    let writesAtEnd: number | null = null;
    const totalWrites = (): number =>
      world.provider.connections.reduce((sum, connection) => sum + connection.writes.length, 0);
    world.session.onEvent((event) => {
      if (event.type === 'closed') writesAtEnd = totalWrites();
    });
    const live = (): FakeConnection | null => world.provider.live.at(-1) ?? null;

    // What the player has been handed of each answer of this connection, and what it is believed to have played out.
    const held = new Map<string, { handed: number; played: number }>();

    const take = (afterInterruption: boolean): void => {
      const taken = world.session.takeAudio();
      must(
        !afterInterruption || taken === null,
        'audio was handed over after the owner interrupted',
      );
      if (taken === null) return;
      must(
        !cancelled.includes(taken.responseId),
        `audio of ${taken.responseId}, which was cut, was handed over`,
      );
      const entry = known.get(taken.responseId);
      must(entry !== undefined, `audio of an answer that nobody started: ${taken.responseId}`);
      if (entry !== undefined) entry.handedMs += taken.durationMs;
      const playing = held.get(taken.responseId) ?? { handed: 0, played: 0 };
      playing.handed += taken.durationMs;
      held.set(taken.responseId, playing);
    };

    const acknowledge = (id: string, ms: number): void => {
      world.session.ackPlayed(id, ms);
      // Never more than it was handed, and never less than it said already; an answer that was cut is not counted.
      const playing = held.get(id);
      if (playing !== undefined && !cancelled.includes(id)) {
        playing.played = Math.max(playing.played, Math.min(ms, playing.handed));
      }
    };

    const operations: Array<[number, () => Promise<void> | void]> = [
      [
        8,
        () => {
          const roll = random.int(0, 9);
          world.provider.mode =
            roll < 6 ? 'now' : roll < 9 ? 'later' : { reject: new RealtimeFailure('auth') };
          void world.session.open();
        },
      ],
      [
        4,
        () => {
          if (world.provider.waiting === 0) return;
          if (random.chance(0.8)) world.provider.deliver();
          else world.provider.fail(new Error(`it said ${LEAK}`));
        },
      ],
      [20, () => world.session.sendAudio(chunk(random.pick([20, 100, 100, 500, 1_000, 1_200])))],
      [
        6,
        () => {
          const connection = live();
          if (connection === null || active !== null) return;
          counter += 1;
          const id = `a${counter}`;
          known.set(id, { next: 0, acceptedMs: 0, handedMs: 0 });
          active = id;
          connection.emit(started(id));
        },
      ],
      [
        24,
        () => {
          const connection = live();
          const entry = active === null ? undefined : known.get(active);
          if (connection === null || active === null || entry === undefined) return;
          const ms = random.pick([20, 100, 100, 400, 1_000]);
          connection.emit(audio(active, entry.next, ms));
          entry.next += 1;
          entry.acceptedMs += ms;
        },
      ],
      [
        3,
        () => {
          const connection = live();
          const id = cancelled.length === 0 ? undefined : random.pick(cancelled);
          const entry = id === undefined ? undefined : known.get(id);
          if (connection === null || id === undefined || entry === undefined) return;
          // A chunk of an answer that was cut, arriving late.
          connection.emit(audio(id, entry.next, 100));
          entry.next += 1;
        },
      ],
      [
        4,
        () => {
          const connection = live();
          if (connection === null || active === null) return;
          connection.emit(ended(active));
          finished.push(active);
          active = null;
        },
      ],
      [
        6,
        () =>
          live()?.emit(
            words(`noise ${LEAK}`, random.chance(0.5), random.pick(['user', 'model'] as const)),
          ),
      ],
      [18, () => take(muted)],
      [
        10,
        () =>
          acknowledge(
            random.pick([...known.keys(), 'nobody']),
            random.pick([0, 50, 300, 1_000, 5_000, 100_000]),
          ),
      ],
      [
        8,
        () => {
          // Whatever was handed to the player and not played out is still playing: an interruption has to mute it.
          const wasLive = world.session.stats().state === 'live';
          const expected = wasLive
            ? [...held]
                .filter(
                  ([id, playing]) => !cancelled.includes(id) && playing.played < playing.handed,
                )
                .map(([id]) => id)
            : [];
          const traced = world.trace.length;
          const eventsBefore = world.events.length;
          world.session.interrupt();
          const expired = world.events
            .slice(eventsBefore)
            .some(
              (event) => event.type === 'closed' && ['deadline', 'idle'].includes(event.reason),
            );
          if (expired) return;
          // Every answer that was being heard or made is cut: nothing is heard until a new one starts.
          if (wasLive) muted = true;
          const mutedIds = new Set(
            world.trace
              .slice(traced)
              .filter((line) => line.startsWith('mute:'))
              .map((line) => line.slice('mute:'.length)),
          );
          for (const id of expected)
            must(mutedIds.has(id), `${id} is being played and was not muted`);
        },
      ],
      [
        6,
        () => {
          // Answers that come one after the other, short: some are played out as they come, the others are not.
          for (let count = random.int(5, 40); count > 0; count -= 1) {
            const connection = live();
            if (connection === null || active !== null) return;
            counter += 1;
            const id = `a${counter}`;
            known.set(id, { next: 1, acceptedMs: 20, handedMs: 0 });
            connection.emit(started(id));
            connection.emit(audio(id, 0, 20));
            connection.emit(ended(id));
            finished.push(id);
            if (random.chance(0.5)) {
              take(false);
              for (const [handedId, playing] of [...held]) acknowledge(handedId, playing.handed);
            }
          }
        },
      ],
      [
        8,
        () => {
          // The provider says that the answer which is being made was interrupted: that one is cut, and no other.
          const connection = live();
          const entry = active === null ? undefined : known.get(active);
          if (connection === null || active === null || entry === undefined) return;
          const waitingBefore = world.session.stats().outputQueuedMs;
          const eventsBefore = world.events.length;
          const traced = world.trace.length;
          connection.emit({ type: 'interrupted', responseId: active });
          const news = world.events.slice(eventsBefore);
          if (news.some(endsTheConnection)) return;
          const cut = news.flatMap((event) =>
            event.type === 'interrupted' ? [event.responseId] : [],
          );
          must(
            cut.length === 1 && cut[0] === active,
            `[${cut.join(', ')}] were cut when the provider named ${active}`,
          );
          for (const line of world.trace.slice(traced)) {
            must(
              line.split(':')[1] === active && !line.startsWith('cancel:'),
              `${line}, when the provider named ${active} and had cut it itself`,
            );
          }
          // Of what waits to be heard, no more is gone than was left of that answer.
          const waiting = world.session.stats().outputQueuedMs;
          must(
            waiting <= waitingBefore &&
              waitingBefore - waiting <= entry.acceptedMs - entry.handedMs + 1e-6,
            `${waitingBefore - waiting} ms of what waits went when ${active} was cut: it had ${entry.acceptedMs - entry.handedMs} at most`,
          );
        },
      ],
      [
        4,
        () => {
          // The provider says, late, that an answer was interrupted which was played out to its end: nothing is left to cut.
          const connection = live();
          const playedOut = finished.filter((id) => {
            const entry = known.get(id);
            const playing = held.get(id);
            return (
              entry !== undefined &&
              !cancelled.includes(id) &&
              entry.acceptedMs === entry.handedMs &&
              (playing === undefined || playing.played >= playing.handed)
            );
          });
          if (connection === null || playedOut.length === 0) return;
          const id = random.pick(playedOut);
          const waitingBefore = world.session.stats().outputQueuedMs;
          const eventsBefore = world.events.length;
          const traced = world.trace.length;
          connection.emit({ type: 'interrupted', responseId: id });
          const news = world.events.slice(eventsBefore);
          if (news.some(endsTheConnection)) return;
          must(
            !news.some((event) => event.type === 'interrupted'),
            `an answer was cut, when ${id}, played out to its end, was said to be interrupted`,
          );
          must(
            world.trace.length === traced,
            `something was muted, cancelled or truncated, when ${id}, played out to its end, was said to be interrupted`,
          );
          must(
            world.session.stats().outputQueuedMs === waitingBefore,
            `what waits to be heard changed, when ${id}, played out to its end, was said to be interrupted`,
          );
        },
      ],
      [4, () => world.session.touch()],
      [8, () => world.clock.advance(random.pick([10, 500, 5_000, 30_000, IDLE_TIMEOUT_MS]))],
      [2, () => world.clock.skip(random.pick([5_000, IDLE_TIMEOUT_MS + 1, MAX_SESSION_MS + 1]))],
      [
        2,
        () => world.session.revoke(random.pick(['switched-off', 'local-only', 'hidden'] as const)),
      ],
      [1, () => world.session.close()],
      [1, () => live()?.emit({ type: 'tool-call' })],
      [
        1,
        () =>
          live()?.emit({
            type: 'error',
            kind: random.pick(['network', 'auth', 'protocol'] as const),
          }),
      ],
      [1, () => live()?.emit({ type: 'closed' })],
      [
        1,
        () => {
          if (random.chance(0.5)) world.policy.localOnly = !world.policy.localOnly;
          else world.policy.consent = !world.policy.consent;
        },
      ],
    ];
    const total = operations.reduce((sum, [weight]) => sum + weight, 0);

    const observe = (): void => {
      for (; seen < world.events.length; seen += 1) {
        const event = world.events[seen];
        if (event?.type === 'interrupted') {
          cancelled.push(event.responseId);
          if (active === event.responseId) active = null;
        } else if (event?.type === 'turn' && event.phase === 'started') muted = false;
        else if (event?.type === 'disconnected' || event?.type === 'closed') {
          // What belonged to that connection is gone with it: a late chunk of it is for nobody.
          active = null;
          cancelled.length = 0;
          finished.length = 0;
          held.clear();
        }
      }
    };

    const check = (): void => {
      const stats = world.session.stats();
      const liveConnections = world.provider.live.length;
      must(liveConnections <= 1, `${liveConnections} connections are live`);
      must(
        stats.inputQueuedMs <= MAX_BUFFERED_INPUT_MS,
        `${stats.inputQueuedMs} ms of microphone wait`,
      );
      must(
        stats.outputQueuedMs <= MAX_QUEUED_OUTPUT_MS,
        `${stats.outputQueuedMs} ms of answers wait`,
      );
      must(!muted || stats.outputQueuedMs === 0, 'audio is queued after the owner interrupted');
      for (const connection of world.provider.connections) {
        for (const write of connection.writes) {
          if (write.kind !== 'truncate') continue;
          const entry = known.get(write.responseId);
          must(
            entry !== undefined &&
              write.playedMs <= entry.handedMs &&
              entry.handedMs <= entry.acceptedMs,
            `the provider was told that ${write.playedMs} ms of ${write.responseId} were played`,
          );
        }
      }
      must(
        writesAtEnd === null || totalWrites() === writesAtEnd,
        'something was written after the end',
      );
      if (stats.state === 'closed') {
        must(
          stats.inputQueuedMs === 0 && stats.outputQueuedMs === 0,
          'a closed session holds audio',
        );
        must(world.clock.pending === 0, 'a closed session left a timer');
        must(liveConnections === 0, 'a closed session left a connection');
      }
      for (; logged < world.calls.length; logged += 1) {
        for (const argument of world.calls[logged] ?? []) {
          must(
            typeof argument === 'string' || typeof argument === 'number',
            'the log was given more than a kind or a count',
          );
        }
      }
    };

    const steps = random.int(30, 120);
    for (let step = 0; step < steps; step += 1) {
      let pick = random.int(0, total - 1);
      for (const [weight, operation] of operations) {
        if (pick < weight) {
          await operation();
          break;
        }
        pick -= weight;
      }
      await settle();
      observe();
      check();
    }
    expect(JSON.stringify(world.calls)).not.toContain(LEAK);
  },
  { runs: 100 },
);
