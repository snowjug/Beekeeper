/**
 * The saved report (DO-15) as the Queen has it: asked for, the checks are made, Guardian asks before the file is written, and what is written is what was checked; nothing is saved in a
 * private session, after a "no", before a check, or once what was found is forgotten.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isGuideOnly } from '@shared/guardian/policy';
import { QUEEN_ONLY_TOOLS } from '@shared/hive/agents/kits';
import { describeReportStays } from '@shared/hive/doctor/describe';
import { wantsDoctor } from '@shared/hive/doctor/intent';
import type { Settings } from '@shared/settings';
import { createDoctor } from '@main/doctor';
import { createReportStore, DISK_REPORT_FILES } from '@main/doctor/reportStore';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { ReportStays, type ReportStore } from '@main/hive/doctor/ports';
import { createLazyDrivePort } from '@main/system/drives';
import { createFakeLogger } from '../../commands/helpers';
import { childProcessError, fakeExec, successReply } from '../../system/support';
import { queenWorld } from '../agents/support/queen';
import { asks, says, textOf, type Turn } from '../agents/support/world';
import { setup } from './support';

const FOLDER = 'C:\\Users\\me\\Documents\\Beekeeper\\Reports';

function world(
  turns: readonly Turn[],
  extra: {
    folder?: string;
    isPrivate?: boolean;
    fail?: boolean;
    store?: ReportStore;
    notify?: (notice: { title: string; body: string }) => void;
  } = {},
) {
  const s = setup();
  const saved: Array<{ name: string; text: string }> = [];
  const reports: ReportStore = extra.store ?? {
    folder: () => extra.folder ?? FOLDER,
    save: (name, text_) => {
      if (extra.fail === true) return Promise.reject(new Error('the disk is full'));
      saved.push({ name, text: text_ });
      return Promise.resolve(`${extra.folder ?? FOLDER}\\${name}`);
    },
  };
  /** A private session that begins after the request, which its own privacy does not know of. */
  const session = { private: false };
  const late: { settings?: Settings } = {};
  const built = queenWorld({
    turns,
    ...(extra.isPrivate === undefined ? {} : { isPrivate: extra.isPrivate }),
    families: [
      createDoctorTools({
        service: s.service,
        enabled: () => s.state.enabled,
        reports,
        privateNow: () => session.private,
        mayChange: () => late.settings === undefined || !isGuideOnly(late.settings.guardian),
        ...(extra.notify === undefined ? {} : { notify: extra.notify }),
      }),
    ],
  });
  late.settings = built.settings;
  return { ...built, s, saved, session };
}

const REQUEST = 'why is my pc slow, and save a report of what you found';

const last = (w: ReturnType<typeof world>): string =>
  w.requests.at(-1)?.messages.map(textOf).join('\n') ?? '';

