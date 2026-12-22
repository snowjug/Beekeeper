import { vi } from 'vitest';
import type {
  ApplyOutcome,
  Asker,
  FileChanges,
  HoldReason,
  LastChange,
  PlanOutcome,
  SurveyOutcome,
  UndoOutcome,
} from '@main/hive/tools/files/changes/engine';
import type { FolderSurvey } from '@main/hive/tools/files/changes/survey';
import type { FilePlan } from '@main/hive/tools/files/changes/types';
import type { FileChangesService } from '@main/hive/tools/services';
import { DOWNLOADS, NOW } from './changesHarness';

/** A plan for a folder as people have one: seven files into six folders, with a few things left alone. */
export const SAMPLE_PLAN: FilePlan = {
  id: 'plan-1',
  kind: 'organize',
  strategy: 'by kind of file',
  root: DOWNLOADS,
  rootReal: DOWNLOADS,
  moves: [
    ['Q3 report.docx', 'Documents'],
    ['budget.xlsx', 'Spreadsheets'],
    ['holiday.jpg', 'Images'],
    ['cat.png', 'Images'],
    ['setup.exe', 'Installers'],
    ['backup.zip', 'Archives'],
    ['mystery.xyz', 'Other'],
  ].map(([name, folder], index) => ({
    from: `${DOWNLOADS}\\${name ?? ''}`,
    to: `${DOWNLOADS}\\${folder ?? ''}\\${name ?? ''}`,
    folder: folder ?? '',
    was: { id: `v:${String(index)}`, sizeBytes: 1000, modifiedAt: NOW - 86_400_000 },
  })),
  folders: [
    { name: 'Documents', exists: false, count: 1 },
    { name: 'Spreadsheets', exists: false, count: 1 },
    { name: 'Images', exists: true, count: 2 },
    { name: 'Installers', exists: false, count: 1 },
    { name: 'Archives', exists: false, count: 1 },
    { name: 'Other', exists: false, count: 1 },
  ],
  skipped: [
    { name: 'Projects', why: 'folder' },
    { name: '.profile', why: 'hidden' },
  ],
  skippedCount: { folder: 1, hidden: 1 },
  looked: 9,
  capped: false,
  createdAt: NOW,
};

export interface FakeChangesOptions {
  unavailable?: HoldReason | null;
  folders?: string[];
  /** Whether the user has rules for sorting Downloads. */
  hasRules?: boolean;
  plan?: PlanOutcome;
  /** What `planRename` answers; a plan that renames files of Downloads when it is not set. */
  planRename?: PlanOutcome;
  /** What `survey` answers; a look at Downloads with images, documents and an archive when it is not set. */
  survey?: SurveyOutcome;
  apply?: ApplyOutcome;
  undo?: UndoOutcome;
  last?: LastChange | null | (() => LastChange | null);
}

/** A plan that renames three files of Downloads: photos that get the name of a holiday. */
export const RENAME_PLAN: FilePlan = {
  id: 'plan-2',
  kind: 'rename',
  strategy: '',
  steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
  root: DOWNLOADS,
  rootReal: DOWNLOADS,
  moves: ['1', '2', '3'].map((number, index) => ({
    from: `${DOWNLOADS}\\IMG_${number}.jpg`,
    to: `${DOWNLOADS}\\Holiday_${number}.jpg`,
    folder: '',
    was: { id: `v:${String(index)}`, sizeBytes: 1000, modifiedAt: NOW - 86_400_000 },
  })),
  folders: [],
  skipped: [],
  skippedCount: {},
  looked: 3,
  capped: false,
  createdAt: NOW,
};

/** What a look at Downloads found: seven images of one month, five documents and an archive of others. */
export const SAMPLE_SURVEY: FolderSurvey = {
  root: DOWNLOADS,
  files: 13,
  left: { folder: 1, hidden: 1 },
  ways: [
    {
      strategy: 'kind',
      folders: [
        { name: 'Images', count: 7 },
        { name: 'Documents', count: 5 },
        { name: 'Archives', count: 1 },
      ],
    },
    {
      strategy: 'month',
      folders: [
        { name: '2026-10', count: 8 },
        { name: '2026-11', count: 5 },
      ],
    },
    {
      strategy: 'kind-and-month',
      folders: [
        { name: 'Images\\2026-10', count: 7 },
        { name: 'Documents\\2026-11', count: 5 },
        { name: 'Archives\\2026-10', count: 1 },
      ],
    },
  ],
  ruled: 0,
  capped: false,
  moveCap: 500,
};

/** The service that the commands of the bar use for changing files, with spies and the answers that a test sets. */
export function fakeChanges(options: FakeChangesOptions = {}) {
  const plan = vi.fn(
    (
      _request: Parameters<FileChanges['plan']>[0],
      _owner: string,
      _signal: AbortSignal,
      _asker?: Asker,
    ) => Promise.resolve<PlanOutcome>(options.plan ?? { ok: true, plan: SAMPLE_PLAN }),
  );
  const planRename = vi.fn(
    (
      _request: Parameters<FileChanges['planRename']>[0],
      _owner: string,
      _signal: AbortSignal,
      _asker?: Asker,
    ) => Promise.resolve<PlanOutcome>(options.planRename ?? { ok: true, plan: RENAME_PLAN }),
  );
  const survey = vi.fn((_folder: string, _signal: AbortSignal) =>
    Promise.resolve<SurveyOutcome>(options.survey ?? { ok: true, survey: SAMPLE_SURVEY }),
  );
  const apply = vi.fn((_id: string, _owner: string, _signal: AbortSignal, _asker?: Asker) =>
    Promise.resolve<ApplyOutcome>(
      options.apply ?? {
        ok: true,
        batchId: 'batch-1',
        moved: 7,
        skipped: 0,
        failed: 0,
        stoppedBy: null,
        folders: ['Documents', 'Spreadsheets', 'Images', 'Installers', 'Archives', 'Other'],
        undoable: true,
      },
    ),
  );
  const undo = vi.fn((_batchId: string, _signal: AbortSignal) =>
    Promise.resolve<UndoOutcome>(
      options.undo ?? { ok: true, restored: 7, left: 0, stoppedBy: null },
    ),
  );
  const service: FileChangesService = {
    unavailable: () => options.unavailable ?? null,
    folders: () => options.folders ?? ['Documents', 'Downloads', 'Pictures'],
    hasRules: () => options.hasRules ?? false,
    plan,
    planRename,
    survey,
    apply,
    undo,
    peek: () => null,
    lastChange: () => {
      const last = options.last;
      if (typeof last === 'function') return last();
      return last === undefined
        ? { id: 'batch-7', kind: 'organize', at: NOW, root: DOWNLOADS, files: 7 }
        : last;
    },
  };
  return { service, plan, planRename, survey, apply, undo };
}
