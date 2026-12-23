import { describe, expect, it } from 'vitest';
import {
  changesWorld,
  DAY,
  DOWNLOADS,
  KB,
  NOW,
  OWN_DATA,
  type ChangesWorld,
} from '../../support/changesHarness';
import { Relinked } from '../../support/relinkedOps';

async function sorted(world: ChangesWorld) {
  const plan = await world.changes.plan(
    { folder: 'downloads', strategy: 'kind' },
    'user',
    world.signal,
  );
  if (!plan.ok) throw new Error(`no plan: ${plan.reason}`);
  const result = await world.changes.apply(plan.plan.id, 'user', world.signal);
  if (!result.ok) throw new Error(`no apply: ${result.reason}`);
  const last = world.changes.lastChange();
  if (last === null) throw new Error('no change to take back');
  return last;
}

describe('putting back from a folder, looked at before each file and not only before the first', () => {
  it.each<[string, (ops: Relinked) => void]>([
    [
      'a link now',
      (ops) => {
        ops.junction(`${DOWNLOADS}\\Images`, `${OWN_DATA}\\Images`);
      },
    ],
    [
      'a folder that leads into a place that Guardian protects',
      (ops) => {
        ops.moveReally(`${DOWNLOADS}\\Images`, `${OWN_DATA}\\Images`);
      },
    ],
    [
      'a folder that leads out of the sorted folder',
      (ops) => {
        ops.moveReally(`${DOWNLOADS}\\Images`, 'D:\\Elsewhere\\Images');
      },
    ],
  ])(
    'takes no more files from it when it is %s after the first was put back',
    async (_what, change) => {
      const ops = new Relinked();
      const world = changesWorld({ ops });
      const first = ops.file(`${DOWNLOADS}\\a.jpg`, KB, NOW - DAY);
      const second = ops.file(`${DOWNLOADS}\\b.jpg`, KB, NOW - DAY);
      const last = await sorted(world);
      // The newest is put back first: the second file, and then the first.
      const touched: string[] = [];
      ops.onCall = (call, path) => {
        if (call === 'move' || (call === 'facts' && path.endsWith('Images\\a.jpg'))) {
          touched.push(`${call} ${path}`);
        }
      };
      ops.afterMove = () => {
        ops.afterMove = null;
        change(ops);
      };
      const result = await world.changes.undo(last.id, world.signal);
      expect(result).toEqual({ ok: true, restored: 1, left: 1, kept: 1, stoppedBy: null });
      expect(ops.pathOf(second)).toBe(`${DOWNLOADS}\\b.jpg`);
      expect(ops.pathOf(first)).toBe(`${DOWNLOADS}\\Images\\a.jpg`);
      // The file in the folder that is not what it was is not so much as looked at, let alone moved.
      expect(touched).toEqual([`move ${DOWNLOADS}\\Images\\b.jpg`]);
    },
  );

  it('takes no folder away that was replaced by a link after the last file was put back', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    ops.file(`${DOWNLOADS}\\a.jpg`, KB, NOW - DAY);
    const last = await sorted(world);
    ops.afterMove = () => {
      ops.afterMove = null;
      ops.junction(`${DOWNLOADS}\\Images`, `${OWN_DATA}\\Images`);
    };
    const result = await world.changes.undo(last.id, world.signal);
    expect(result).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([]);
    expect(ops.has(`${DOWNLOADS}\\Images`)).toBe(true);
  });
});
