/**
 * Taking a workflow out to a file, and bringing a file in (LE-12). Both are made in the main process, with windows of Windows in which the USER names the file: the page asks, and is told only whether it was
 * done (`workflowTransfer.ts`), never a path, a file or what is in it, and nothing that a page sends chooses where a file is written or which file is read.
 *
 * - EXPORT: the text of the file is made from the one frozen copy (`workflowFileText`: canonical JSON, the format and its version, the workflow, and the digest of what it holds, which is a check that the text was
 *   not damaged and signs nothing), then the user names the file in the save window of Windows (which asks before it replaces one). Only that text is written, to that path.
 * - IMPORT: the user names a file in the open window of Windows. It is not trusted: it is read only up to the most that a file of a workflow may be, it must be a workflow that is read (`parseWorkflowFile`: no
 *   field that is not allowed, no source of its own, a digest that is the digest of what it holds), and what comes of it is an `imported` workflow, which is asked about as a whole: every text and every number of every
 *   step is shown to the user to confirm, whatever the file says of what a model copied, and it is never offered on a schedule. Nothing is kept until the user confirms in the window that shows the review, as
 *   for a task that is kept (`importConfirmation`); a workflow that has parameters is shown with their defaults, and with a stand-in in the place of a default that it has not (a text as `<its question>`, a number as its
 *   smallest value or 0, a switch as no, a choice as its first), which the window says.
 *
 * Both windows are native windows of the workflows, so one is waited for at a time with every other (`hold`). A stop, a private session or the switch turned off ends the signal of the one that is open: Electron cannot
 * close a window of this kind, so Windows keeps it on the screen, and a path that is chosen in it afterwards is not used (and the file is not read, nor written). The read of the file is made under the same slot, so that a stop
 * that comes while it is read is a stop of the import, and the window of confirmation does not open after it.
 */
import { failureForLog } from '@shared/failure';
import {
  parseWorkflowFile,
  resolveParams,
  WORKFLOW_LIMITS,
  workflowFileText,
  type Param,
  type ParamValues,
  type Sha256,
  type Workflow,
} from '@shared/hive/workflow';
import type { WorkflowExportAnswer, WorkflowImportAnswer } from '@shared/hive/workflowTransfer';
import { reviewWorkflow, type DescribeStep } from '@shared/hive/workflowReview';
import { isWorkflowId, type SaveOutcome } from '@shared/hive/workflowStore';
import type { Logger } from '@shared/logger';
import { importConfirmation, type ConfirmPage } from './confirmation';
import type { Confirmed, ConfirmOwner } from './confirmer';
import type { StoredWorkflow } from './ports';

/** The windows of Windows in which the user names a file, and the file itself. */
export interface TransferPorts {
  /** The save window, with this name proposed. The path that the user chose, or null when they closed the window. It never throws, and a signal that ends closes the window (null). */
  chooseToSave(proposed: string, signal: AbortSignal): Promise<string | null>;
  /** The open window. The path that the user chose, or null when they closed the window. */
  chooseToOpen(signal: AbortSignal): Promise<string | null>;
  /** The text of the file, when it is no more than `maxBytes` of UTF-8; `too-large` when it is more, `unreadable` when it cannot be read. */
  read(
    path: string,
    maxBytes: number,
  ): Promise<{ ok: true; text: string } | { ok: false; reason: 'too-large' | 'unreadable' }>;
  /**
   * Writes the text to the file, in one piece. False when it could not be, and when `stopped` said so before it was put in place: it is asked right before every try to replace the file, so a stop
   * while the text is written or while a held file is waited for leaves the old file as it was.
   */
  write(path: string, text: string, stopped?: () => boolean): Promise<boolean>;
}

/** What the open window and the read of the file give under the one slot: nothing (the window was closed, or a stop, a private session or the switch came), or what was read. */
type Opened = Awaited<ReturnType<TransferPorts['read']>> | null;

