/**
 * The question about a step and the step: for any text that the alphabet of `support/unseenText` can make, the text that the question shows is the text that is done (a note that is saved), apart from the
 * blanks that every question puts on one line, or the step is refused. Through the real note tool and the real gate, with a user that is a function. A failure says the seed that made the text:
 * BEEKEEPER_SEED=<seed> BEEKEEPER_RUNS=1.
 */
import { describe, expect } from 'vitest';
import { GuardianSchema } from '@shared/guardian/policy';
import { hasUnseen } from '@shared/guardian/text';
import { AuditLog } from '@main/guardian/audit';
import { Guardian, type GateRequest } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { COMMAND_TOOLS } from '@main/hive/tools/commandTools';
import { NOW } from '../../commands/helpers';
import { FakeApprovals } from '../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../guardian/support';
import { propertyAsync } from '../../../support/property';
import { anyText, hiddenText, seenText } from '../../../support/unseenText';

/** What a question does to a text by design, as `\s` has it with the three hidden characters that it takes for blanks put back: a run of blanks is one space, and there is none at the ends. */
const lineOf = (text: string): string =>
  text.replace(/[^\S\v\f\ufeff]+/g, ' ').replace(/^ | $/g, '');

/** Whether a note may not have the character: a control character of any kind but the line break and the tab. */
const isControl = (character: string): boolean => {
  const code = character.codePointAt(0) ?? 0;
  return (code < 0x20 && code !== 0x0a && code !== 0x09) || (code >= 0x7f && code <= 0x9f);
};

function setup() {
  const approvals = new FakeApprovals();
  approvals.autoAnswer = 'declined';
  const guardian = new Guardian({
    settings: () => GuardianSchema.parse({}),
    audit: new AuditLog({ storage: new MemoryAuditStorage(), now: () => NOW.getTime() }),
    stop: new EmergencyStop(),
    approvals,
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  return { approvals, task: guardian.beginTask({ taskId: 't', actor: 'queen' }) };
}

/** What Guardian says in a question about the step of a note, before the text: the same for every text. */
async function says(): Promise<string> {
  const { approvals, task } = setup();
  await task.authorize({
    kind: 'note.write',
    summary: 'Save a note',
    detail: 'x',
    detailIsWhole: true,
  });
  return (approvals.asked[0]?.prompt.detail ?? '').slice(0, -2);
}

const note = (detail: string): GateRequest => ({
  kind: 'note.write',
  summary: 'Save a note',
  detail,
  detailIsWhole: true,
});

const addNote = COMMAND_TOOLS.find((tool) => tool.name === 'add_note');

describe('the question about the text of a note, for any text', () => {
  propertyAsync(
    'shows the text that the gate was given, or refuses it for a character that is not seen',
    async (random) => {
      const text = random.chance(0.15) ? hiddenText(random) : anyText(random);
      const { approvals, task } = setup();
      const result = await task.authorize(note(text));
      if (hasUnseen(text)) {
        expect(result).toMatchObject({ status: 'denied', decision: { code: 'unseen-text' } });
        expect(approvals.asked).toHaveLength(0);
        return;
      }
      expect(approvals.asked).toHaveLength(1);
      const shown = approvals.asked[0]?.prompt.detail ?? '';
      const prefix = await says();
      expect(shown).toBe(lineOf(text) === '' ? prefix : `${prefix} ${lineOf(text)}`);
    },
  );

  propertyAsync('shows a text in which a reader sees everything, whole', async (random) => {
    const text = seenText(random);
    const { approvals, task } = setup();
    await task.authorize(note(text));
    expect(approvals.asked).toHaveLength(1);
    const shown = approvals.asked[0]?.prompt.detail ?? '';
    expect(shown.endsWith(lineOf(text))).toBe(true);
  });

  propertyAsync(
    'puts the title of a step as it puts the text: nothing in it that is not seen, and the words themselves when all of them are',
    async (random) => {
      const summary = anyText(random);
      const { approvals, task } = setup();
      await task.authorize({ kind: 'note.write', summary });
      if (summary.trim() === '') {
        expect(approvals.asked).toHaveLength(0);
        return;
      }
      expect(approvals.asked).toHaveLength(1);
      const title = approvals.asked[0]?.prompt.title ?? '';
      expect(hasUnseen(title)).toBe(false);
      if (!hasUnseen(summary.trim()) && Array.from(lineOf(summary.trim())).length <= 140) {
        expect(title).toBe(lineOf(summary.trim()));
      }
    },
  );
});

describe('the note tool, for any text', () => {
  propertyAsync(
    'takes the text that no reader fails to see, keeps it as the question shows it, and refuses the rest',
    async (random) => {
      expect(addNote).toBeDefined();
      if (addNote === undefined) return;
      const text = random.chance(0.15) ? hiddenText(random) : anyText(random);
      const parsed = addNote.args.safeParse({ text });
      const trimmed = text.trim();
      const takes =
        trimmed.length >= 1 && !Array.from(trimmed).some(isControl) && !hasUnseen(trimmed);
      expect(parsed.success, JSON.stringify(text)).toBe(takes);
      if (!parsed.success) return;
      const planned = addNote.plan(parsed.data, { now: NOW });
      expect(planned.ok).toBe(true);
      if (!planned.ok || planned.gate === null) return;
      // What is kept is what the shape made of the text, and the step that is asked about carries that text.
      expect(planned.slots).toEqual({ action: 'add', text: trimmed });
      expect(planned.gate.detail).toBe(trimmed);
      const { approvals, task } = setup();
      await task.authorize(planned.gate);
      expect(approvals.asked).toHaveLength(1);
      const shown = approvals.asked[0]?.prompt.detail ?? '';
      expect(shown.endsWith(` ${lineOf(trimmed)}`)).toBe(true);
      // Every joiner that is kept is shown, and only those.
      const joiners = (words: string): number =>
        Array.from(words).filter((c) => c === '\u200d' || c === '\u200c').length;
      expect(joiners(shown)).toBe(joiners(trimmed));
    },
  );
});
