/** How Settings > Guardian shows the lines of the audit log. */
import { isActionKind, specOf } from '@shared/guardian/actions';
import type { AuditEntry } from '@shared/guardian/audit';
import { DECISION_MESSAGES, type DecisionCode } from '@shared/guardian/policy';

export interface EntryView {
  /** Local date and time, short. */
  when: string;
  /** A short phrase: "Asked to Click", "You allowed it", "Emergency stop". */
  what: string;
  /** The rest of the story, or an empty string. */
  detail: string;
  tone: 'neutral' | 'success' | 'warning' | 'danger';
}

function kindLabel(kind: string | undefined): string {
  if (kind === undefined) return 'a step';
  return isActionKind(kind) ? specOf(kind).label.toLowerCase() : `"${kind}"`;
}

function reason(code: string | undefined): string {
  if (code === undefined) return '';
  return Object.hasOwn(DECISION_MESSAGES, code) ? DECISION_MESSAGES[code as DecisionCode] : '';
}

function join(...parts: Array<string | undefined>): string {
  return parts.filter((part): part is string => part !== undefined && part !== '').join(' ');
}

export function formatWhen(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const sameDay = at.toDateString() === now.toDateString();
  return sameDay
    ? at.toLocaleTimeString(undefined, { timeStyle: 'medium' })
    : at.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

export function describeEntry(entry: AuditEntry, now: Date = new Date()): EntryView {
  const when = formatWhen(entry.ts, now);
  const base = { when, tone: 'neutral' as EntryView['tone'] };
  switch (entry.type) {
    case 'task':
      return {
        ...base,
        what: entry.note === 'ended' ? `Task ended (${entry.outcome ?? 'ok'})` : 'Task started',
        detail: join(entry.summary, entry.actor === undefined ? undefined : `by ${entry.actor}`),
        tone: entry.outcome === 'failed' ? 'danger' : 'neutral',
      };
    case 'decision': {
      const verdict =
        entry.verdict === 'allow' ? 'allowed' : entry.verdict === 'ask' ? 'asked you' : 'refused';
      return {
        ...base,
        what: `Guardian ${verdict}: ${kindLabel(entry.kind)}`,
        detail: join(entry.summary, reason(entry.code), entry.note),
        tone: entry.verdict === 'deny' ? 'danger' : entry.verdict === 'ask' ? 'warning' : 'success',
      };
    }
    case 'approval':
      return {
        ...base,
        what:
          entry.outcome === 'approved'
            ? `You allowed: ${kindLabel(entry.kind)}`
            : entry.outcome === 'declined'
              ? `You declined: ${kindLabel(entry.kind)}`
              : entry.outcome === 'expired'
                ? `No answer in time: ${kindLabel(entry.kind)}`
                : `Question withdrawn: ${kindLabel(entry.kind)}`,
        detail: '',
        tone: entry.outcome === 'approved' ? 'success' : 'warning',
      };
    case 'result':
      return {
        ...base,
        what: `${kindLabel(entry.kind)}: ${entry.outcome ?? 'done'}`,
        detail: join(
          entry.durationMs === undefined ? undefined : `${entry.durationMs} ms.`,
          entry.note,
        ),
        tone:
          entry.outcome === 'ok' ? 'success' : entry.outcome === 'failed' ? 'danger' : 'warning',
      };
    case 'stop':
      return {
        ...base,
        what: `Emergency stop (${entry.actor ?? 'unknown'})`,
        detail: join(
          entry.note,
          entry.durationMs === undefined ? undefined : `${entry.durationMs} ms.`,
        ),
        tone: 'warning',
      };
    case 'settings':
      return { ...base, what: 'Guardian settings changed', detail: entry.note ?? '' };
    case 'private':
      return { ...base, what: entry.note ?? 'Private session changed', detail: '' };
    case 'taint':
      return {
        ...base,
        what: 'Untrusted content was flagged',
        detail: entry.note ?? '',
        tone: 'warning',
      };
    case 'system':
      return { ...base, what: entry.note ?? 'System', detail: '' };
  }
}