export interface WorkflowTransferDeps {
  store: {
    get(id: string): StoredWorkflow | null;
    readonly generation: number;
    save(workflow: Workflow): Promise<SaveOutcome>;
  };
  describe: DescribeStep;
  confirmer: {
    ask(pages: readonly ConfirmPage[], owner: ConfirmOwner): Promise<Confirmed>;
    /** Runs the work of a native window (the one that names a file) under the one slot: not held when a window is open, and the signal ends when the mode changes or a stop is made. */
    hold<T>(
      work: (signal: AbortSignal) => Promise<T>,
    ): Promise<{ held: true; value: T } | { held: false }>;
  };
  ports: TransferPorts;
  sha256: Sha256;
  enabled: () => boolean;
  isPrivate: () => boolean;
  logger: Logger;
}

/** A name that Windows reads as a device whatever follows it (`Con.workflow.json` is the console), so a file of that name is never proposed. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** A name for the file that Windows accepts and a person can read: the name of the workflow with what a file name cannot hold taken out, and `.json`. */
export function fileNameOf(name: string): string {
  const plain = Array.from(name)
    .map((character) => (/[\p{L}\p{N} _.-]/u.test(character) ? character : ' '))
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
    .slice(0, 60)
    .trim();
  const stem = plain === '' ? 'workflow' : plain;
  return `${DEVICE_NAME.test((stem.split('.')[0] ?? '').trim()) ? '_' : ''}${stem}.workflow.json`;
}

/** What a parameter is given for the review that comes before a workflow is kept: its default, or what it asks for in the place of one (a number within its limits, the first choice, no, `<label>`). */
export function valuesForReview(params: readonly Param[]): ParamValues {
  const values: Record<string, string | number | boolean> = {};
  for (const param of params) {
    if (param.default !== undefined) {
      values[param.name] = param.default;
      continue;
    }
    switch (param.type) {
      case 'boolean':
        values[param.name] = false;
        break;
      case 'number': {
        const low = param.min ?? 0;
        values[param.name] = param.max !== undefined && low > param.max ? param.max : low;
        break;
      }
      case 'choice':
        values[param.name] = param.options[0] ?? '';
        break;
      default:
        values[param.name] = `<${param.label}>`.slice(
          0,
          param.maxChars ?? WORKFLOW_LIMITS.textChars,
        );
    }
  }
  return values;
}

export class WorkflowTransfer {
  /** How many stops there were: what a transfer was about to do before one is not done after it. */
  private stops = 0;
  /** How many times the workflows were seen to be off: a transfer that was under way then stays cancelled when they are on again. */
  private offs = 0;

  constructor(private readonly deps: WorkflowTransferDeps) {}

  /** A stop (Esc, "stop"): a transfer that is under way does nothing more. The picker or the window that is open is closed by the confirmer. */
  stopped(): void {
    this.stops += 1;
  }

  /** The switch or a private session changed. */
  modeChanged(): void {
    if (!this.deps.enabled()) this.offs += 1;
  }

  private allowed(): boolean {
    return this.deps.enabled() && !this.deps.isPrivate();
  }

