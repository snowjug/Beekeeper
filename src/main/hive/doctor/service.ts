/**
 * The PC doctor, under every way in to it (the tools of the Queen, the command, the page of the health dashboard): it reads the PC through its ports, judges what it
 * read by rules that cite their evidence, offers fixes as transactions, carries one out under the stop when it is asked to and measures again whether it helped.
 * Nothing here knows who asks. What a caller adds is its own business: the Queen's tools ask Guardian before they ask the doctor to apply, and the page does the same
 * through a task of its own.
 */
import { failureForLog } from '@shared/failure';
import { EvidenceBook } from '@shared/hive/doctor/evidence';
import { severityRank, type Diagnosis, type Finding } from '@shared/hive/doctor/findings';
import type {
  ApplyRefusal,
  ProgramTarget,
  ProposalDraft,
  ProposalStatus,
  ProposalView,
  StartupTarget,
} from '@shared/hive/doctor/fixes';
import {
  metricOf,
  type EventsReading,
  type Gap,
  type GapPart,
  type HealthReading,
  type NetworkReading,
  type Reading,
  type StartupReading,
} from '@shared/hive/doctor/readings';
import type { ServiceTopic } from '@shared/hive/doctor/services';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { trendsOf } from '@shared/hive/doctor/trends';
import {
  judge,
  type AppliedFix,
  type Completion,
  type VerifyResult,
} from '@shared/hive/doctor/verify';
import type { Logger } from '@shared/logger';
import { activityRules } from './activity';
import { analyze, type RuleOutput } from './analyze';
import { analyzeEvents } from './eventlog';
import { analyzeNetwork } from './network';
import type {
  CloseOutcome,
  DoctorCollectors,
  FixPorts,
  ProgramPolicy,
  StartupOffRequest,
  StartupOutcome,
  TrendReader,
} from './ports';
import { ProposalBook, viewOf, type OfferGroup, type Proposal, type Scope } from './proposals';
import type { CheckRecord, FixRecord, ReportContent } from './report';
import { ReportLog } from './reportLog';
import { Recurrence, type HistoryStore } from './recurrence';
import { analyzeServices, withCutLog } from './services';
import { analyzeBackground } from './background';
import { analyzeCrashes, withCutCrashes } from './crashes';
import { analyzeStartup } from './startup';
import { trendRules } from './trends';

export interface DoctorServiceDeps {
  collectors: DoctorCollectors;
  fixes: FixPorts;
  policy: ProgramPolicy;
  /** Whether the doctor is switched on, asked at every use. */
  enabled: () => boolean;
  /** Whether the user switched on the internet checks (a ping of the router, the lookup of a Microsoft test name and a small page of it), asked at every use. Off when not given. */
  internetChecks?: () => boolean;
  now: () => number;
  /**
   * Runs something once after a while, and gives the way to call it off: the doctor lets go of what it offered when the time of an offer is over, whether or not anybody asks
   * about it since (a task that is paused asks nothing). Not given: nothing is scheduled, and what is held is let go when it is asked about, when a newer reading is made, when its
   * scope ends and when the doctor is switched off.
   */
  later?: (milliseconds: number, run: () => void) => () => void;
  /** Waits; a stop ends the wait and rejects with the reason of the stop. */
  sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  newId: () => string;
  logger: Logger;
  /** Where what the doctor remembers of the tasks is kept (DO-16); without it nothing is remembered. Its own switch and the private session are asked by it. */
  history?: HistoryStore;
  /** The history of how busy this PC is (DO-11), read when a check of the PC is told; without it no trend is told. */
  trends?: TrendReader;
}

/** Why a check was not made or was not done: the doctor is off, the internet checks are off, or something stopped it. */
export type DiagnoseResult =
  { ok: true; diagnosis: Diagnosis } | { ok: false; reason: 'off' | 'stopped' | 'internet-off' };

export type ApplyResult =
  { ok: true; fix: AppliedFix } | { ok: false; refusal: ApplyRefusal; status?: ProposalStatus };

export interface ApplyContext {
  /** The signal of the work that applies: the stop ends it. */
  signal: AbortSignal;
  /** Whether nothing of the request may be kept now (it is private, or a private session is on). A fix that helped is remembered only when this is given and says no. */
  isPrivate?: () => boolean;
  /**
   * The last word before anything is changed: false says that what was allowed does not hold any more (read-only mode was switched on while the user was asked),
   * and nothing is done. Asked once the offer is reserved and as the last thing before the port is called.
   */
  lastWord?: () => Promise<boolean>;
  /**
   * For the helper that carries the fix out, which goes on after the last word in a program that is not Beekeeper (PowerShell starts, compiles what it needs and only then
   * closes): asked as the helper begins, it gives the signal to run it with, which read-only mode also ends, as a stop ends it, if it is switched on while the helper is under
   * way; the fix counts as begun. A caller that has none does not hold the helper to the mode. What a helper that was ended in the middle did is not known, and is told so.
   */
  hold?: (signal: AbortSignal) => HeldFix;
}

/** What a hold gives: the signal that the work is done with, and the letting go of it when the work is over, one way or the other. */
export interface HeldFix {
  signal: AbortSignal;
  release(): void;
}