describe('a report of what the doctor found', () => {
  it('is a request of the doctor', () => {
    for (const request of [
      'save a diagnostic report',
      'write a report of what you found',
      'create a pc report',
    ]) {
      expect(wantsDoctor(request), request).toBe(true);
    }
    expect(wantsDoctor('write a report about the french revolution')).toBe(false);
  });

  it('is written after the checks, once the user says yes, and holds what was checked', async () => {
    const w = world([asks('check_pc', {}), asks('save_report', {}), says('I saved it.')]);
    await w.say(REQUEST);
    expect(w.approvals.asked.map((asked) => asked.prompt.title)).toContain(
      'Save a diagnostic report in your Documents folder',
    );
    const question = w.approvals.asked.at(-1)?.prompt;
    expect(question?.detail).toContain('Documents\\Beekeeper\\Reports\\Beekeeper report ');
    expect(question?.detail).not.toContain('C:\\Users');
    expect(w.saved).toHaveLength(1);
    expect(w.saved[0]?.name).toMatch(/^Beekeeper report \d{4}-\d{2}-\d{2} \d{6}\.md$/);
    expect(w.saved[0]?.text).toContain('Memory is almost full');
    expect(w.saved[0]?.text).toContain('mem.used');
    // The model is told where it is, without the name of the account.
    expect(last(w)).toContain('Documents\\Beekeeper\\Reports.');
    expect(last(w)).not.toContain('C:\\Users');
  });

  it('is not written before anything was checked, after a no, or when it cannot be written', async () => {
    const early = world([asks('save_report', {}), says('Nothing yet.')]);
    await early.say(REQUEST);
    expect(last(early)).toContain('Nothing has been checked for this request yet');
    expect(early.saved).toEqual([]);

    const refused = world([asks('check_pc', {}), asks('save_report', {}), says('All right.')]);
    refused.approvals.autoAnswer = null;
    refused.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title.startsWith('Save') ? 'declined' : 'approved');
    await refused.say(REQUEST);
    expect(refused.saved).toEqual([]);

    const full = world([asks('check_pc', {}), asks('save_report', {}), says('Sorry.')], {
      fail: true,
    });
    await full.say(REQUEST);
    expect(last(full)).toContain('could not be written');
  });

  it('is not written in a private session, or after what was found is forgotten', async () => {
    const secret = world([asks('check_pc', {}), asks('save_report', {}), says('No.')], {
      isPrivate: true,
    });
    await secret.say(REQUEST);
    expect(secret.saved).toEqual([]);
    expect(last(secret)).toContain('In a private session nothing is saved');

    const late = world([asks('check_pc', {}), asks('save_report', {}), says('Too late.')]);
    late.approvals.autoAnswer = null;
    late.approvals.onAsk = (asked) => {
      if (asked.prompt.title.startsWith('Save')) late.s.clock.advance(31 * 60_000);
      asked.answer('approved');
    };
    await late.say(REQUEST);
    expect(late.saved).toEqual([]);
    expect(late.requests.at(-1)?.messages.map(textOf).join('\n')).toContain('is forgotten now');
  });

  // c-sec 075047 F1: what may be written is asked again right before the file is made, not only when the question was answered.
  it.each<[string, (w: ReturnType<typeof world>) => void]>([
    ['Stop is pressed', (w) => w.stop.trigger('ui')],
    ['read-only mode is switched on', (w) => (w.settings.guardian.readOnly = true)],
    ['“Suggest only” is switched on', (w) => (w.settings.guardian.autonomy = 'suggest')],
    ['the doctor is switched off', (w) => (w.s.state.enabled = false)],
    ['a private session begins', (w) => (w.session.private = true)],
  ])('makes no file when %s while the folder is looked at', async (_, happens) => {
    const documents = await mkdtemp(join(tmpdir(), 'beekeeper-report-'));
    try {
      const made: string[] = [];
      const settled: Array<Promise<unknown>> = [];
      let looked = false;
      const late: { w?: ReturnType<typeof world> } = {};
      const disk = createReportStore({
        documents: () => documents,
        files: {
          ...DISK_REPORT_FILES,
          lstat: (path) => {
            if (!looked && late.w !== undefined) {
              looked = true;
              happens(late.w);
            }
            return DISK_REPORT_FILES.lstat(path);
          },
          create: (path) => {
            made.push(path);
            return DISK_REPORT_FILES.create(path);
          },
        },
      });
      const store: ReportStore = {
        // What Guardian is shown is a Documents folder as a user has one: the temporary folder of a Windows lies under AppData, by a short name (RUNNER~1), and Guardian lets
        // nothing be written there.
        folder: () => FOLDER,
        save: (name, text_, guard) => {
          const saving = disk.save(name, text_, guard);
          // A stop ends the task before the write is over: it is waited for here.
          settled.push(saving.catch(() => undefined));
          return saving;
        },
      };
      late.w = world([asks('check_pc', {}), asks('save_report', {}), says('No.')], { store });
      await late.w.say(REQUEST);
      await Promise.all(settled);
      expect(looked).toBe(true);
      expect(made).toEqual([]);
    } finally {
      await rm(documents, { recursive: true, force: true });
    }
  });

  // c-sec 075047 F2: a private session that begins while the question is up.
  it('is not written when a private session begins while the user is asked', async () => {
    const w = world([asks('check_pc', {}), asks('save_report', {}), says('No.')]);
    w.approvals.autoAnswer = null;
    w.approvals.onAsk = (asked) => {
      if (asked.prompt.title.startsWith('Save')) w.session.private = true;
      asked.answer('approved');
    };
    await w.say(REQUEST);
    expect(w.saved).toEqual([]);
    expect(last(w)).toContain('In a private session nothing is saved');
  });

  // Phase gate code review, c-adv 164344 F1: a stop, even one that comes just after the failure, drops the answer, so a report that stays is always told by a notice too.
  it.each(['during the write', 'just after it failed'])(
    'tells by a notice of a report that could not be removed when a stop comes %s',
    async (when) => {
      const told: string[] = [];
      const late: { w?: ReturnType<typeof world> } = {};
      const store: ReportStore = {
        folder: () => FOLDER,
        save: () => {
          const failing = Promise.reject(new ReportStays('Beekeeper report.md'));
          if (when === 'during the write') late.w?.stop.trigger('ui');
          else void failing.catch(() => queueMicrotask(() => late.w?.stop.trigger('ui')));
          return failing;
        },
      };
      late.w = world([asks('check_pc', {}), asks('save_report', {}), says('Sorry.')], {
        store,
        notify: (notice) => told.push(notice.body),
      });
      await late.w.say(REQUEST);
      await vi.waitFor(() => expect(told).toEqual([describeReportStays('Beekeeper report.md')]));
    },
  );

  // c-cor 075205 F1: the name that the file got is the name that is told.
  it('says the name that the file got, when one of that name was there', async () => {
    const w = world([asks('check_pc', {}), asks('save_report', {}), says('Saved.')], {
      store: {
        folder: () => FOLDER,
        save: (name) => Promise.resolve(`${FOLDER}\\${name.replace('.md', ' (2).md')}`),
      },
    });
    await w.say(REQUEST);
    expect(last(w)).toMatch(/Saved the report "Beekeeper report [0-9 -]+ \(2\)\.md"/);
  });

  it('says when the folder is one that OneDrive syncs', async () => {
    const w = world([asks('check_pc', {}), asks('save_report', {}), says('Saved.')], {
      folder: 'C:\\Users\\me\\OneDrive\\Documents\\Beekeeper\\Reports',
    });
    await w.say(REQUEST);
    expect(w.approvals.asked.at(-1)?.prompt.detail).toContain('synced with OneDrive');
  });

  // c-win 143230 F3: what kind of drive Documents is on is found out with the check, so it is known when the report is asked about, even right after Documents moved.
  it('says when the folder is on a mapped drive that Documents moved to since Beekeeper started', async () => {
    let documents = 'C:\\Users\\me\\Documents';
    const disk = createReportStore({
      documents: () => documents,
      drives: { kindOf: (root) => Promise.resolve(root === 'Z:\\' ? 'remote' : 'local') },
    });
    documents = 'Z:\\Documents';
    const w = world([asks('check_pc', {}), asks('save_report', {}), says('Saved.')], {
      store: {
        folder: () => FOLDER,
        look: () => disk.look?.() ?? Promise.resolve(),
        remote: () => disk.remote?.() === true,
        save: (name) => Promise.resolve(`${FOLDER}\\${name}`),
      },
    });
    await w.say(REQUEST);
    expect(w.approvals.asked.at(-1)?.prompt.detail).toContain('is on a network drive');
  });

  // c-sec 205909 F1: the report goes to the folder that the question named, and nowhere else, though Documents moved while it was up.
  it('writes into the folder that the question named, though Documents moved while the user was asked', async () => {
    let folder = FOLDER;
    const written: Array<string | undefined> = [];
    const w = world([asks('check_pc', {}), asks('save_report', {}), says('Saved.')], {
      store: {
        folder: () => folder,
        save: (name, _text, _guard, into) => {
          written.push(into);
          return Promise.resolve(`${into ?? folder}\\${name}`);
        },
      },
    });
    w.approvals.autoAnswer = null;
    w.approvals.onAsk = (asked) => {
      if (asked.prompt.title.startsWith('Save')) {
        folder = 'Z:\\Users\\me\\Documents\\Beekeeper\\Reports';
      }
      asked.answer('approved');
    };
    await w.say(REQUEST);
    expect(written).toEqual([FOLDER]);
  });

  // c-sec 215840 F1: the permission to look can go while the check still waits for where Documents is; what was read is then told to no one.
  it.each<[string, (w: ReturnType<typeof world>) => void]>([
    ['the permission to look is taken away', (w) => w.s.service.revoke()],
    [
      'the doctor is switched off and on again',
      (w) => {
        w.s.state.enabled = false;
        w.s.service.disable();
        w.s.state.enabled = true;
      },
    ],
  ])('tells no model what a check read when %s while Documents is looked up', async (_, revoke) => {
    const late: { w?: ReturnType<typeof world> } = {};
    late.w = world([asks('check_pc', {}), says('Done.')], {
      store: {
        folder: () => FOLDER,
        look: () =>
          new Promise((resolve) =>
            setImmediate(() => {
              if (late.w !== undefined) revoke(late.w);
              resolve();
            }),
          ),
        save: (name) => Promise.resolve(`${FOLDER}\\${name}`),
      },
    });
    await late.w.say(REQUEST);
    expect(late.w.requests).toHaveLength(2);
    expect(last(late.w)).not.toContain('mem.used');
    expect(last(late.w)).toContain('The check was stopped');
  });

  // c-win 204845 F1, through the doctor as the app puts it together: the check asks Windows where Documents is, and the question is about that folder.
  it('asks Windows where Documents is with the check, and says when that is on a network drive', async () => {
    const exec = fakeExec(({ args }) => {
      if ((args[args.indexOf('-File') + 1] ?? '').endsWith('doctor-documents.ps1')) {
        return { stdout: successReply({ path: 'Z:\\Users\\me\\Documents' }), stderr: '' };
      }
      throw childProcessError({ code: 'ENOENT' });
    });
    const doctor = createDoctor({
      resourcesDir: 'C:\\resources',
      logger: createFakeLogger(),
      enabled: () => true,
      selfPids: () => [],
      selfName: 'Beekeeper',
      newId: () => 'd1',
      exec: exec.exec,
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      documents: () => 'C:\\Users\\me\\Documents',
      // Windows answers about a drive later, after the model may have planned its next step (c-sec 205909 F1).
      drives: {
        kindOf: (root) =>
          new Promise((resolve) =>
            setImmediate(() => resolve(root === 'Z:\\' ? 'remote' : 'local')),
          ),
      },
    });
    const w = queenWorld({
      turns: [asks('check_pc', {}), asks('save_report', {}), says('All right.')],
      families: [doctor.family],
    });
    w.approvals.autoAnswer = null;
    w.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title.startsWith('Save') ? 'declined' : 'approved');
    await w.say(REQUEST);
    const question = w.approvals.asked.at(-1)?.prompt;
    expect(question?.title).toBe('Save a diagnostic report in your Documents folder');
    expect(question?.detail).toContain('is on a network drive');
    // The look ends with the step's stop (c-cor 215416 F2).
    const asked = exec.calls.find((call) => call.args.join(' ').includes('doctor-documents.ps1'));
    expect(asked?.options?.signal).toBeDefined();
  });

  // c-adv 221155 F3: where Windows cannot be asked what drive Documents is on, the question says so rather than take it for a disk of this PC.
  it('says when it cannot be told what drive Documents is on', async () => {
    const disk = createReportStore({
      documents: () => 'C:\\Users\\me\\Documents',
      current: () => Promise.resolve('Z:\\Documents'),
      drives: createLazyDrivePort({
        platform: 'win32',
        load: () => Promise.reject(new Error('native module unavailable')),
      }),
    });
    const s = setup();
    const w = queenWorld({
      turns: [asks('check_pc', {}), asks('save_report', {}), says('All right.')],
      families: [createDoctorTools({ service: s.service, enabled: () => true, reports: disk })],
    });
    w.approvals.autoAnswer = null;
    w.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title.startsWith('Save') ? 'declined' : 'approved');
    await w.say(REQUEST);
    expect(w.approvals.asked.at(-1)?.prompt.detail).toContain(
      'Whether your Documents folder is on a network drive could not be told.',
    );
  });

  // c-sec 224812 F1: a junction from Documents into OneDrive syncs what is saved there, though the path itself names no OneDrive.
  it('says that a report goes to OneDrive when a link leads Documents there', async () => {
    const disk = createReportStore({
      documents: () => 'C:\\Users\\me\\Documents',
      drives: { kindOf: () => Promise.resolve('local') },
      readLink: (path) =>
        path === 'C:\\Users\\me\\Documents'
          ? Promise.resolve('C:\\Users\\me\\OneDrive\\Documents')
          : Promise.reject(Object.assign(new Error('not a link'), { code: 'EINVAL' })),
    });
    const s = setup();
    const w = queenWorld({
      turns: [asks('check_pc', {}), asks('save_report', {}), says('All right.')],
      families: [createDoctorTools({ service: s.service, enabled: () => true, reports: disk })],
    });
    w.approvals.autoAnswer = null;
    w.approvals.onAsk = (asked) =>
      asked.answer(asked.prompt.title.startsWith('Save') ? 'declined' : 'approved');
    await w.say(REQUEST);
    expect(w.approvals.asked.at(-1)?.prompt.detail).toContain('synced with OneDrive');
  });

  it('is the Queen’s alone, and there is no such tool without a folder to save to', () => {
    expect(QUEEN_ONLY_TOOLS).toContain('save_report');
    const s = setup();
    const family = createDoctorTools({ service: s.service, enabled: () => true });
    expect(family.tools.map((tool) => tool.name)).not.toContain('save_report');
  });
});
