/** What changed in the Guardian settings, as one line for the audit log. */
import { failureForLog } from '@shared/failure';
import type { AuditRecord } from '@shared/guardian/audit';
import {
  ACCESS_STRICTNESS,
  normalizeAppName,
  type AppAccess,
  type AppRule,
  type GuardianSettings,
} from '@shared/guardian/policy';
import type { Logger } from '@shared/logger';
import { forTheName } from './record';

const ACCESS_FIELDS = [
  ['screenAccess', 'screen access'],
  ['clipboardAccess', 'clipboard access'],
  ['fileAccess', 'file access'],
  ['diagnosticsAccess', 'diagnostics access'],
] as const;

function ruleKey(rule: AppRule): string {
  const app = normalizeAppName(rule.app);
  return rule.title ? `${app} (title "${rule.title}")` : app;
}

/** What a rule is called for the record: the program name and the window title are what the user typed, so each is kept as the audit log keeps any words of a person. */
function shownName(rule: AppRule): string {
  const app = forTheName(normalizeAppName(rule.app));
  return rule.title ? `${app} (title "${forTheName(rule.title)}")` : app;
}

/**
 * The access that applies for each program (and window title): the strictest of the rules that name it, as the policy
 * takes it when it meets more than one. A change is a change of that, and not of whichever rule was written last.
 */
function effectiveAccess(
  rules: readonly AppRule[],
): Map<string, { access: AppAccess; shown: string }> {
  const found = new Map<string, { access: AppAccess; shown: string }>();
  for (const rule of rules) {
    const key = ruleKey(rule);
    const have = found.get(key);
    if (have === undefined || ACCESS_STRICTNESS[rule.access] > ACCESS_STRICTNESS[have.access]) {
      found.set(key, { access: rule.access, shown: shownName(rule) });
    }
  }
  return found;
}

function describeRules(previous: readonly AppRule[], next: readonly AppRule[]): string | null {
  const before = effectiveAccess(previous);
  const after = effectiveAccess(next);
  const changes: string[] = [];
  for (const [key, { access, shown }] of after) {
    const was = before.get(key)?.access;
    if (was === undefined) changes.push(`+${shown} ${access}`);
    else if (was !== access) changes.push(`${shown} ${was} -> ${access}`);
  }
  for (const [key, { shown }] of before) if (!after.has(key)) changes.push(`-${shown}`);
  return changes.length === 0 ? null : `app rules ${changes.join(', ')}`;
}

/** Null when nothing changed. Apart from program names and window titles, only the fixed words of the settings. */
export function describeGuardianChange(
  previous: GuardianSettings,
  next: GuardianSettings,
): string | null {
  const parts: string[] = [];
  if (previous.autonomy !== next.autonomy) {
    parts.push(`autonomy ${previous.autonomy} -> ${next.autonomy}`);
  }
  if (previous.readOnly !== next.readOnly) parts.push(`read-only ${next.readOnly ? 'on' : 'off'}`);
  if (previous.hideSecrets !== next.hideSecrets) {
    parts.push(`hide secrets ${next.hideSecrets ? 'on' : 'off'}`);
  }
  if (previous.coverInCaptures !== next.coverInCaptures) {
    parts.push(`black out sensitive programs ${next.coverInCaptures ? 'on' : 'off'}`);
  }
  for (const [field, label] of ACCESS_FIELDS) {
    if (previous[field] !== next[field])
      parts.push(`${label} ${previous[field]} -> ${next[field]}`);
  }
  const rules = describeRules(previous.appRules, next.appRules);
  if (rules !== null) parts.push(rules);
  return parts.length === 0 ? null : parts.join('; ');
}

/** What the settings store offers: a way to hear about every change, with the old and the new values. */
export interface GuardianSettingsSource {
  onChange(
    listener: (
      next: { guardian: GuardianSettings; voice: { microphoneAllowed: boolean } },
      previous: { guardian: GuardianSettings; voice: { microphoneAllowed: boolean } },
    ) => void,
  ): () => void;
}

export interface SettingsAuditDeps {
  settings: GuardianSettingsSource;
  audit: () => { append(record: AuditRecord): unknown };
  logger: Logger;
}

/**
 * Puts every change of the Guardian settings, and of the permission for the microphone, on record (who changed what), so that loosening a rule
 * leaves a trace. A log that cannot be written is reported, and never blocks the change itself.
 */
export function auditGuardianSettings(deps: SettingsAuditDeps): () => void {
  return deps.settings.onChange((next, previous) => {
    const microphone =
      previous.voice.microphoneAllowed === next.voice.microphoneAllowed
        ? null
        : `microphone ${next.voice.microphoneAllowed ? 'allowed' : 'off'}`;
    const note = [describeGuardianChange(previous.guardian, next.guardian), microphone]
      .filter((part) => part !== null)
      .join('; ');
    if (note === '') return;
    try {
      deps.audit().append({ type: 'settings', actor: 'settings', note });
    } catch (error) {
      deps.logger.error(
        'A change of the Guardian settings could not be written to the audit log',
        failureForLog(error),
      );
    }
  });
}
