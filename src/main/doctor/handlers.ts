/**
 * The health view of Settings > Doctor (UX-14, DO-01): the figures that it reads while it is open, and one check when the user asks. Both are refused while the doctor is off, and while
 * Guardian is set to Never for what runs on this PC. With Ask, the user opening the page and clicking is the yes: no task and no model takes part, and nothing is offered or changed.
 */
import { describeGap, headlineOf } from '@shared/hive/doctor/describe';
import type {
  DoctorMemoryView,
  HealthCheck,
  HealthRefusal,
  LiveHealth,
} from '@shared/hive/doctor/health';
import { helpedFixes, remembered, type DoctorHistory } from '@shared/hive/doctor/history';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { Logger } from '@shared/logger';
import { failureForLog } from '@shared/failure';
import { pruneExpired } from '../hive/doctor/recurrence';
import type { DiagnoseResult } from '../hive/doctor/service';
import type { SealedStore } from '../hive/extras/sealed/store';
import type { IpcRouter } from '../ipc/router';
import type { TrendStore } from './trendStore';

export interface DoctorHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  enabled: () => boolean;
  /** Guardian allows looking at what runs on this PC: not when it is set to Never. */
  allowed: () => boolean;
  sample: () => Promise<LiveHealth>;
  look: (signal: AbortSignal) => Promise<DiagnoseResult>;
  /** What the doctor remembers (DO-16); without it there is nothing to show or forget. */
  history?: Pick<SealedStore<DoctorHistory>, 'view' | 'edit' | 'forgetAll' | 'startFresh'>;
  /** The history of how busy this PC is (DO-11): whether its deletion failed, and a new try of it. */
  trends?: Pick<TrendStore, 'failed' | 'forget'>;
  now?: () => number;
  logger: Logger;
}

export interface DoctorHandlers {
  /**
   * What the check under way, or the last one, may hold has been deleted or may no longer be shown (a switch of the doctor turned, a private session began or ended): neither the page
   * that asked for it nor one that asks later is given anything of it. A check goes on when its page is left or its window closed.
   */
  letGo(): void;
}

export function registerDoctorHandlers(deps: DoctorHandlerDeps): DoctorHandlers {
  const { router, enabled, allowed, sample, look, logger } = deps;
  const clock = deps.now ?? Date.now;
  let running: { result: Promise<HealthCheck>; letGo: boolean } | null = null;
  // The last check, for a page that is opened again after it ended: kept no longer than a task keeps what it found.
  let last: { result: HealthCheck; until: number; drop: NodeJS.Timeout } | null = null;
  const forget = (): void => {
    if (last !== null) clearTimeout(last.drop);
    last = null;
  };
  const keep = (result: HealthCheck): void => {
    forget();
    // The page drops what it shows at the same time (c-ui 000740 F1).
    const until = (result.ok ? result.takenAt : clock()) + THRESHOLDS.offerMs;
    last = { result, until, drop: setTimeout(forget, until - clock()).unref() };
  };
  const letGo = (): void => {
    if (running !== null) running.letGo = true;
    forget();
  };

  const refusal = (): HealthRefusal | null => {
    if (!enabled()) return 'off';
    return allowed() ? null : 'not-allowed';
  };

  router.handle('doctor:live', async () => {
    const reason = refusal();
    if (reason !== null) return { ok: false, reason };
    try {
      const health = await sample();
      // Switched off or set to Never while it was read: nothing of it is shown (c-adv 100525 F7).
      const after = refusal();
      return after === null ? { ok: true, health } : { ok: false, reason: after };
    } catch (error) {
      logger.warn('The figures of this PC could not be read', failureForLog(error));
      return { ok: false, reason: 'failed' };
    }
  });

  const check = async (): Promise<HealthCheck> => {
    try {
      const result = await look(new AbortController().signal);
      // The PC check never answers "internet-off": it asks nothing of the internet.
      if (!result.ok) {
        return { ok: false, reason: result.reason === 'internet-off' ? 'failed' : result.reason };
      }
      // Set to Never while the check ran: nothing of it is shown.
      const after = refusal();
      return after === null ? healthCheckOf(result.diagnosis) : { ok: false, reason: after };
    } catch (error) {
      logger.warn('The health check failed', failureForLog(error));
      return { ok: false, reason: 'failed' };
    }
  };

  router.handle('doctor:check', async (): Promise<HealthCheck> => {
    const reason = refusal();
    if (reason !== null) return { ok: false, reason };
    if (running !== null) return { ok: false, reason: 'busy' };
    const mine = { result: check(), letGo: false };
    running = mine;
    try {
      const result = await mine.result;
      // What was let go of while it was read is not told to the one who asked for it either (c-sec 003626 F1).
      if (mine.letGo) return { ok: false, reason: 'stopped' };
      keep(result);
      return result;
    } finally {
      running = null;
    }
  });

  router.handle('doctor:checkUnderWay', () => running !== null);

  router.handle('doctor:pendingCheck', async () => {
    const mine = running;
    // c-cor 192159 F1: what was found with something that is deleted or hidden now is not told to one who asks later.
    if (mine !== null) {
      const result = await mine.result;
      return mine.letGo || refusal() !== null ? null : result;
    }
    if (last !== null && clock() >= last.until) forget();
    return last === null || refusal() !== null ? null : last.result;
  });

  router.handle('doctor:memory', async () => {
    const now = (deps.now ?? Date.now)();
    // What is over is taken out of the file before it is shown, so that the page and the file say the same.
    if (deps.history !== undefined) await pruneExpired(deps.history, now);
    return memoryView(deps.history, now);
  });

  router.handle('doctor:forgetMemory', async () => {
    const history = deps.history;
    if (history === undefined) return { ok: true };
    letGo();
    // A file that cannot be opened is removed (createDoctorFiles puts no copy aside); anything else is emptied.
    const { state } = history.view();
    const done =
      state === 'locked' || state === 'damaged' ? history.startFresh() : history.forgetAll();
    return { ok: (await done).ok };
  });

  router.handle('doctor:history', () => ({ left: deps.trends?.failed() === true }));

  router.handle('doctor:removeHistory', async () => {
    const trends = deps.trends;
    // Only a deletion that failed is tried again: a history that is in use is deleted by its switch.
    if (trends === undefined || !trends.failed()) return { ok: true };
    return { ok: await trends.forget() };
  });

  return { letGo };
}

function memoryView(history: DoctorHandlerDeps['history'], now: number): DoctorMemoryView {
  const nothing = { problems: [], helped: [] };
  if (history === undefined) return { state: 'off', ...nothing };
  const view = history.view();
  if (view.private) return { state: 'private', ...nothing };
  if (view.state !== 'ready' && view.state !== 'absent') {
    return { state: 'unreadable', ...nothing };
  }
  // What is kept is shown while the switch is off too, so that it can be forgotten.
  return {
    state: view.enabled ? 'ready' : 'off',
    problems: remembered(view.value, now),
    helped: helpedFixes(view.value, now),
  };
}

type Found = Extract<DiagnoseResult, { ok: true }>['diagnosis'];

function healthCheckOf(diagnosis: Found): HealthCheck {
  return {
    ok: true,
    takenAt: diagnosis.takenAt,
    headline: headlineOf(diagnosis, 'pc'),
    findings: diagnosis.findings.map(({ severity, title, summary }) => ({
      severity,
      title,
      summary,
    })),
    figures: diagnosis.evidence.map(({ label, value }) => ({ label, value })),
    unread: diagnosis.gaps.map(describeGap),
  };
}
