/**
 * The live conversation (LV-02): at most one session of the real-time port (session.ts) with the service of the settings.
 * The session holds the rules of a session; this holds what the app has to do about them: it starts only while the bar is
 * there, it ends when the bar goes, the screen is locked, the emergency stop runs, a private session starts or ends, the
 * settings no longer allow it or its window is lost, and nothing that a provider says keeps it open: only the on-device
 * detector of the bar hearing the user, and the playing of the answer to that, count as the user being there.
 */
import type { LiveEvent, LiveStartResult, LiveStatus, LiveUnavailable } from '@shared/ai/live';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import { liveAddress, liveDestination, type DestinationDeps, type LiveChoice } from './endpoint';
import { createOpenAiRealtimeProvider, type ConnectRealtime } from './openai';
import {
  createRealtimeSession,
  type RealtimeClock,
  type RealtimeSession,
  type RealtimeSessionEvent,
} from './session';
import type { RevokeReason } from './types';

export interface LiveServiceDeps {
  settings: () => Pick<Settings, 'voice' | 'ai'>;
  keys: DestinationDeps['keys'];
  env: DestinationDeps['env'];
  connect: ConnectRealtime;
  clock: RealtimeClock;
  logger: Logger;
  /** To the window of the bar. */
  send: (event: LiveEvent) => void;
  /** The bar is shown and the screen is not locked. */
  present: () => boolean;
}

export interface LiveService {
  status(): LiveStatus;
  start(): Promise<LiveStartResult>;
  /** A piece of what the microphone heard, at `LIVE_SAMPLE_RATE`. */
  audio(session: number, samples: Int16Array): void;
  /** How much of an answer the bar has played so far. */
  played(session: number, responseId: string, playedMs: number): void;
  /** The bar's own detector heard the user speak. */
  speech(session: number): void;
  /** The user ends it; null ends whatever there is, also one that is still opening. */
  stop(session: number | null): void;
  /** Ends whatever there is; true when there was something. */
  end(reason: RevokeReason): boolean;
  /** The settings changed: a session that they no longer allow ends. */
  settingsChanged(): void;
}

interface Conversation {
  id: number;
  /** Where it was started to go: a change of it is a change of what the user agreed to. */
  service: string;
  url: string;
  local: boolean;
  session: RealtimeSession;
  /** When the bar last heard the user. */
  heardAt: number | null;
  /** The answer that began soon after that: its playing keeps the session. */
  answering: string | null;
}

/** An answer that begins within this long after the user was heard is an answer to them. */
export const ANSWER_CREDIT_MS = 15_000;

const choiceOf = (settings: Pick<Settings, 'voice'>): LiveChoice => ({
  service: settings.voice.liveService,
  model: settings.voice.liveModel,
});

const unavailable = (reason: LiveUnavailable, host: string | null = null): LiveStatus => ({
  available: false,
  reason,
  host,
});

const refused = (
  reason: Extract<LiveStartResult, { ok: false }>['reason'],
  kind: Extract<LiveStartResult, { ok: false }>['kind'] = null,
): LiveStartResult => ({ ok: false, reason, kind });

/**
 * Whether the switch must be turned off: it was on for one place and the settings now send the sound to another. The
 * user turns it on again where they can see the new host.
 */
export function liveConsentMoved(
  next: Pick<Settings, 'voice' | 'ai'>,
  previous: Pick<Settings, 'voice' | 'ai'>,
  env: DestinationDeps['env'],
): boolean {
  if (!previous.voice.liveConversation || !next.voice.liveConversation) return false;
  const origin = (settings: Pick<Settings, 'voice' | 'ai'>): string | null => {
    const address = liveAddress(choiceOf(settings), { ai: settings.ai, env });
    return address.ok ? address.origin : null;
  };
  return origin(previous) !== origin(next);
}

