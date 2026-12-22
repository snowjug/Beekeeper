/**
 * The saved report (DO-15) as the Queen has it: asked for, the checks are made, Guardian asks before the file is written, and what is written is what was checked; nothing is saved in a
 * private session, after a "no", before a check, or once what was found is forgotten.
 */
import { describe, expect, it } from 'vitest';
import { QUEEN_ONLY_TOOLS } from '@shared/hive/agents/kits';
import { wantsDoctor } from '@shared/hive/doctor/intent';
import { createDoctorTools } from '@main/hive/doctor/tools';
import type { ReportStore } from '@main/hive/doctor/ports';
import { queenWorld } from '../agents/support/queen';
import { asks, says, textOf, type Turn } from '../agents/support/world';
import { setup } from './support';

const FOLDER = 'C:\\Users\\me\\Documents\\Beekeeper\\Reports';

function world(
  turns: readonly Turn[],
  extra: { folder?: string; isPrivate?: boolean; fail?: boolean } = {},
) {
  const s = setup();
  const saved: Array<{ name: string; text: string }> = [];
  const reports: ReportStore = {
    folder: () => extra.folder ?? FOLDER,
    save: (name, text_) => {
      if (extra.fail === true) return Promise.reject(new Error('the disk is full'));
      saved.push({ name, text: text_ });
      return Promise.resolve(`${extra.folder ?? FOLDER}\\${name}`);
    },
  };
  const built = queenWorld({
    turns,
    ...(extra.isPrivate === undefined ? {} : { isPrivate: extra.isPrivate }),
    families: [createDoctorTools({ service: s.service, enabled: () => s.state.enabled, reports })],
  });
  return { ...built, s, saved };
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

  it('says when the folder is one that OneDrive syncs', async () => {
    const w = world([asks('check_pc', {}), asks('save_report', {}), says('Saved.')], {
      folder: 'C:\\Users\\me\\OneDrive\\Documents\\Beekeeper\\Reports',
    });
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
