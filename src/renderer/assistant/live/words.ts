/** What the bar says of a live conversation that could not start or that ended (LV-02). */
import type { LiveEndReason, LiveErrorKind, LiveUnavailable } from '@shared/ai/live';

const UNAVAILABLE: Record<LiveUnavailable, string> = {
  off: 'Live conversation is off.',
  'mic-off': 'The microphone is off in Settings > Guardian.',
  'no-service': 'Choose a service for live conversation in Settings > Voice.',
  'no-model': 'Type the realtime model for live conversation in Settings > Voice.',
  'bad-address': 'The address of the live service cannot be used (it must be https).',
  'no-key': 'The live service has no key: add it in Settings > AI.',
  'local-only': 'Live conversation needs a cloud service, and questions are kept on this PC.',
  limit: 'Live conversation cannot be counted against your monthly limit, so it stays off.',
  hidden: 'Live conversation did not start.',
};

const FAILED: Record<LiveErrorKind, string> = {
  auth: 'The live service refused the key or the model.',
  network: 'The live service could not be reached (check the network, the address and the key).',
  policy: 'The live service refused the request (a quota or a policy).',
  protocol: 'The live service answered in a way that Beekeeper does not understand.',
  overflow: 'The live service sent more than Beekeeper takes.',
};

export const liveUnavailableText = (reason: LiveUnavailable): string =>
  `${UNAVAILABLE[reason]} Talking turn by turn instead.`;

export const liveFailedText = (kind: LiveErrorKind | null): string => FAILED[kind ?? 'network'];

/** What to say when a conversation is over without the user having ended it here, or null for nothing. */
export function liveEndedText(reason: LiveEndReason, error: LiveErrorKind | null): string | null {
  switch (reason) {
    case 'idle':
      return 'The live conversation ended after a minute of silence.';
    case 'deadline':
      return 'The live conversation ended after ten minutes.';
    case 'error':
      return liveFailedText(error);
    case 'network':
      return 'The connection to the live service was lost.';
    case 'provider-closed':
      return 'The live service ended the conversation.';
    case 'local-only':
      return 'The live conversation ended: questions are now kept on this PC.';
    case 'switched-off':
      return 'The live conversation was switched off.';
    case 'hidden':
    case 'ended':
    case 'stale':
      return null;
  }
}
