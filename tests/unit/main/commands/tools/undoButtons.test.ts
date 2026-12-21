import { describe, expect, it } from 'vitest';
import type { ConversationTurn } from '@shared/cards';
import { allCommands, createCommandEngine } from '@main/commands';
import type { ApplyOutcome } from '@main/hive/tools/files/changes/engine';
import { appliedCard } from '@main/hive/tools/files/changes/present';
import type { PlanKind } from '@main/hive/tools/files/changes/types';
import { NOW, parseContext, runContext } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });

const DONE: ApplyOutcome = {
  ok: true,
  batchId: 'b',
  moved: 3,
  skipped: 0,
  failed: 0,
  stoppedBy: null,
  folders: [],
  undoable: true,
};

/** The words that the button of the card sends to the bar. */
function buttonOf(kind: PlanKind): string {
  const card = appliedCard(runContext(), DONE, 3, kind);
  if (card.kind !== 'status') throw new Error('not a status card');
  const action = card.actions?.[0];
  if (action?.type !== 'command') throw new Error('no button that sends words');
  return action.text;
}

const turn = (commandId: string | null): ConversationTurn => ({
  id: 'turn',
  at: NOW.getTime(),
  text: 'something',
  commandId,
});

describe('the Undo button of the card that tells what was done to files', () => {
  it.each([
    ['organize', 'undo the sorting'],
    ['rename', 'undo the renaming'],
  ] as const)(
    'of %s says "%s", and goes to the undo of that change, whatever was asked since',
    (kind, words) => {
      expect(buttonOf(kind)).toBe(words);
      // A card stays on the screen while other things are asked: a window that was arranged since, a question, or nothing before.
      for (const last of [null, 'arrange-windows', 'time', 'organize-files', 'rename-files']) {
        const parsed = engine.parse(words, parseContext(last === null ? [] : [turn(last)]));
        expect(parsed?.command.id, `after ${String(last)}`).toBe('undo-file-changes');
        expect(parsed?.slots, `after ${String(last)}`).toEqual({ kind });
      }
    },
  );

  it('is not a bare "undo", which is for the windows when they were arranged last', () => {
    expect(engine.parse('undo', parseContext([turn('arrange-windows')]))?.command.id).toBe(
      'arrange-windows',
    );
    expect(engine.parse('undo', parseContext([turn('time')]))?.command.id).not.toBe(
      'undo-file-changes',
    );
  });
});
