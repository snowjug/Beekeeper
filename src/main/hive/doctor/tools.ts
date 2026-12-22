/**
 * The PC doctor as tools of the Queen: one family, handed to `createQueen({ families })`, that runs through the same executor, the same gate and the same stop as
 * every other tool. `check_pc` reads the PC (after Guardian has asked for the `diagnostics` permission) and tells what looks wrong, with the evidence under each
 * finding and the fixes that may be applied by their ids. `apply_fix` takes up one of those ids (after Guardian has asked the user about the fix itself), carries
 * it out and tells what the measurement says. A model names an offer by its id and nothing else: which program, which processes, how, and what is expected were
 * decided by code when the offer was made, and the question that the user answers is made from that offer and not from anything that a model said. `check_network`
 * reads what Windows knows of the connection and sends nothing; `test_internet` asks a Microsoft address and is there only while the user has the internet checks on;
 * `check_events` reads the counts and times of a fixed list of events of the System log of Windows, and nothing that a record says; `check_startup` reads which programs start when the user signs
 * in (the names, never a command) and whether Windows has them on, advises, and offers to turn off the entries of the user's own list that start a program of a closed table (a fix that
 * `apply_fix` takes up by its id, like any other: the user is asked, and what is told after is what was verified). `check_services` reads whether each of a closed table of the services of
 * Windows runs and how it is set to start, and how often the Service Control Manager recorded trouble with one of them: it names no service that is not in the table, starts, stops and
 * changes nothing, and its one argument is a part of Windows from a closed list. `save_report` writes what was checked for the request and the fixes that were carried out to a new file in the
 * user's Documents, after Guardian has asked (a `file.write`), and never in a private session.
 */
import { win32 } from 'node:path';
import { z } from 'zod';
import type { CommandResult, TextCard } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import {
  describeApplied,
  describeDiagnosis,
  describeNoCheck,
  describeNoReport,
  describeNotRead,
  describeNotReadCrashes,
  describeNotReadServices,
  describeNotReadStartup,
  describeNotTested,
  describeRefusal,
  describeReportStays,
  type CheckSubject,
} from '@shared/hive/doctor/describe';
import type { Diagnosis } from '@shared/hive/doctor/findings';
import { FIX_KINDS, FIX_SPECS, guardedProgram } from '@shared/hive/doctor/fixes';
import {
  asksWhatUses,
  wantsDoctor,
  wantsErrorExplained,
  wantsNetwork,
} from '@shared/hive/doctor/intent';
import { explainError } from '@shared/hive/doctor/errors';
import type { ApplyRefusal, ProposalStatus } from '@shared/hive/doctor/fixes';
import { INTERNET_CHECK_HOST } from '@shared/hive/doctor/readings';
import { SERVICE_TOPICS } from '@shared/hive/doctor/services';
import { statusCard } from '../../commands/lib/status';
import type { AnyCommandModule, RunContext } from '../../commands/types';
import type { ToolFamily } from '../tools/family';
import { defineTool, type HiveTool } from '../tools/types';
import { effectKey, taskScope } from './proposals';
import { ReportStays, type ReportStore } from './ports';
import { buildReport, reportName } from './report';
import type { DoctorService } from './service';

export const CHECK_TOOL = 'check_pc';
export const APPLY_TOOL = 'apply_fix';
export const NETWORK_TOOL = 'check_network';
export const INTERNET_TOOL = 'test_internet';
export const EVENTS_TOOL = 'check_events';
export const STARTUP_TOOL = 'check_startup';
export const EXPLAIN_TOOL = 'explain_error';
export const SERVICES_TOOL = 'check_services';
export const CRASHES_TOOL = 'check_crashes';
export const BACKGROUND_TOOL = 'check_background';
export const REPORT_TOOL = 'save_report';

/** The ids that an offer is given: "f" and a number. What a model may send is no more than that. */
const FIX_ID = /^f\d{1,4}$/;

export interface DoctorToolsDeps {
  service: DoctorService;
  /** Whether the doctor is switched on, asked at every look-up of the tools: a switch in Settings takes effect on the very next call. */
  enabled: () => boolean;
  /** Whether the user switched on the internet checks, asked at every look-up too: the tool that asks the internet is there only while it is. Off when not given. */
  internetChecks?: () => boolean;
  /** Where a saved report goes; without it there is no tool that saves one. */
  reports?: ReportStore;
  /** A private session is on now, whatever the request was when it began: no report is saved in one. Off when not given. */
  privateNow?: () => boolean;
  /** Guardian lets a step change something now (neither read-only mode nor "Suggest only"): asked again while a report is written. Allowed when not given. */
  mayChange?: () => boolean;
  /** Tells the person of a report that was not to be kept and could not be removed: a stop can drop the answer that says so. */
  notify?: (notice: { title: string; body: string }) => void;
}

