/**
 * Guardian's answer about a paste that the user asked for into a window (TO-18): the rules for apps, read-only mode and what the window is (a sign-in, a payment) are held to as for a step of a task. The permission
 * to use the clipboard and the autonomy level are about what Beekeeper does by itself, so they are not asked: the user asked for this one, and says yes to a question that shows it.
 */
import type { GuardianSettings } from '@shared/guardian/policy';
import { decide } from '../../../guardian/policy';
import type { ProbedWindow } from '../../drive/windows';
import type { PasteVerdict } from './transfer';

export interface PasteRulesDeps {
  guardian: () => GuardianSettings;
  /** The programs that a rule's name stands for ("Google Chrome": chrome). */
  programsOf?: (app: string) => readonly string[];
}

export function pasteRules(deps: PasteRulesDeps): (window: ProbedWindow) => PasteVerdict {
  return (window) => {
    const decision = decide(
      {
        kind: 'clipboard.paste',
        target: {
          ...(window.app === null ? {} : { app: window.app }),
          // An empty caption is also what one that cannot be read gives: it is not known, so a rule for a title holds.
          ...(window.title === '' ? {} : { title: window.title.slice(0, 300) }),
          ...(window.titleCut === true || window.title.length > 300 ? { titleCut: true } : {}),
          own: window.own,
        },
      },
      {
        settings: { ...deps.guardian(), clipboardAccess: 'allow', autonomy: 'ask' },
        ...(deps.programsOf === undefined ? {} : { programsOf: deps.programsOf }),
      },
    );
    return decision.verdict === 'deny'
      ? { allowed: false, message: decision.message }
      : { allowed: true, warnings: decision.warnings };
  };
}