export function createLiveService(deps: LiveServiceDeps): LiveService {
  let current: Conversation | null = null;
  let count = 0;

  const status = (): LiveStatus => {
    const settings = deps.settings();
    const found = liveDestination(choiceOf(settings), {
      ai: settings.ai,
      keys: deps.keys,
      env: deps.env,
    });
    // What is missing is told also while it is off, so that Settings can say it before the switch is turned on.
    if (!found.ok) return unavailable(found.reason);
    // The microphone is switched off in Settings > Guardian (GU-01): nothing of it may be sent.
    if (!settings.voice.microphoneAllowed) return unavailable('mic-off', found.host);
    if (settings.ai.localOnly && !found.local) return unavailable('local-only', found.host);
    // Live speech is billed by the service and cannot be counted against the limit.
    if (settings.ai.monthlyLimitUsd !== null && !found.local) {
      return unavailable('limit', found.host);
    }
    if (!settings.voice.liveConversation) return unavailable('off', found.host);
    return { available: true, reason: null, host: found.host };
  };

  /** What the settings say now of a conversation that was agreed to: asked at everything that is written to it. */
  const allowed = (
    agreed: Pick<Conversation, 'service' | 'url' | 'local'>,
  ): { consent: boolean; localOnly: boolean } => {
    const settings = deps.settings();
    const address = liveAddress(choiceOf(settings), { ai: settings.ai, env: deps.env });
    const same =
      settings.voice.liveService === agreed.service && address.ok && address.url === agreed.url;
    const counted = settings.ai.monthlyLimitUsd === null || agreed.local;
    return {
      consent:
        settings.voice.liveConversation && settings.voice.microphoneAllowed && same && counted,
      localOnly: settings.ai.localOnly,
    };
  };

  const forward = (mine: Conversation, event: RealtimeSessionEvent): void => {
    if (current !== mine) return;
    const session = mine.id;
    switch (event.type) {
      case 'audio':
        for (
          let chunk = mine.session.takeAudio();
          chunk !== null;
          chunk = mine.session.takeAudio()
        ) {
          deps.send({
            session,
            type: 'audio',
            responseId: chunk.responseId,
            samples: chunk.samples,
          });
        }
        return;
      case 'turn':
        if (
          event.phase === 'started' &&
          mine.heardAt !== null &&
          deps.clock.now() - mine.heardAt <= ANSWER_CREDIT_MS
        ) {
          mine.answering = event.responseId;
        }
        deps.send({ session, type: 'turn', phase: event.phase, responseId: event.responseId });
        return;
      case 'transcript':
        if (event.speaker === 'model' && event.final) {
          deps.send({ session, type: 'words', text: event.text });
        }
        return;
      case 'error':
        deps.send({ session, type: 'error', kind: event.kind });
        return;
      case 'disconnected':
        // No reconnect: the user starts another when they want one.
        current = null;
        deps.send({ session, type: 'ended', reason: event.reason });
        mine.session.close();
        return;
      case 'closed':
        current = null;
        deps.send({ session, type: 'ended', reason: event.reason });
        return;
      case 'interrupted':
      case 'overflow':
        return;
    }
  };

  const end = (reason: RevokeReason): boolean => {
    if (current === null) return false;
    current.session.revoke(reason);
    return true;
  };

  return {
    status,

    async start() {
      if (!deps.present()) return refused('hidden');
      const now = status();
      if (!now.available) return refused(now.reason ?? 'off');
      const settings = deps.settings();
      const found = liveDestination(choiceOf(settings), {
        ai: settings.ai,
        keys: deps.keys,
        env: deps.env,
      });
      if (!found.ok) return refused(found.reason);
      end('switched-off');
      count += 1;
      const id = count;
      const agreed = { service: settings.voice.liveService, url: found.url, local: found.local };
      const session = createRealtimeSession({
        provider: createOpenAiRealtimeProvider(found, {
          connect: deps.connect,
          clock: deps.clock,
          logger: deps.logger,
        }),
        allowed: () => allowed(agreed),
        clock: deps.clock,
        logger: deps.logger,
        onInterrupt: (responseId) => {
          if (current?.id === id) deps.send({ session: id, type: 'mute', responseId });
        },
      });
      const mine: Conversation = { id, ...agreed, session, heardAt: null, answering: null };
      // Held before it is waited for, so that whatever ends it meanwhile reaches it.
      current = mine;
      session.onEvent((event) => forward(mine, event));
      const result = await session.open();
      if (current !== mine) return refused('stopped');
      if (result.ok) return { ok: true, session: id, host: found.host };
      current = null;
      session.close();
      if (result.reason === 'failed') return refused('failed', result.kind);
      return refused(result.reason === 'local-only' ? 'local-only' : 'stopped');
    },

    audio(session, samples) {
      // The session itself refuses a piece of more than a second.
      if (current?.id !== session) return;
      current.session.sendAudio(samples);
    },

    played(session, responseId, playedMs) {
      const mine = current;
      if (mine === null || mine.id !== session) return;
      mine.session.ackPlayed(responseId, playedMs);
      if (responseId === mine.answering) mine.session.touch();
    },

    speech(session) {
      if (current?.id !== session) return;
      current.heardAt = deps.clock.now();
      current.session.touch();
    },

    stop(session) {
      if (current === null || (session !== null && session !== current.id)) return;
      current.session.close();
    },

    end,

    settingsChanged() {
      if (current === null) return;
      const now = allowed(current);
      if (!now.consent) end('switched-off');
      else if (now.localOnly && !current.local) end('local-only');
    },
  };
}