export interface DoctorService {
  /** Reads the PC and judges it. The offers of the scope are replaced by those of this reading. */
  diagnose(scope: Scope, signal: AbortSignal): Promise<DiagnoseResult>;
  /** The same readings and rules for the health view of the settings (UX-14): nothing is offered and no offer of a task is touched. */
  look(signal: AbortSignal): Promise<DiagnoseResult>;
  /**
   * Reads how the PC is connected and judges that. Nothing is offered, because nothing of the network is changed by the doctor, and the offers of any scope are left as
   * they are: a check of the network does not take back a fix that a check of the PC offered. It never makes the internet checks, whatever the switch says: it reads what
   * Windows already knows, and sends nothing to anyone.
   */
  diagnoseNetwork(signal: AbortSignal): Promise<DiagnoseResult>;
  /**
   * The same, and the internet checks too (the router is asked to answer, the name of a Microsoft test address is looked up and a small page of it is fetched): only while the
   * user has them switched on, and `internet-off` is said when they are not, with nothing read and nothing asked. The doctor being off is said first.
   */
  diagnoseInternet(signal: AbortSignal): Promise<DiagnoseResult>;
  /**
   * Reads what the System log of Windows holds of the pairs that the doctor watches, for the last days, and judges that. The log is the past, and evidence and no proof: what it
   * finds is told as what Windows recorded and never as what is wrong now. Nothing is offered, because nothing of the log or of what it is about is changed by the doctor, and the
   * offers of any scope are left as they are. Nothing is sent to anyone.
   */
  diagnoseEvents(signal: AbortSignal): Promise<DiagnoseResult>;
  /**
   * Reads the services of Windows that the doctor knows (a closed table: running or not, how each is set to start, which of the others it needs, and what the Service Control Manager wrote of
   * them in the System log for the last days) and judges that, for one part of Windows or all of them. The log is the past, and evidence and no proof. Nothing is offered, because the doctor
   * starts, stops and changes no service, and the offers of any scope are left as they are. Nothing is sent to anyone, and a service that is not in the table is not read.
   */
  diagnoseServices(topic: ServiceTopic | 'all', signal: AbortSignal): Promise<DiagnoseResult>;
  /**
   * Reads what the Application log holds of the programs that crashed or stopped responding in the last days and judges that. The log is the past, and evidence and no proof. Nothing is
   * offered, because the doctor changes no program, and the offers of any scope are left as they are. Nothing is sent to anyone.
   */
  diagnoseCrashes(signal: AbortSignal): Promise<DiagnoseResult>;
  /** The programs without a window that load the PC or run from a Temp or Downloads folder (DO-07): no offers. */
  diagnoseBackground(signal: AbortSignal): Promise<DiagnoseResult>;
  /**
   * Reads what starts when the user signs in (the startup lists and the Startup folders) and judges that. For an entry of the user's own list that is on and starts a program of the
   * closed table of programs that are optional, an offer is made to turn it off (the one fix of this kind, for the identity that the reading made of the entry), in a group of its own:
   * a newer check of this kind takes back what the earlier one offered and does not offer again (an entry that is the same keeps its offer and its id), and the offers that a check of the PC
   * made stand. Nothing else is changed, and nothing is sent. A source that
   * could not be read is told as one and never as empty.
   */
  diagnoseStartup(scope: Scope, signal: AbortSignal): Promise<DiagnoseResult>;
  /** The user switched the internet checks off: the ones under way end, and nothing that they bring back is told. Returns how many were ended. A check of the network that is not one of them goes on. */
  stopInternet(): number;
  /** The offer of this id in this scope, and where it stands. */
  proposal(scope: Scope, id: string): { proposal: Proposal; status: ProposalStatus } | undefined;
  /** The offers of the scope that stand. */
  offered(scope: Scope): ProposalView[];
  /** Takes the offer up, carries it out under the signal and measures again. One fix at a time, in the whole program. */
  apply(scope: Scope, id: string, context: ApplyContext): Promise<ApplyResult>;
  /** The scope is over (a task ended): what its checks found is remembered (DO-16, unless it was private) and what it offered is let go. */
  forget(scope: Scope): void;
  /** Keeps the newest of a check of the request, for a report that the user may save: as long as what is found is kept, and not at all while the doctor is off. */
  noteCheck(scope: Scope, record: CheckRecord): void;
  /** Keeps what was told of a fix that was carried out, for the same report. */
  noteFix(scope: Scope, record: FixRecord): void;
  /** What is kept of the request for a report: nothing when the doctor is off. A check whose memory was forgotten since is kept without it. */
  reportOf(scope: Scope): ReportContent;
  /** The content of a report of the request as it is now, and whether it may still be written: the doctor as it was, nothing in it over, none of its memory forgotten. */
  snapshotOf(scope: Scope): { content: ReportContent; stands: () => boolean };
  /** As `forgetting`, for a step that tells a check: what it told out of memory (DO-11, DO-16) is forgotten once that memory is. Asked for at the plan of the step. */
  forgettingFor(scope: Scope): () => () => boolean;
  /** A check as a request is told it: with what kept happening (`trends`) and what earlier checks found said in it, and whether that memory was forgotten since. */
  withMemory(
    found: Diagnosis,
    trends: boolean,
    secret: boolean,
  ): { diagnosis: Diagnosis; changed?: () => boolean };
  /** How a step of a request was said to be private: kept until the request is forgotten, and any of them is enough. */
  notePrivacy(scope: Scope, isPrivate: () => boolean): void;
  /** A private session began: every request that the doctor knows of is private for the doctor from then on, whatever the Queen says of its task (security gate 2026-12-22). */
  privateBegan(): void;
  /** Whether a step of the request was said to be private, or a private session began since the doctor knew of it: asked again each time (also after the request is forgotten). */
  privacyOf(scope: Scope): () => boolean;
  /** The diagnosis of a check of the PC with what kept happening over time (DO-11), read only when the request is not private. */
  withTrends(diagnosis: Diagnosis, secret: boolean): Diagnosis;
  /** The diagnosis with what earlier checks found said in it (DO-16): as it is in private, or while nothing is remembered. */
  recall(diagnosis: Diagnosis, secret: boolean): Diagnosis;
  /** What a check of the request found, for what is remembered when the request is over. */
  noteSeen(scope: Scope, diagnosis: Diagnosis, isPrivate: () => boolean): void;
  /** What the doctor is doing ends: reads, waits, the work of a fix. What was offered stays, and is asked about again when it is taken up. Returns how many things were ended. */
  cancelAll(): number;
  /** The doctor was switched off: all of that, and every offer is voided, so that nothing that was offered before can be taken up after. */
  disable(): void;
  /** Guardian says Never for what runs on this PC: as `disable`, so that nothing that was read reaches a model. */
  revoke(): void;
  /** A fix is under way. */
  busy(): boolean;
  /**
   * For what a check found, made when it has found it: what it gives says, when asked, whether that is to be forgotten now (half an hour after it was found, and when the doctor is switched
   * off), so that whoever was told of it and still holds it, a task that goes on, does not give it to a model again.
   */
  readonly forgetting: () => () => boolean;
}