  /** Writes the workflow `id` to the file that the user names in the save window. The path is the user's, and so is the choice to replace a file that is there (the window asks). */
  async exportWorkflow(id: string): Promise<WorkflowExportAnswer> {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
      if (record === null) return { ok: false, reason: 'missing' };
      const text = workflowFileText(record.workflow, this.deps.sha256);
      const stops = this.stops;
      const offs = this.offs;
      const switchedOff = (): boolean => this.offs !== offs || !this.deps.enabled();
      const held = await this.deps.confirmer.hold((signal) =>
        this.deps.ports.chooseToSave(fileNameOf(record.workflow.name), signal),
      );
      if (!held.held) return { ok: false, reason: 'busy' };
      const chosen = held.value;
      if (chosen === null) return { ok: false, reason: switchedOff() ? 'changed' : 'declined' };
      if (switchedOff()) return { ok: false, reason: 'changed' };
      if (this.stops !== stops) return { ok: false, reason: 'declined' };
      const stopped = (): boolean => this.stops !== stops || switchedOff();
      if (await this.deps.ports.write(chosen, text, stopped)) return { ok: true };
      // Nothing was replaced when the write gave up because of a stop or the switch.
      if (this.stops !== stops) return { ok: false, reason: 'declined' };
      return { ok: false, reason: switchedOff() ? 'changed' : 'failed' };
    } catch (error) {
      this.deps.logger.error('A workflow could not be exported', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  /** Brings in the file that the user names in the open window, and keeps what comes of it when the user confirms every step in a window of Windows. */
  async importWorkflow(): Promise<WorkflowImportAnswer> {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      const stops = this.stops;
      const held = await this.deps.confirmer.hold(async (signal): Promise<Opened> => {
        const chosen = await this.deps.ports.chooseToOpen(signal);
        // A path that was chosen after a stop, a private session or the switch is not used, and the file is not read: nor is one that is read when the signal ends while it is.
        if (chosen === null || signal.aborted || !this.allowed()) return null;
        const read = await this.deps.ports.read(chosen, WORKFLOW_LIMITS.fileBytes);
        return signal.aborted ? null : read;
      });
      if (!held.held) return { ok: false, reason: 'busy' };
      if (held.value === null || !this.allowed()) {
        return { ok: false, reason: this.allowed() ? 'declined' : 'changed' };
      }
      if (this.stops !== stops) return { ok: false, reason: 'declined' };

      const read = held.value;
      if (!read.ok) return { ok: false, reason: read.reason };
      const parsed = parseWorkflowFile(read.text, this.deps.sha256);
      if (!parsed.ok) {
        return {
          ok: false,
          reason: parsed.problems.some((one) => one.code === 'too-big')
            ? 'too-large'
            : 'not-a-workflow',
        };
      }
      const resolved = resolveParams(parsed.workflow, valuesForReview(parsed.workflow.params));
      if (!resolved.ok) return { ok: false, reason: 'not-a-workflow' };
      const review = reviewWorkflow(parsed.workflow, resolved.values, this.deps.describe);
      const confirmation = importConfirmation(
        review,
        parsed.workflow.params.some((param) => param.default === undefined),
      );
      if (!confirmation.ok) return { ok: false, reason: confirmation.reason };

      const generation = this.deps.store.generation;
      const answer = await this.deps.confirmer.ask(confirmation.pages, 'settings');
      if (answer === 'busy') return { ok: false, reason: 'busy' };
      const same = this.allowed() && this.deps.store.generation === generation;
      if (answer === 'no') return { ok: false, reason: same ? 'declined' : 'changed' };
      if (!same) return { ok: false, reason: 'changed' };
      if (this.stops !== stops) return { ok: false, reason: 'declined' };

      const outcome = await this.deps.store.save(parsed.workflow);
      // A stop while it waited for its turn or for the file kept it from being kept: that is what the stop asked for.
      if (outcome.outcome === 'failed' && this.stops !== stops) {
        return { ok: false, reason: 'declined' };
      }
      switch (outcome.outcome) {
        case 'saved':
        case 'unchanged':
          return { ok: true, id: outcome.id, kept: outcome.outcome };
        case 'private':
          return { ok: false, reason: 'private' };
        case 'full':
        case 'unknown':
          return { ok: false, reason: outcome.outcome };
        case 'unreadable':
        case 'failed':
          return { ok: false, reason: 'failed' };
        default:
          return {
            ok: false,
            reason: outcome.outcome === 'invalid' ? 'not-a-workflow' : 'needs-repair',
          };
      }
    } catch (error) {
      this.deps.logger.error('A workflow could not be brought in', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }
}