/** What `plan` leaves for the module: which task's offers, and, for a fix, the offer that was put to the user. */
const CheckSlots = z.object({ scope: z.string().min(1) }).strict();
/**
 * The check of the network is given nothing to look at: it looks at this PC's own connection and at nothing else. The checks of the logs are given nothing either: the places, the days and
 * what is read are fixed. The scope, when there is one, is the request that asked, for which what is found may be kept for a report.
 */
const NetworkSlots = z.object({ scope: z.string().min(1).optional() }).strict();
const EventsSlots = NetworkSlots;
const CrashesSlots = NetworkSlots;
/** The code that the user wrote, as a short text: what is made of it (a code of the table or nothing) is decided by code, and no word of it is told again. */
const ErrorCode = z.string().min(1).max(160);
const ExplainSlots = z.object({ code: ErrorCode }).strict();
/** The part of Windows that a check of the services is about: a word of a closed list, and never the name of a service. */
const SERVICE_PARTS = ['all', ...SERVICE_TOPICS] as const;
const ServicesSlots = z
  .object({ topic: z.enum(SERVICE_PARTS), scope: z.string().min(1).optional() })
  .strict();
const ReportSlots = z
  .object({ scope: z.string().min(1), name: z.string().regex(/^Beekeeper report [0-9 -]+\.md$/) })
  .strict();
const ApplySlots = z
  .object({
    scope: z.string().min(1),
    id: z.string().regex(FIX_ID),
    kind: z.enum(FIX_KINDS),
    name: z.string().min(1),
  })
  .strict();

function words(ctx: RunContext, markdown: string): TextCard {
  return { kind: 'text', id: ctx.newId(), createdAt: ctx.now.getTime(), markdown };
}

/** What a step that did not do its work says: nothing was changed, and the step is told as one that did not work. */
function notDone(ctx: RunContext, title: string): CommandResult {
  return {
    cards: [statusCard(ctx, { tone: 'warning', icon: 'warning', title })],
    failed: true,
  };
}

/** Why an offer that stands in no state to be taken up cannot be: the refusal that says it. */
function whyNotOffered(status: ProposalStatus): ApplyRefusal {
  if (status === 'expired') return 'expired';
  if (status === 'applying') return 'busy';
  return 'not-offered';
}

