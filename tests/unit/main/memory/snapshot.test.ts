import { describe, expect, it } from 'vitest';
import { snapshotOf } from '../../../../src/main/memory/snapshot';

const memory = (id: string, version = 1, text = 'my sister lives at 5 Elm Road') => ({
  id,
  version,
  text,
});

// p5-code-review P0 #5: the page names the list that the user confirmed by its snapshot, and the memory forgets all of it only while it is that list.
describe('the snapshot of a list of memories', () => {
  it('is 32 lower case hexadecimal digits, the same for the same list, and holds no word of it', () => {
    const list = [memory('memory-aaaaaaaa'), memory('memory-bbbbbbbb', 3)];
    const shown = snapshotOf(list);
    expect(shown).toMatch(/^[0-9a-f]{32}$/);
    expect(snapshotOf([...list])).toBe(shown);
    expect(shown).not.toContain('Elm');
  });

  it('is another for another memory, another version of one, another order, one more and one less', () => {
    const one = memory('memory-aaaaaaaa');
    const two = memory('memory-bbbbbbbb');
    const shown = snapshotOf([one, two]);
    for (const other of [
      [one, memory('memory-cccccccc')],
      [one, memory('memory-bbbbbbbb', 2)],
      [two, one],
      [one, two, memory('memory-cccccccc')],
      [one],
      [],
    ]) {
      expect(snapshotOf(other), JSON.stringify(other)).not.toBe(shown);
    }
  });

  it('does not depend on the words of a memory: an edit is a new version, and it is the version that says so', () => {
    expect(snapshotOf([memory('memory-aaaaaaaa', 1, 'one')])).toBe(
      snapshotOf([memory('memory-aaaaaaaa', 1, 'another')]),
    );
  });

  it('is one for no memory at all', () => {
    expect(snapshotOf([])).toMatch(/^[0-9a-f]{32}$/);
    expect(snapshotOf([])).toBe(snapshotOf([]));
  });
});