interface Activity {
  controller: AbortController;
  generation: number;
  /** What it is, for the ones that the switch of the internet checks ends. */
  kind: 'internet' | 'other';
  release(): void;
}

export function createDoctorService(deps: DoctorServiceDeps): DoctorService {
  const book = new ProposalBook({ now: deps.now, lifetimeMs: THRESHOLDS.offerMs });
  const report = new ReportLog({ now: deps.now, lifetimeMs: THRESHOLDS.offerMs });
  const recurrence =
    deps.history === undefined ? undefined : new Recurrence({ store: deps.history, now: deps.now });
  const activities = new Set<Activity>();
  // How each request was said to be private, by the plans of its steps, and whether a private session began while the doctor knew of it: kept until the request is forgotten, since sibling bees share a
  // request and each result asks.
  const privacy = new Map<Scope, { asked: Set<() => boolean>; during: boolean }>();
  // The memory (DO-11, DO-16) that each check of a request was told with, so that what came of it is forgotten once that memory is.
  const fromMemory = new Map<Scope, Array<{ at: number; changed: () => boolean }>>();
  let memories = 0;
  // A switch off, or a stop, ends what is under way; what an activity of an earlier generation brings back after that is dropped.
  let generation = 0;
  // One timer at most, for the end of the first offer that stands: it sweeps what is over and waits again for the next end, if there is one.
  let sweeping: (() => void) | undefined;
  function scheduleSweep(): void {
    if (deps.later === undefined || sweeping !== undefined) return;
    const ends = [book.nextExpiry(), report.nextExpiry()].filter((at) => at !== undefined);
    if (ends.length === 0) return;
    const next = Math.min(...ends);
    sweeping = deps.later(Math.max(0, next - deps.now()) + 1, () => {
      sweeping = undefined;
      book.sweep();
      report.sweep();
      scheduleSweep();
    });
  }

  function begin(signal: AbortSignal, kind: Activity['kind'] = 'other'): Activity {
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(signal.reason);
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
    const activity: Activity = {
      controller,
      generation,
      kind,
      release: () => {
        signal.removeEventListener('abort', onAbort);
        activities.delete(activity);
      },
    };
    activities.add(activity);
    return activity;
  }

  const over = (activity: Activity): boolean =>
    activity.controller.signal.aborted || activity.generation !== generation;

  /** The internet checks are on: asked at every use, and off when the caller did not say. */
  const internetOn = (): boolean => deps.internetChecks?.() === true;

  /** A reader never throws what the PC said; one that does anyway is a gap, and what it said is not repeated. */
  async function read<T>(
    part: GapPart,
    reader: (signal: AbortSignal) => Promise<Reading<T>>,
    signal: AbortSignal,
  ): Promise<Reading<T>> {
    try {
      return await reader(signal);
    } catch (error) {
      if (signal.aborted) return { status: 'gap', gap: { part, code: 'stopped' } };
      deps.logger.warn(`The doctor could not read ${part}`, failureForLog(error));
      return { status: 'gap', gap: { part, code: 'failed' } };
    }
  }

  /**
   * The findings of a check with the offers that they lead to. Two findings can offer the same thing (closing the same program): it is offered once, and both findings name it. What the
   * group of the check offered before, and nobody took up, is taken back, and the offers of the other group stand. The findings are told most serious first.
   */
  function withOffers(
    scope: Scope,
    group: OfferGroup,
    outputs: readonly RuleOutput[],
  ): { findings: Finding[]; offers: Proposal[] } {
    const drafts: ProposalDraft[] = [];
    const draftOf = new Map<string, number>();
    const owned: number[][] = outputs.map(() => []);
    outputs.forEach((output, index) => {
      for (const draft of output.drafts) {
        const key = `${draft.kind}:${draft.target.kind}:${draft.target.name}`;
        let at = draftOf.get(key);
        if (at === undefined) {
          at = drafts.length;
          draftOf.set(key, at);
          drafts.push(draft);
        }
        owned[index]?.push(at);
      }
    });
    const offers = book.offer(scope, drafts, group);
    scheduleSweep();

    const findings: Finding[] = outputs.map((output, index) => ({
      ...output.finding,
      fixes: [...new Set((owned[index] ?? []).flatMap((at) => offers[at]?.id ?? []))],
    }));
    findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
    return { findings, offers };
  }

  /** The findings of a check with no offer, most serious first: for a look that nobody can take a fix up from. */
  function withoutOffers(outputs: readonly RuleOutput[]): {
    findings: Finding[];
    offers: Proposal[];
  } {
    const findings: Finding[] = outputs.map((output) => ({ ...output.finding, fixes: [] }));
    findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
    return { findings, offers: [] };
  }

  const diagnose = (scope: Scope, signal: AbortSignal): Promise<DiagnoseResult> =>
    checkPc(signal, (outputs) => withOffers(scope, 'pc', outputs));

  /** A look for the health view: nothing is offered, and what kept happening and what earlier checks found is said as it is to a task (the stores say nothing in a private session). */
  async function look(signal: AbortSignal): Promise<DiagnoseResult> {
    const found = await checkPc(signal, withoutOffers);
    if (!found.ok) return found;
    const diagnosis = withTrends(found.diagnosis, false);
    return {
      ...found,
      diagnosis: recurrence === undefined ? diagnosis : recurrence.recall(diagnosis, false),
    };
  }

  /** The diagnosis of a check of the PC with what kept happening over time (DO-11), or as it is when nothing of the history may be read. */
  function withTrends(diagnosis: Diagnosis, secret: boolean): Diagnosis {
    // The privacy of the request is asked before the history is read at all.
    if (secret || !deps.enabled()) return diagnosis;
    const history = deps.trends?.read() ?? null;
    if (history === null) return diagnosis;
    const book = new EvidenceBook();
    const outputs = trendRules(trendsOf(history, deps.now()), deps.now(), book);
    if (outputs.length === 0) return diagnosis;
    const findings = [...diagnosis.findings, ...withoutOffers(outputs).findings];
    findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
    return { ...diagnosis, findings, evidence: [...diagnosis.evidence, ...book.records()] };
  }

  async function checkPc(
    signal: AbortSignal,
    judged: (outputs: readonly RuleOutput[]) => { findings: Finding[]; offers: Proposal[] },
  ): Promise<DiagnoseResult> {
    if (!deps.enabled()) return { ok: false, reason: 'off' };
    const activity = begin(signal);
    try {
      const { signal: own } = activity.controller;
      // One after the other: what is measured is the PC, and not the readers that are measuring it at the same time.
      const health = await read('health', (s) => deps.collectors.health(s), own);
      const programs = await read('programs', (s) => deps.collectors.programs(s), own);
      // How busy the drives and the graphics processor are (DO-02), in a helper of its own: what it cannot read costs nothing else.
      const moment = await read('activity', (s) => deps.collectors.activity(s), own);
      if (over(activity) || !deps.enabled()) {
        return { ok: false, reason: deps.enabled() ? 'stopped' : 'off' };
      }
      const gaps: Gap[] = [];
      if (health.status === 'gap') gaps.push(health.gap);
      else gaps.push(...health.data.gaps);
      if (programs.status === 'gap') gaps.push(programs.gap);
      else gaps.push(...programs.data.gaps);
      if (moment.status === 'gap') gaps.push(moment.gap);
      else gaps.push(...moment.data.gaps);

      const evidence = new EvidenceBook();
      const outputs = [
        ...analyze({
          health: health.status === 'ok' ? health.data : null,
          programs: programs.status === 'ok' ? programs.data : null,
          policy: deps.policy,
          book: evidence,
        }),
        ...activityRules(moment.status === 'ok' ? moment.data : null, evidence),
      ];
      const { findings, offers } = judged(outputs);

      const at = Math.max(
        health.status === 'ok' ? health.data.at : 0,
        programs.status === 'ok' ? programs.data.at : 0,
      );
      return {
        ok: true,
        diagnosis: {
          id: deps.newId(),
          takenAt: at > 0 ? at : deps.now(),
          findings,
          evidence: evidence.records(),
          proposals: offers.map((offer) => viewOf(offer, 'offered')),
          gaps,
        },
      };
    } finally {
      activity.release();
    }
  }

  /**
   * What a reading of the network comes to: the findings of its rules, with no offer (nothing of the network is changed by the doctor, and the offers that stand are not
   * touched). A reading that was not made by a check of the internet is judged without what it says of the internet: such a check was not asked for it, and what it
   * found is not believed.
   */
  function networkDiagnosis(reading: Reading<NetworkReading>, withProbes: boolean): Diagnosis {
    const gaps: Gap[] = reading.status === 'gap' ? [reading.gap] : [...reading.data.gaps];
    const evidence = new EvidenceBook();
    const outputs = analyzeNetwork({
      network:
        reading.status === 'ok'
          ? { ...reading.data, probes: withProbes ? reading.data.probes : null }
          : null,
      book: evidence,
    });
    const findings: Finding[] = outputs.map((output) => ({ ...output.finding, fixes: [] }));
    findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
    const at = reading.status === 'ok' ? reading.data.at : 0;
    return {
      id: deps.newId(),
      takenAt: at > 0 ? at : deps.now(),
      findings,
      evidence: evidence.records(),
      proposals: [],
      gaps,
    };
  }

  async function diagnoseNetwork(signal: AbortSignal): Promise<DiagnoseResult> {
    if (!deps.enabled()) return { ok: false, reason: 'off' };
    const activity = begin(signal);
    try {
      const reading = await read(
        'network',
        (s) => deps.collectors.network(s, { probes: false }),
        activity.controller.signal,
      );
      if (over(activity) || !deps.enabled()) {
        return { ok: false, reason: deps.enabled() ? 'stopped' : 'off' };
      }
      return { ok: true, diagnosis: networkDiagnosis(reading, false) };
    } finally {
      activity.release();
    }
  }

  async function diagnoseInternet(signal: AbortSignal): Promise<DiagnoseResult> {
    if (!deps.enabled()) return { ok: false, reason: 'off' };
    if (!internetOn()) return { ok: false, reason: 'internet-off' };
    const activity = begin(signal, 'internet');
    try {
      const reading = await read(
        'network',
        (s) => deps.collectors.network(s, { probes: true }),
        activity.controller.signal,
      );
      // Whatever ended it, nothing that it brings back is told once the doctor or the internet checks are off.
      if (!deps.enabled()) return { ok: false, reason: 'off' };
      if (!internetOn()) return { ok: false, reason: 'internet-off' };
      if (over(activity)) return { ok: false, reason: 'stopped' };
      return { ok: true, diagnosis: networkDiagnosis(reading, true) };
    } finally {
      activity.release();
    }
  }

  /**
   * What a reading that is advised on comes to: the findings of its rules, most serious first. When the check is for a scope that may take offers up (`on`), the offers that its rules make
   * are made in its group (and the ones of the group that it made before are taken back, even when it makes none); otherwise none is made and the offers that stand are not touched. A gap,
   * or a part that could not be read, is told as one and is never a quiet list.
   */
  function adviceDiagnosis<T extends { at: number; gaps: readonly Gap[] }>(
    reading: Reading<T>,
    rules: (data: T | null, book: EvidenceBook) => RuleOutput[],
    on?: { scope: Scope; group: OfferGroup },
  ): Diagnosis {
    const gaps: Gap[] = reading.status === 'gap' ? [reading.gap] : [...reading.data.gaps];
    const evidence = new EvidenceBook();
    const outputs = rules(reading.status === 'ok' ? reading.data : null, evidence);
    let findings: Finding[];
    let offers: Proposal[] = [];
    if (on === undefined) {
      findings = outputs.map((output) => ({ ...output.finding, fixes: [] }));
      findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
    } else {
      ({ findings, offers } = withOffers(on.scope, on.group, outputs));
    }
    const at = reading.status === 'ok' ? reading.data.at : 0;
    return {
      id: deps.newId(),
      takenAt: at > 0 ? at : deps.now(),
      findings,
      evidence: evidence.records(),
      proposals: offers.map((offer) => viewOf(offer, 'offered')),
      gaps,
    };
  }

  /** What a reading of the System log comes to: a log that could not be read is a gap, and never a quiet log. */
  const eventsDiagnosis = (reading: Reading<EventsReading>): Diagnosis =>
    adviceDiagnosis(reading, (events, book) => analyzeEvents({ events, book }));

  async function diagnoseEvents(signal: AbortSignal): Promise<DiagnoseResult> {
    if (!deps.enabled()) return { ok: false, reason: 'off' };
    const activity = begin(signal);
    try {
      const reading = await read(
        'system-log',
        (s) => deps.collectors.events(s),
        activity.controller.signal,
      );
      if (over(activity) || !deps.enabled()) {
        return { ok: false, reason: deps.enabled() ? 'stopped' : 'off' };
      }
      return { ok: true, diagnosis: eventsDiagnosis(reading) };
    } finally {
      activity.release();
    }
  }

  async function diagnoseServices(
    topic: ServiceTopic | 'all',
    signal: AbortSignal,
  ): Promise<DiagnoseResult> {
    if (!deps.enabled()) return { ok: false, reason: 'off' };
    const activity = begin(signal);
    try {
      const reading = await read(
        'services',
        (s) => deps.collectors.services(s),
        activity.controller.signal,
      );
      if (over(activity) || !deps.enabled()) {
        return { ok: false, reason: deps.enabled() ? 'stopped' : 'off' };
      }
      // A reading that could not be made is a gap, and never a quiet list of services.
      return {
        ok: true,
        diagnosis: adviceDiagnosis(
          reading.status === 'ok' ? { ...reading, data: withCutLog(reading.data) } : reading,
          (services, book) => analyzeServices({ services, topic, book }),
        ),
      };
    } finally {
      activity.release();
    }
  }

  async function diagnoseCrashes(signal: AbortSignal): Promise<DiagnoseResult> {
    if (!deps.enabled()) return { ok: false, reason: 'off' };
    const activity = begin(signal);
    try {
      const reading = await read(
        'application-log',
        (s) => deps.collectors.crashes(s),
        activity.controller.signal,
      );
      if (over(activity) || !deps.enabled()) {
        return { ok: false, reason: deps.enabled() ? 'stopped' : 'off' };
      }
      // A log that could not be read, or was read in part, is told as such, and never as a PC where nothing crashed.
      return {
        ok: true,
        diagnosis: adviceDiagnosis(
          reading.status === 'ok' ? { ...reading, data: withCutCrashes(reading.data) } : reading,
          (crashes, book) => analyzeCrashes({ crashes, book }),
        ),
      };
    } finally {
      activity.release();
    }
  }

  async function diagnoseBackground(signal: AbortSignal): Promise<DiagnoseResult> {
    if (!deps.enabled()) return { ok: false, reason: 'off' };
    const activity = begin(signal);
    try {
      const forReaders = activity.controller.signal;
      const [programs, background] = await Promise.all([
        read('programs', (s) => deps.collectors.programs(s, 'windowless'), forReaders),
        read('background', (s) => deps.collectors.background(s), forReaders),
      ]);
      if (over(activity) || !deps.enabled()) {
        return { ok: false, reason: deps.enabled() ? 'stopped' : 'off' };
      }
      // A part that could not be read is told, and never taken for a background with nothing in it.
      const gaps: Gap[] = [programs, background].flatMap((reading) =>
        reading.status === 'gap' ? [reading.gap] : [...reading.data.gaps],
      );
      // Programs whose file Windows did not name, and those past the cap, were not all looked at (c-win 111125 F2, c-adv 120211 F2).
      if (background.status === 'ok' && (background.data.unread > 0 || background.data.cut)) {
        gaps.push({ part: 'background', code: 'partial' });
      }
      const evidence = new EvidenceBook();
      const outputs = analyzeBackground({
        programs: programs.status === 'ok' ? programs.data : null,
        background: background.status === 'ok' ? background.data : null,
        policy: deps.policy,
        book: evidence,
      });
      return {
        ok: true,
        diagnosis: {
          id: deps.newId(),
          takenAt: deps.now(),
          findings: withoutOffers(outputs).findings,
          evidence: evidence.records(),
          proposals: [],
          gaps,
        },
      };
    } finally {
      activity.release();
    }
  }

  /** What a reading of the startup entries comes to: a list that could not be read in full is a gap, and never a list with nothing to suggest. The offers are the scope's, in a group of their own. */
  const startupDiagnosis = (scope: Scope, reading: Reading<StartupReading>): Diagnosis =>
    adviceDiagnosis(reading, (startup, book) => analyzeStartup({ startup, book }), {
      scope,
      group: 'startup',
    });

  async function diagnoseStartup(scope: Scope, signal: AbortSignal): Promise<DiagnoseResult> {
    if (!deps.enabled()) return { ok: false, reason: 'off' };
    const activity = begin(signal);
    try {
      const reading = await read(
        'startup',
        (s) => deps.collectors.startup(s),
        activity.controller.signal,
      );
      if (over(activity) || !deps.enabled()) {
        return { ok: false, reason: deps.enabled() ? 'stopped' : 'off' };
      }
      return { ok: true, diagnosis: startupDiagnosis(scope, reading) };
    } finally {
      activity.release();
    }
  }

  /** The processes that were measured, as the port is asked to close them. */
  function closeRequest(target: ProgramTarget, mode: 'polite' | 'force') {
    return {
      name: target.name,
      members: target.members.map(({ pid, startedAt }) => ({ pid, startedAt })),
      mode,
    } as const;
  }

  /** The entry that was measured, as the port is asked to turn it off: its identity and nothing of what was said of it. */
  const startupRequest = (target: StartupTarget): StartupOffRequest => ({
    source: target.source,
    hexName: target.hexName,
    valueKind: target.valueKind,
    fingerprint: target.fingerprint,
    prior: target.prior,
  });

  async function measureAgain(
    proposal: Proposal,
    signal: AbortSignal,
  ): Promise<HealthReading | null> {
    try {
      await deps.sleep(proposal.expect.settleMs, signal);
      const reading = await deps.collectors.health(signal);
      return reading.status === 'ok' ? reading.data : null;
    } catch (error) {
      if (!signal.aborted)
        deps.logger.warn('The doctor could not measure again', failureForLog(error));
      return null;
    }
  }

  const completionOf = (outcome: CloseOutcome['status']): Completion | null => {
    switch (outcome) {
      case 'closed':
        return 'confirmed';
      case 'not-running':
        return 'already';
      case 'still-running':
        return 'not-confirmed';
      default:
        return null;
    }
  };

  /** What the end of the change of a startup entry comes to: turned off and read back as off; off already; not off when read back; or not known (cut off, or not read back). */
  const startupCompletionOf = (outcome: StartupOutcome['status']): Completion | null => {
    switch (outcome) {
      case 'turned-off':
        return 'confirmed';
      case 'already-off':
        return 'already';
      case 'not-confirmed':
        return 'not-confirmed';
      default:
        return null;
    }
  };

  async function apply(scope: Scope, id: string, context: ApplyContext): Promise<ApplyResult> {
    if (!deps.enabled()) return { ok: false, refusal: 'off' };
    // Taking the offer up is decided here, in this one call, before anything is awaited.
    const reserved = book.reserve(scope, id);
    if (!reserved.ok) {
      return {
        ok: false,
        refusal: reserved.reason,
        ...(reserved.status === undefined ? {} : { status: reserved.status }),
      };
    }
    const { proposal } = reserved;
    const activity = begin(context.signal);
    const { signal } = activity.controller;
    let settled = false;
    const settle = (status: 'applied' | 'failed' | 'unknown'): void => {
      if (settled) return;
      settled = true;
      book.settle(scope, id, status);
    };
    const failed = (refusal: ApplyRefusal): ApplyResult => {
      settle('failed');
      return { ok: false, refusal };
    };
    // A fix that was cut off, or whose end could not be read: it may be done in part, and is told so.
    const unsure = (): ApplyResult => {
      settle('unknown');
      return {
        ok: true,
        fix: {
          proposal: viewOf(proposal, 'unknown'),
          completion: 'unknown',
          verify: null,
          partly: true,
          followUp: null,
        },
      };
    };
    // The helper is held to read-only mode from the moment that it begins: the mode may be switched on while it starts or works, and it is ended then as a stop ends it. When it fails it was
    // started, so what it did is not known, and a failure of its own is no more known than a stop.
    const underHold = async <T>(
      work: (forHelper: AbortSignal) => Promise<T>,
      notKnown: T,
    ): Promise<T> => {
      const held = context.hold?.(signal);
      const forHelper = held?.signal ?? signal;
      try {
        return await work(forHelper);
      } catch (error) {
        if (!forHelper.aborted)
          deps.logger.warn('A fix of the doctor failed', failureForLog(error));
        return notKnown;
      } finally {
        held?.release();
      }
    };
    try {
      // The mutation boundary: the doctor is still on, nothing stopped it, and the last word is still yes.
      if (!deps.enabled()) return failed('off');
      if (over(activity)) return failed('stopped');
      if (context.lastWord !== undefined) {
        // A last word that cannot be had is a no.
        let allowed = false;
        try {
          allowed = await context.lastWord();
        } catch (error) {
          deps.logger.warn('The last word before a fix could not be had', failureForLog(error));
        }
        if (!allowed) return failed('not-allowed');
      }
      if (!deps.enabled()) return failed('off');
      if (over(activity)) return failed('stopped');

      const { target } = proposal;
      if (target.kind === 'startup') {
        const turned = await underHold<StartupOutcome>(
          (forHelper) => deps.fixes.disableStartup(startupRequest(target), forHelper),
          { status: 'unknown' },
        );
        if (turned.status === 'denied' || turned.status === 'changed') {
          return failed(turned.status);
        }
        const done = startupCompletionOf(turned.status);
        if (done === null) return unsure();
        // Nothing is waited for and nothing is measured again: what this changes is the next sign-in, which cannot be measured now. Nothing follows from it either: turning it back on is
        // for the user, in the two places of Windows that the words of the result name.
        const status = done === 'not-confirmed' ? 'failed' : 'applied';
        settle(status);
        return {
          ok: true,
          fix: {
            proposal: viewOf(proposal, status),
            completion: done,
            verify: null,
            partly: false,
            followUp: null,
          },
        };
      }

      const mode = proposal.kind === 'force-close-app' ? 'force' : 'polite';
      const outcome = await underHold<CloseOutcome>(
        (forHelper) => deps.fixes.closePrograms(closeRequest(target, mode), forHelper),
        { status: 'unknown' },
      );
      if (outcome.status === 'denied') return failed('denied');

      const completion = completionOf(outcome.status);
      if (completion === null) return unsure();

      // A program that did not close politely may be forced, but only that program, as it was measured, and never one that must not be ended by force.
      let followUp: ProposalView | null = null;
      if (
        outcome.status === 'still-running' &&
        mode === 'polite' &&
        !deps.policy.noForce(target.name)
      ) {
        const forced = book.add(scope, {
          kind: 'force-close-app',
          title: `Force ${target.name} to close`,
          preview: [
            `Asking ${target.name} to close did not work.`,
            `Ends ${target.name} at once, as Task Manager does.`,
            'Anything in it that is not saved is lost.',
          ],
          target,
          evidence: proposal.evidence,
          expect: proposal.expect,
        });
        if (forced !== undefined) {
          followUp = viewOf(forced, 'offered');
          scheduleSweep();
        }
      }

      let verify: VerifyResult | null;
      if (completion === 'confirmed') {
        const after = await measureAgain(proposal, signal);
        const symptom = proposal.expect.symptom;
        verify = judge(proposal.expect, {
          completion,
          after: symptom === null ? null : metricOf(after, symptom.metric),
          guardAfter: symptom?.guard === undefined ? null : metricOf(after, symptom.guard.metric),
        });
      } else {
        verify = judge(proposal.expect, { completion, after: null, guardAfter: null });
      }
      const status = completion === 'not-confirmed' ? 'failed' : 'applied';
      settle(status);
      // A fix that was made and measured to help is remembered, with the program that was closed, when the task ends (ME-06).
      if (
        completion === 'confirmed' &&
        verify?.outcome === 'improved' &&
        verify.metric !== null &&
        context.isPrivate !== undefined &&
        deps.enabled()
      ) {
        recurrence?.noteHelped(
          scope,
          {
            metric: verify.metric,
            kind: proposal.kind === 'force-close-app' ? 'force-close-app' : 'close-app',
            program: target.name,
          },
          context.isPrivate,
        );
      }
      // Some of the processes of the program ended and some did not: that is known, and it is told as it is.
      const someEnded = outcome.status === 'still-running' && (outcome.ended ?? 0) > 0;
      return {
        ok: true,
        fix: {
          proposal: viewOf(proposal, status),
          completion,
          verify,
          partly: false,
          ...(someEnded ? { someEnded: true as const } : {}),
          ...(target.more === true && completion !== 'not-confirmed'
            ? { uncovered: true as const }
            : {}),
          followUp,
        },
      };
    } finally {
      // Whatever ended it, the offer is not left applying: a fix that nothing settled is one whose end is not known.
      settle('unknown');
      activity.release();
    }
  }

  const forgetting = (): (() => boolean) => {
    const since = generation;
    const until = deps.now() + THRESHOLDS.offerMs;
    return () => !deps.enabled() || generation !== since || deps.now() >= until;
  };

  /** What is under way stops, and what was found and offered is let go: the doctor switched off, or the permission to look was taken away. */
  const letGo = (why: string): void => {
    generation += 1;
    book.voidAll();
    report.clear();
    recurrence?.drop();
    // Nothing that stands is left to wait for.
    sweeping?.();
    sweeping = undefined;
    for (const activity of [...activities]) activity.controller.abort(new Error(why));
  };

  /** What is kept of a request for a report, each check without the memory that was forgotten since. */
  const reportOf = (scope: Scope): ReportContent => {
    if (!deps.enabled()) return { checks: [], fixes: [] };
    const { checks, fixes } = report.read(scope);
    return {
      checks: checks.map((check) =>
        check.memory?.changed() === true ? { ...check, diagnosis: check.memory.plain } : check,
      ),
      fixes,
    };
  };

  return {
    diagnose,
    look,
    diagnoseNetwork,
    diagnoseInternet,
    diagnoseEvents,
    diagnoseServices,
    diagnoseCrashes,
    diagnoseBackground,
    diagnoseStartup,
    stopInternet: () => {
      const running = [...activities].filter((activity) => activity.kind === 'internet');
      for (const activity of running)
        activity.controller.abort(new Error('The internet checks were switched off.'));
      return running.length;
    },
    proposal: (scope, id) => {
      const proposal = book.get(scope, id);
      const status = book.statusOf(scope, id);
      return proposal === undefined || status === undefined ? undefined : { proposal, status };
    },
    offered: (scope) => book.offered(scope),
    apply,
    noteCheck: (scope, record) => {
      if (!deps.enabled()) return;
      report.check(scope, record);
      if (record.memory !== undefined) {
        const noted = fromMemory.get(scope) ?? [];
        noted.push({ at: (memories += 1), changed: record.memory.changed });
        fromMemory.set(scope, noted);
      }
      scheduleSweep();
    },
    noteFix: (scope, record) => {
      if (!deps.enabled()) return;
      report.fix(scope, record);
      scheduleSweep();
    },
    notePrivacy: (scope, isPrivate) => {
      const known = privacy.get(scope);
      if (known === undefined) privacy.set(scope, { asked: new Set([isPrivate]), during: false });
      else known.asked.add(isPrivate);
    },
    privateBegan: () => {
      for (const known of privacy.values()) known.during = true;
    },
    privacyOf: (scope) => {
      // The record is held by what is returned: the answer stays right after the request is forgotten.
      const known = privacy.get(scope);
      return () =>
        known !== undefined && (known.during || [...known.asked].some((isPrivate) => isPrivate()));
    },
    reportOf,
    snapshotOf: (scope) => {
      const since = generation;
      const content = reportOf(scope);
      const ends = Math.min(
        ...[...content.checks, ...content.fixes].map((one) => one.at + THRESHOLDS.offerMs),
      );
      // The memory that the content still holds: a check whose memory was forgotten is in it without it.
      const held = content.checks.flatMap((check) =>
        check.memory !== undefined && !check.memory.changed() ? [check.memory.changed] : [],
      );
      return {
        content,
        stands: () =>
          deps.enabled() &&
          generation === since &&
          deps.now() < ends &&
          !held.some((changed) => changed()),
      };
    },
    withTrends,
    recall: (diagnosis, secret) =>
      deps.enabled() && recurrence !== undefined ? recurrence.recall(diagnosis, secret) : diagnosis,
    noteSeen: (scope, diagnosis, isPrivate) => {
      if (deps.enabled()) recurrence?.note(scope, diagnosis, isPrivate);
    },
    forget: (scope) => {
      // The task is over: what its checks found is written first (the store holds it to the switch, the private session and what was forgotten meanwhile).
      if (deps.enabled()) void recurrence?.settle(scope);
      book.forget(scope);
      report.forget(scope);
      privacy.delete(scope);
      fromMemory.delete(scope);
    },
    cancelAll: () => {
      const running = [...activities];
      for (const activity of running)
        activity.controller.abort(new Error('The doctor was stopped.'));
      return running.length;
    },
    disable: () => letGo('The doctor was switched off.'),
    revoke: () => letGo('What runs on this PC may not be looked at any more.'),
    busy: () => book.applying,
    forgetting,
    forgettingFor: (scope) => {
      // The memory that is noted from here on is the step's (or a sibling's, which is forgotten with it): asked for before the step runs.
      const before = memories;
      return () => {
        const over = forgetting();
        const told = (fromMemory.get(scope) ?? []).filter((one) => one.at > before);
        return () => over() || told.some((one) => one.changed());
      };
    },
    withMemory: (found, trends, secret) => {
      const kept = trends ? withTrends(found, secret) : found;
      const sources: Array<() => boolean> = [];
      // Asked before the memory is read below: a forgetting between the two cannot be missed (nothing waits here).
      if (kept !== found && deps.trends !== undefined) sources.push(deps.trends.changed());
      const forgotten = recurrence?.changed();
      const diagnosis =
        deps.enabled() && recurrence !== undefined ? recurrence.recall(kept, secret) : kept;
      if (
        forgotten !== undefined &&
        diagnosis.findings.some((finding, index) => finding !== kept.findings[index])
      ) {
        sources.push(forgotten);
      }
      return sources.length === 0
        ? { diagnosis }
        : { diagnosis, changed: () => sources.some((changed) => changed()) };
    },
  };
}