export function createDoctorTools(deps: DoctorToolsDeps): ToolFamily {
  const { service, enabled, reports } = deps;
  /** The internet checks are on: asked at every use, and off when the caller did not say. */
  const internetOn = (): boolean => deps.internetChecks?.() === true;
  const privateNow = (): boolean => deps.privateNow?.() === true;
  /** The scope of the request that a check is made for; how its privacy is asked again is kept with the request. */
  const scopeFor = (taskId: string, isPrivate: (() => boolean) | undefined): string => {
    const scope = taskScope(taskId);
    service.notePrivacy(scope, isPrivate ?? (() => false));
    // Planned in a private session: private for the doctor after it ends too.
    if (privateNow()) service.privateBegan();
    return scope;
  };
  /** Whether nothing of the request may be kept now: a step of it was planned private, or a private session is on. */
  const secretOf = (scope: string | undefined): (() => boolean) => {
    const asked = scope === undefined ? undefined : service.privacyOf(scope);
    return () => asked?.() === true || privateNow();
  };
  /** What the plan of a check holds of its request: the scope in its slots, and what forgets what the step tells. */
  const checkStep = (
    taskId: string,
    isPrivate: (() => boolean) | undefined,
    slots: Record<string, string> = {},
  ) => {
    const scope = scopeFor(taskId, isPrivate);
    return { forgetting: service.forgettingFor(scope), slots: { ...slots, scope } };
  };
  /**
   * What a check found, as it is told: with what kept happening over time (DO-11, a check of the PC only) and what earlier checks found (DO-16) said in it. It is kept for a
   * report that the user may save and, for when the request ends, for what the doctor remembers (what kept happening is not remembered again: it is a memory already).
   */
  const told = (
    scope: string | undefined,
    subject: CheckSubject,
    topic: string,
    found: Diagnosis,
  ): Diagnosis => {
    const secret = secretOf(scope);
    const { diagnosis, changed } = service.withMemory(found, subject === 'pc', secret());
    if (scope !== undefined) {
      service.noteCheck(scope, {
        subject,
        topic,
        at: diagnosis.takenAt,
        diagnosis,
        ...(changed === undefined ? {} : { memory: { changed, plain: found } }),
      });
      service.noteSeen(scope, found, secret);
    }
    return diagnosis;
  };

  const checkPc = defineTool({
    name: CHECK_TOOL,
    description:
      'Check why this PC runs slowly or badly. It reads how busy the processor, the memory, the drives and the graphics processor are and which programs use the most, and tells what looks wrong, with the evidence under each finding (ids such as mem.used) and the fixes that may be applied (ids such as f1). Use it first when the user says the PC is slow, laggy or short of memory, instead of guessing. The user is asked before it looks. It changes nothing.',
    args: z.object({}).strict(),
    plan: (_args, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      return {
        ok: true,
        command: 'doctor-check',
        ...checkStep(ctx.taskId, ctx.isPrivate),
        gate: {
          kind: 'system.inspect',
          summary: 'Check this PC for what slows it down',
        },
        // The findings, the fixes and the evidence under them: more than the usual short stretch.
        observationChars: 4000,
      };
    },
  });

  const checkNetwork = defineTool({
    name: NETWORK_TOOL,
    description:
      'Check why the internet, the Wi-Fi or the network of this PC does not work, is slow or keeps dropping. It reads whether a network adapter (Wi-Fi, Ethernet) is connected and has an address from the network, what Windows itself says that the PC reaches (the internet, or only the local network), and whether a proxy is set. It tells what looks wrong, with the evidence under each finding (ids such as net.adapters) and what the user can do about it (restart the router, turn Wi-Fi off and on). It sends nothing over the network and changes nothing, and it cannot fix the network: tell the user what it says to do, and check again after they have tried it. It does not test the internet itself: when the user has switched the internet checks on, test_internet does. The user is asked before it looks.',
    args: z.object({}).strict(),
    plan: (_args, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      return {
        ok: true,
        command: 'doctor-network',
        ...checkStep(ctx.taskId, ctx.isPrivate),
        gate: { kind: 'system.inspect', summary: "Check this PC's network connection" },
        observationChars: 3000,
      };
    },
  });

  const testInternet = defineTool({
    name: INTERNET_TOOL,
    description: `Test whether this PC reaches the internet, and where it stops. It asks the router to answer, looks up the name of a Microsoft test address (${INTERNET_CHECK_HOST}, the one that Windows itself uses to tell whether it is online) and fetches a small page of it, and says what looks wrong (a router that does not answer, names that cannot be looked up, a sign-in page in the way, an internet that cannot be reached, a connection that is slow) with the evidence under each finding, together with what check_network says. Nothing of the user is sent, and nothing is changed. Use it after check_network when the user says that the internet is slow or does not work and nothing there explains it. It is there only while the user has the internet checks switched on, and only for a request about the connection.`,
    args: z.object({}).strict(),
    plan: (_args, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      if (!internetOn()) return { ok: false, message: describeNoCheck('internet-off') };
      return {
        ok: true,
        command: 'doctor-internet',
        ...checkStep(ctx.taskId, ctx.isPrivate),
        // What it tells includes what the check of the network tells (the adapters, what Windows says of the connection, the proxy), so it is a look at this PC for Guardian, held to the
        // same permission (c-adv F1): "Never" refuses it and "Ask" asks, once for the task. Nothing of the task goes to the internet (the words that it asks are fixed and are said in the
        // question), so the internet is the user's own switch of the doctor and not a second question here. What the audit log says is fixed.
        gate: {
          kind: 'system.inspect',
          summary: 'Test whether this PC reaches the internet',
          detail: `This PC asks its router to answer, looks up the name of ${INTERNET_CHECK_HOST} and fetches a small page from it. Nothing of yours is sent.`,
          audit: 'Test the internet connection of this PC',
        },
        observationChars: 4000,
      };
    },
  });

  const checkEvents = defineTool({
    name: EVENTS_TOOL,
    description:
      'Look at what Windows recorded in its System log over the last 7 days about: the PC shutting down or restarting without warning, blue screens (with the stop code and what it usually means), drives that report errors or have to retry, hardware errors, the graphics driver being reset, Windows running short of memory, the processor being held back by the firmware, and Windows updates that failed. Use it when the user says that the PC restarted or shut down by itself, shows a blue screen or keeps crashing, or asks about the error log or the event log, and nothing else explains it. It reads only the counts and times of a fixed list of events, never what the records say, and it does not read the Application log or the Security log. It sends nothing over the network and changes nothing. What it tells is what happened in the past: evidence, not proof of what is wrong now. The user is asked before it looks.',
    args: z.object({}).strict(),
    plan: (_args, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      return {
        ok: true,
        command: 'doctor-events',
        ...checkStep(ctx.taskId, ctx.isPrivate),
        gate: { kind: 'system.inspect', summary: 'Check the system log of this PC' },
        observationChars: 3500,
      };
    },
  });

  const checkStartup = defineTool({
    name: STARTUP_TOOL,
    description:
      'Look at which programs start when the user signs in to Windows, and say which of them the user may turn off if they do not need them. It reads the startup lists of this account and of all accounts, the two Startup folders and the startup switches of the apps from the Microsoft Store: only the name of each entry, which program it starts when that is certain, and whether Windows has it turned on, never the command that it runs. Use it when the user says that the PC takes long to start or to boot, asks what starts with Windows, or asks about the startup programs or apps. It reads nothing else that starts with Windows (not scheduled tasks or services). The check itself sends nothing over the network and changes nothing. For a program of a short list of ones that are only a convenience (a music player, a game launcher, a chat or video-call app) that starts from the startup list of this account, it offers a fix that apply_fix carries out by its id (f1, f2 and so on): it turns that startup entry off, the way Task Manager does, deletes nothing, and the user can turn it back on. For everything else it cannot turn anything off: tell the user what it says, including that Task Manager (the Startup apps tab) and Settings > Apps > Startup have the switch. The user is asked before it looks.',
    args: z.object({}).strict(),
    plan: (_args, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      return {
        ok: true,
        command: 'doctor-startup',
        ...checkStep(ctx.taskId, ctx.isPrivate),
        gate: { kind: 'system.inspect', summary: 'Check what starts with Windows on this PC' },
        // The findings and the evidence, and up to eight fixes with what each will do: more than the usual short stretch, and all of it (a test holds the longest answer to this), so that what
        // was not read is said at the end.
        observationChars: 9000,
      };
    },
  });

  const checkServices = defineTool({
    name: SERVICES_TOOL,
    description:
      'Look at the services of Windows, for when something that runs in the background does not work: Windows Update is stuck or keeps failing, there is no sound, a printer does not print, Wi-Fi or Bluetooth does not connect, the firewall or Defender seems off, or a service stopped or failed. Choose with "topic" the part of Windows that the complaint is about: updates, network, sound, printing, security (the firewall and Defender), system (the parts of Windows that should always run, the clock, search) or devices (Bluetooth, plug and play); leave it out, or say all, when that is not clear. For a fixed list of about thirty services of Windows (never any other) it reads whether each one runs and how it is set to start (by itself, when it is needed, or Disabled), which of the others it needs directly, and how many times in the last 7 days Windows recorded that a service did not start or ended unexpectedly. It tells what looks wrong, with the evidence under each finding (ids such as sv.wuauserv), and it names no service that is not in its list. It does not read what a service runs or the account that it runs as, sends nothing over the network and changes nothing: it cannot start, stop or enable a service, so tell the user what it says to do (the Services app, or restarting the PC). Most services start when they are needed, so a service that is stopped is no fault by itself, and a record of the log is the past: evidence, not proof of what is wrong now. The user is asked before it looks.',
    args: z.object({ topic: z.enum(SERVICE_PARTS).optional() }).strict(),
    plan: ({ topic }, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      return {
        ok: true,
        command: 'doctor-services',
        ...checkStep(ctx.taskId, ctx.isPrivate, { topic: topic ?? 'all' }),
        gate: { kind: 'system.inspect', summary: 'Check the services of Windows on this PC' },
        // The findings and the states of the services that were asked about, and what was not read at the end (a test holds the longest answer to this).
        observationChars: 11_000,
      };
    },
  });

  const checkCrashes = defineTool({
    name: CRASHES_TOOL,
    description:
      'Look at what Windows recorded of programs that crashed or stopped responding in the last 7 days (the Application log): for when a program keeps crashing, freezing or closing by itself, or the user asks which programs crashed. For each program it reads only the name of its file, how many times, on how many days, when the last one was and, for a crash, the code of the error; never a path, a version, a module or the text of a record. It tells which programs did it again and again, with the evidence (ids such as ap.crash.1), and what to try. It sends nothing over the network and changes nothing, and it offers no fix. Any program can write to that log, so what it tells is what was written there about the past: evidence, not proof of what is wrong now. The user is asked before it looks.',
    args: z.object({}).strict(),
    plan: (_args, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      return {
        ok: true,
        command: 'doctor-crashes',
        ...checkStep(ctx.taskId, ctx.isPrivate),
        gate: {
          kind: 'system.inspect',
          summary: 'Check which programs crashed or froze on this PC',
        },
        observationChars: 6000,
      };
    },
  });

  const checkBackground = defineTool({
    name: BACKGROUND_TOOL,
    description:
      'Look at the programs that run without a window: which ones use much of the processors or the memory, and whether any runs from a Temp folder or the Downloads folder, and then whether its file has a signature inside it. For when the user asks what is running in the background or whether something odd is running. It reads names, figures and, for those two folders only, whether there is a signature; never a path. It does not look for viruses and says nothing is harmful: tell the user what it says and no more. It changes nothing and offers no fix. The user is asked before it looks.',
    args: z.object({}).strict(),
    plan: (_args, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      return {
        ok: true,
        command: 'doctor-background',
        ...checkStep(ctx.taskId, ctx.isPrivate),
        gate: {
          kind: 'system.inspect',
          summary: 'Check which programs run in the background on this PC',
        },
        observationChars: 6000,
      };
    },
  });

  // A report is offered only where there is a folder to keep it in.
  // The folder that the question about a report named, by the request and the name of the report: it is written there and nowhere else (c-sec 205909 F1).
  const asked = new Map<string, string>();
  const saveReport =
    reports === undefined
      ? undefined
      : defineTool({
          name: REPORT_TOOL,
          description:
            'Save a diagnostic report of what the doctor found for this request: the checks that were made and the fixes that were carried out, as a file in the folder Documents\\Beekeeper\\Reports of this PC, for the user to keep or to send to someone who helps them. Use it when the user asks for a report, or to save or write down what was found; make the checks first. It takes no arguments: it writes what was checked, in the words of the doctor, and nothing that you write. The file holds names of programs and services of this PC. The user is asked before it is written.',
          args: z.object({}).strict(),
          plan: (_args, ctx) => {
            if (ctx.taskId === undefined) {
              return { ok: false, message: 'The PC doctor can only be used inside a task.' };
            }
            if (!enabled()) return { ok: false, message: describeNoReport('off') };
            if (ctx.isPrivate?.() === true || privateNow()) {
              return { ok: false, message: describeNoReport('private') };
            }
            const scope = taskScope(ctx.taskId);
            // A private session that came and went during the request keeps its report from being written too.
            if (service.privacyOf(scope)()) {
              return { ok: false, message: describeNoReport('private') };
            }
            const kept = service.reportOf(scope);
            if (kept.checks.length === 0 && kept.fixes.length === 0) {
              return { ok: false, message: describeNoReport('empty') };
            }
            const name = reportName(ctx.now.getTime());
            const folder = reports.folder();
            asked.set(`${scope}/${name}`, folder);
            if (ctx.isPrivate !== undefined) service.notePrivacy(scope, ctx.isPrivate);
            // Where it goes is said when it is not only this PC: a folder on a network drive, one that OneDrive syncs, or one whose drive cannot be told.
            const remote = reports.remote?.() ?? false;
            const elsewhere =
              folder.startsWith('\\\\') || remote === true
                ? ' Your Documents folder is on a network drive, or a link leads it to one, so the report goes there.'
                : reports.synced?.() === true || /onedrive/i.test(folder)
                  ? ' Your Documents folder is synced with OneDrive, so the report goes there too.'
                  : remote === 'unknown'
                    ? ' Whether your Documents folder is on a network drive could not be told.'
                    : '';
            return {
              ok: true,
              command: 'doctor-report',
              slots: { scope, name },
              gate: {
                kind: 'file.write',
                summary: 'Save a diagnostic report in your Documents folder',
                detail: `Documents\\Beekeeper\\Reports\\${name} (with a number after it when one of that name is there): what was checked for this request, with names of programs and services of this PC.${elsewhere}`,
                detailIsWhole: true,
                audit: 'Save a diagnostic report',
                target: { path: win32.join(folder, name) },
              },
              observationChars: 600,
            };
          },
        });

  const explain = defineTool({
    name: EXPLAIN_TOOL,
    description:
      'Say in plain words what an error code that Windows showed means, and what to try first. Give it the code as the user wrote it: a code in hex such as 0x80070005 or 0xC0000005, an error number such as 1603, the name of an error such as ERROR_ACCESS_DENIED or the name of a blue screen such as DPC_WATCHDOG_VIOLATION, or an event of the system log such as "event 41 Kernel-Power". Use it when the user pastes or reads out a code and asks what it means, or when a check of the doctor tells a code. It looks the code up in a fixed table of the codes that people meet most (the codes of failed updates and installs, of programs that stop, of drives that do not answer, of blue screens) and tells what it means; a code that is not in the table is told by what kind of code it is, and you may explain it from what you know of it if you say that it is from general knowledge and a guess for this PC. A code says what Windows could not do, and not why it happened on this PC: say so, and do not name a cause that the code does not give. It reads nothing of this PC, sends nothing over the network and changes nothing.',
    args: z.object({ code: ErrorCode }).strict(),
    plan: ({ code }) => {
      if (!enabled()) return { ok: false, message: describeNoCheck('off') };
      return {
        ok: true,
        command: 'doctor-explain',
        slots: { code },
        // A look-up in a table of the program: no permission of the PC is asked, and what the audit log says is fixed (the code that the user wrote is in no word of it).
        gate: { kind: 'info.query', summary: 'Explain a Windows error code' },
        observationChars: 2500,
      };
    },
  });

  const applyFix = defineTool({
    name: APPLY_TOOL,
    description:
      'Carry out one fix that check_pc or check_startup offered, by its id (f1, f2 and so on). Only ids from the last check work: never make one up, and never name a program or a startup entry. The user is always asked first. A fix from check_pc then measures the PC again and says whether it helped. Turning off a startup entry cannot be measured now (what it changes is the next sign-in), so it says only that the entry is turned off, and that another way of starting may still start the program. Tell the user what it says and nothing more: if it says that it did not help, or did not work, say so. If the user says no, do not try again.',
    args: z
      .object({ fix: z.string().regex(FIX_ID, 'Use an id that a check gave, such as f1.') })
      .strict(),
    plan: ({ fix }, ctx) => {
      if (ctx.taskId === undefined) {
        return { ok: false, message: 'The PC doctor can only be used inside a task.' };
      }
      if (!enabled()) return { ok: false, message: describeRefusal('off') };
      const scope = scopeFor(ctx.taskId, ctx.isPrivate);
      const found = service.proposal(scope, fix);
      if (found === undefined) return { ok: false, message: describeRefusal('unknown') };
      if (found.status !== 'offered') {
        return { ok: false, message: describeRefusal(whyNotOffered(found.status), found.status) };
      }
      // Nobody is asked about a fix that cannot be done now: only one runs at a time, in the whole program.
      if (service.busy()) return { ok: false, message: describeRefusal('busy') };
      const { proposal } = found;
      const spec = FIX_SPECS[proposal.kind];
      return {
        ok: true,
        command: 'doctor-apply',
        forgetting: service.forgetting,
        slots: { scope, id: proposal.id, kind: proposal.kind, name: proposal.target.name },
        // The question is made of the offer, and what the audit log says is fixed: no word of a model is in either.
        gate: {
          kind: spec.gate,
          summary: proposal.title,
          audit: spec.audit,
          detail: proposal.preview.join(' '),
          // The program as the rules for apps name it: a rule of the user for it ("never touch it") holds for the change of its startup entry as for closing it.
          target: { programs: [guardedProgram(proposal.target)] },
          // A check that could not read for once gives the same fix a new id: a no to it holds all the same, until the user says something new.
          same: effectKey(proposal),
        },
      };
    },
  });

  const hidden = (
    id: string,
    number: number,
    title: string,
    run: AnyCommandModule['run'],
  ): AnyCommandModule => ({
    id,
    number,
    group: 'assistant',
    title,
    icon: 'cpu',
    examples: [],
    match: () => null,
    run,
  });

  /** A check also learns where a report would go, before its result is told: the question about one is made at once (DO-15). */
  const check = (
    id: string,
    number: number,
    title: string,
    run: AnyCommandModule['run'],
  ): AnyCommandModule =>
    hidden(id, number, title, async (slots, ctx) => {
      // Asked before anything is waited for: when the permission to look goes, or the doctor is switched off, before the result is told, it is told to no one (c-sec 215840 F1).
      const over = service.forgetting();
      const looking = reports?.look?.(ctx.signal);
      const result = await run(slots, ctx);
      await looking;
      // A refusal holds nothing that was read, and says why itself.
      if (result.failed === true || !over()) return result;
      return notDone(ctx, describeNoCheck(enabled() ? 'stopped' : 'off'));
    });

  const modules: AnyCommandModule[] = [
    check('doctor-check', 701, 'Check the PC', async (slots, ctx): Promise<CommandResult> => {
      const { scope } = CheckSlots.parse(slots);
      const result = await service.diagnose(scope, ctx.signal);
      if (!result.ok) return notDone(ctx, describeNoCheck(result.reason));
      const said = describeDiagnosis(told(scope, 'pc', '', result.diagnosis));
      return { cards: [words(ctx, said.text)], speech: said.speech, stepNote: said.note };
    }),
    check(
      'doctor-network',
      703,
      'Check the network',
      async (slots, ctx): Promise<CommandResult> => {
        const { scope } = NetworkSlots.parse(slots);
        const result = await service.diagnoseNetwork(ctx.signal);
        if (!result.ok) return notDone(ctx, describeNoCheck(result.reason));
        const said = describeDiagnosis(told(scope, 'network', '', result.diagnosis), 'network');
        // What it did not look at is said at its end, so that nobody tells the user that the internet works on what only Windows knows.
        const text = `${said.text}\n\n${describeNotTested(internetOn())}`;
        return { cards: [words(ctx, text)], speech: said.speech, stepNote: said.note };
      },
    ),
    check(
      'doctor-internet',
      704,
      'Test the internet',
      async (slots, ctx): Promise<CommandResult> => {
        const { scope } = NetworkSlots.parse(slots);
        const result = await service.diagnoseInternet(ctx.signal);
        if (!result.ok) return notDone(ctx, describeNoCheck(result.reason));
        const said = describeDiagnosis(told(scope, 'internet', '', result.diagnosis), 'internet');
        return { cards: [words(ctx, said.text)], speech: said.speech, stepNote: said.note };
      },
    ),
    check(
      'doctor-events',
      705,
      'Check the system log',
      async (slots, ctx): Promise<CommandResult> => {
        const { scope } = EventsSlots.parse(slots);
        const result = await service.diagnoseEvents(ctx.signal);
        if (!result.ok) return notDone(ctx, describeNoCheck(result.reason));
        const said = describeDiagnosis(told(scope, 'log', '', result.diagnosis), 'log');
        // What it did not read is said at its end, so that nobody tells the user that nothing crashed on what is the past and a short list of events.
        const text = `${said.text}\n\n${describeNotRead()}`;
        return { cards: [words(ctx, text)], speech: said.speech, stepNote: said.note };
      },
    ),
    check(
      'doctor-startup',
      706,
      'Check what starts with Windows',
      async (slots, ctx): Promise<CommandResult> => {
        const { scope } = CheckSlots.parse(slots);
        const result = await service.diagnoseStartup(scope, ctx.signal);
        if (!result.ok) return notDone(ctx, describeNoCheck(result.reason));
        const said = describeDiagnosis(told(scope, 'startup', '', result.diagnosis), 'startup');
        // What it did not read is said at its end, so that nobody tells the user that nothing else starts with Windows on a part of the places that Windows has.
        const text = `${said.text}\n\n${describeNotReadStartup()}`;
        return { cards: [words(ctx, text)], speech: said.speech, stepNote: said.note };
      },
    ),
    hidden('doctor-explain', 707, 'Explain an error code', (slots, ctx): Promise<CommandResult> => {
      const { code } = ExplainSlots.parse(slots);
      // A look-up in a table: nothing of the PC is read, and no word of what the user wrote comes back (a code of the table, or the shape of a number, is all that is told).
      const said = explainError(code);
      return Promise.resolve({
        cards: [words(ctx, said.text)],
        speech: said.speech,
        stepNote: said.note,
      });
    }),
    check(
      'doctor-services',
      708,
      'Check the services of Windows',
      async (slots, ctx): Promise<CommandResult> => {
        const { topic, scope } = ServicesSlots.parse(slots);
        const result = await service.diagnoseServices(topic, ctx.signal);
        if (!result.ok) return notDone(ctx, describeNoCheck(result.reason));
        const said = describeDiagnosis(
          told(scope, 'services', topic, result.diagnosis),
          'services',
        );
        // What it did not read, and what a stopped service means, are said at its end, so that nobody tells the user that a service that is not in the list is fine, or that a service that is stopped is broken.
        const text = `${said.text}\n\n${describeNotReadServices(topic)}`;
        return { cards: [words(ctx, text)], speech: said.speech, stepNote: said.note };
      },
    ),
    check(
      'doctor-crashes',
      709,
      'Check which programs crashed',
      async (slots, ctx): Promise<CommandResult> => {
        const { scope } = CrashesSlots.parse(slots);
        const result = await service.diagnoseCrashes(ctx.signal);
        if (!result.ok) return notDone(ctx, describeNoCheck(result.reason));
        const said = describeDiagnosis(told(scope, 'crashes', '', result.diagnosis), 'crashes');
        const text = `${said.text}\n\n${describeNotReadCrashes()}`;
        return { cards: [words(ctx, text)], speech: said.speech, stepNote: said.note };
      },
    ),
    check(
      'doctor-background',
      711,
      'Check what runs in the background',
      async (slots, ctx): Promise<CommandResult> => {
        const { scope } = CheckSlots.parse(slots);
        const result = await service.diagnoseBackground(ctx.signal);
        if (!result.ok) return notDone(ctx, describeNoCheck(result.reason));
        const said = describeDiagnosis(
          told(scope, 'background', '', result.diagnosis),
          'background',
        );
        return { cards: [words(ctx, said.text)], speech: said.speech, stepNote: said.note };
      },
    ),
    hidden('doctor-apply', 702, 'Apply a fix', async (slots, ctx): Promise<CommandResult> => {
      const asked = ApplySlots.parse(slots);
      // What was put to the user is the offer that is carried out: the same kind, done to the same program.
      const found = service.proposal(asked.scope, asked.id);
      if (
        found === undefined ||
        found.proposal.kind !== asked.kind ||
        found.proposal.target.name !== asked.name
      ) {
        return notDone(ctx, describeRefusal('not-offered', found?.status));
      }
      const result = await service.apply(asked.scope, asked.id, {
        signal: ctx.signal,
        isPrivate: secretOf(asked.scope),
        ...(ctx.beforeHandoff === undefined ? {} : { lastWord: ctx.beforeHandoff }),
        // The helper goes on after the last word, in PowerShell: read-only mode, switched on meanwhile, ends it as a stop does.
        ...(ctx.holdEffect === undefined ? {} : { hold: ctx.holdEffect }),
      });
      if (!result.ok) return notDone(ctx, describeRefusal(result.refusal, result.status));
      const { fix } = result;
      const said = describeApplied(fix);
      service.noteFix(asked.scope, {
        title: fix.proposal.title,
        at: ctx.now.getTime(),
        text: said.text,
      });
      const done = fix.completion === 'confirmed' || fix.completion === 'already';
      return {
        cards: [words(ctx, said.text)],
        stepNote: said.note,
        // It did not work, or it was cut off: the step is told as one that did not work, with what is known.
        ...(done ? {} : { failed: true }),
        // A stop does not take back what was done: the user is told of it all the same.
        keepWhenStopped: true,
      };
    }),
  ];
  if (reports !== undefined) {
    modules.push(
      hidden(
        'doctor-report',
        710,
        'Save a diagnostic report',
        async (slots, ctx): Promise<CommandResult> => {
          const { scope, name } = ReportSlots.parse(slots);
          const secret = secretOf(scope);
          // Whether what is written still stands: the doctor as it was, nothing in it over or forgotten (c-adv 100525 F3, c-cor 094732 F2, c-wire 095747 F4).
          let stands: () => boolean = () => true;
          // Why nothing may be written now: asked before the folder is looked at, right before each file is made and once it is written (c-sec 075047 F1, F2).
          const refusal = (): string | null => {
            if (!enabled()) return describeNoReport('off');
            // A request that was told something in a private session after the question was put, or a private session that began meanwhile.
            if (secret()) return describeNoReport('private');
            if (ctx.signal.aborted || deps.mayChange?.() === false) {
              return describeRefusal('not-allowed');
            }
            return stands() ? null : describeNoReport('forgotten');
          };
          const no = refusal();
          if (no !== null) return notDone(ctx, no);
          const snapshot = service.snapshotOf(scope);
          const kept = snapshot.content;
          stands = snapshot.stands;
          if (kept.checks.length === 0 && kept.fixes.length === 0) {
            return notDone(ctx, describeNoReport('forgotten'));
          }
          let saved: string | null;
          const into = asked.get(`${scope}/${name}`);
          asked.delete(`${scope}/${name}`);
          try {
            const guard = {
              signal: ctx.signal,
              // Guardian's last word (read-only mode) is asked first, and nothing is awaited after what is asked here.
              mayWrite: async () =>
                (ctx.beforeHandoff === undefined || (await ctx.beforeHandoff())) &&
                refusal() === null,
            };
            saved = await reports.save(name, buildReport(kept, ctx.now.getTime()), guard, into);
          } catch (error) {
            ctx.logger.warn('A diagnostic report could not be written', failureForLog(error));
            if (error instanceof ReportStays) {
              // A stop, even one a moment from now, drops this answer: a file that stays is told by a notice of the PC too.
              deps.notify?.({
                title: 'A report could not be removed',
                body: describeReportStays(error.file),
              });
            }
            return notDone(
              ctx,
              error instanceof ReportStays
                ? describeReportStays(error.file)
                : describeNoReport('failed'),
            );
          }
          if (saved === null) return notDone(ctx, refusal() ?? describeRefusal('not-allowed'));
          // The full path holds the name of the account of the user: the model is told the folder as Windows shows it, and the name that the file got (another when one was there).
          const written = win32.basename(saved);
          return {
            cards: [words(ctx, `Saved the report "${written}" in Documents\\Beekeeper\\Reports.`)],
            speech: 'I saved the report in your Documents folder.',
            stepNote: 'report saved',
          };
        },
      ),
    );
  }

  return {
    id: 'doctor',
    tools: [
      checkPc,
      applyFix,
      checkNetwork,
      testInternet,
      checkEvents,
      checkStartup,
      checkServices,
      checkCrashes,
      checkBackground,
      explain,
      ...(saveReport === undefined ? [] : [saveReport]),
    ] as HiveTool[],
    modules,
    // A complaint about the PC is no order, and the router of the Queen would not take it as one: with the doctor on, it is a request for these tools. So is a code that Windows showed,
    // with a question about it.
    takes: (text) => enabled() && (wantsDoctor(text) || wantsErrorExplained(text)),
    // "What is using my memory?" fits `system-info`, which knows the figure of the whole PC and not which program holds it: with the doctor on, that question is for these tools.
    claims: (text, commandId) => enabled() && commandId === 'system-info' && asksWhatUses(text),
    visible: (tool, scope) => {
      if (!enabled()) return false;
      // The tool that asks the internet is there only while the user has the internet checks on (a switch in Settings takes effect on the very next look-up), and only for a request that is
      // about the connection: the user was told that it runs when they say that the internet does not work. A workflow that they approved as a whole may run it too.
      if (tool.name === INTERNET_TOOL) {
        return internetOn() && (scope.replay === true || (scope.said ?? []).some(wantsNetwork));
      }
      if (tool.name !== APPLY_TOOL) return true;
      // The way to take a fix up is shown once a check has offered one, and not before: an id is no one's to guess.
      return scope.taskId !== undefined && service.offered(taskScope(scope.taskId)).length > 0;
    },
  };
}
