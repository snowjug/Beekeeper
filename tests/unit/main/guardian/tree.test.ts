import { describe, expect, it } from 'vitest';
import { TaskTree, childTaskId, isWithinTask, rootTaskId, type Turn } from '@main/guardian/tree';

describe('the ids of the tasks of one request', () => {
  it('make the id of a bee’s task from the task that handed it the part, and find that task again', () => {
    const id = childTaskId('0b9d-77', 'worker-2');
    expect(id).toBe('0b9d-77/worker-2');
    expect(rootTaskId(id)).toBe('0b9d-77');
    expect(rootTaskId('0b9d-77')).toBe('0b9d-77');
    // An id that begins with the separator, or is empty, is no one's child: it stands for itself.
    expect(rootTaskId('/odd')).toBe('/odd');
    expect(rootTaskId('')).toBe('');
  });

  it('say that a task is within itself and within the task that handed it the part, and within no other', () => {
    expect(isWithinTask('t1', 't1')).toBe(true);
    expect(isWithinTask('t1/scout-1', 't1')).toBe(true);
    expect(isWithinTask('t1/scout-1', 't1/scout-1')).toBe(true);
    // A task whose id only begins with the same letters is another task.
    expect(isWithinTask('t10', 't1')).toBe(false);
    expect(isWithinTask('t10/scout-1', 't1')).toBe(false);
    expect(isWithinTask('t1', 't1/scout-1')).toBe(false);
    expect(isWithinTask('t2/scout-1', 't1')).toBe(false);
  });
});

describe('what one request holds for all of its agents', () => {
  it('is untainted and public to begin with, and taint and privacy are latches that nothing lifts', () => {
    const tree = new TaskTree('root');
    expect(tree.rootId).toBe('root');
    expect([tree.tainted, tree.isPrivate]).toEqual([false, false]);

    tree.markTainted();
    expect([tree.tainted, tree.isPrivate]).toEqual([true, false]);
    tree.markPrivate();
    tree.forgetDeclines();
    tree.markTainted();
    expect([tree.tainted, tree.isPrivate]).toEqual([true, true]);
  });

  it('keeps the first block of memories that a model was given, and not a later one', () => {
    const tree = new TaskTree('root');
    expect(tree.memoryBlock).toBeNull();
    tree.giveMemory('first block');
    tree.giveMemory('second block');
    expect(tree.memoryBlock).toBe('first block');
  });

  it('says that the memories were given from the moment that a model was given them, which is not the block that the conversation was made from', () => {
    const tree = new TaskTree('root');
    expect([tree.memoryGiven, tree.memoryBlock]).toEqual([false, null]);
    tree.markMemoryGiven();
    expect([tree.memoryGiven, tree.memoryBlock]).toEqual([true, null]);
    // A block that was given is given, whether or not it was marked.
    const other = new TaskTree('other');
    other.giveMemory('a block');
    expect(other.memoryGiven).toBe(true);
    // It stays.
    tree.giveMemory('later');
    expect(tree.memoryGiven).toBe(true);
  });
});

describe('what the user said no to', () => {
  const effect = 'input.click|Click Send';

  it('is refused to the other agents and not to the one that was told no', () => {
    const tree = new TaskTree('root');
    expect(tree.declinedByOther(effect, 'root/worker-1')).toBe(false);
    tree.decline(effect, 'root/worker-1');
    expect(tree.declinedByOther(effect, 'root/worker-2')).toBe(true);
    expect(tree.declinedByOther(effect, 'root')).toBe(true);
    expect(tree.declinedByOther(effect, 'root/worker-1')).toBe(false);
    expect(tree.declinedByOther('input.click|Click Cancel', 'root/worker-2')).toBe(false);
  });

  it('is held against nobody once the user says yes to it, or says something new', () => {
    const tree = new TaskTree('root');
    tree.decline(effect, 'a');
    tree.forgive(effect);
    expect(tree.declinedByOther(effect, 'b')).toBe(false);

    tree.decline(effect, 'a');
    tree.decline('other', 'a');
    tree.forgetDeclines();
    expect([tree.declinedByOther(effect, 'b'), tree.declinedByOther('other', 'b')]).toEqual([
      false,
      false,
    ]);
  });

  it('is remembered for no more than a bound, and a no that is already remembered can still change hands', () => {
    const tree = new TaskTree('root');
    for (let at = 0; at < 200; at += 1) tree.decline(`effect-${at}`, 'a');
    tree.decline('one too many', 'a');
    expect(tree.declinedByOther('one too many', 'b')).toBe(false);
    expect(tree.declinedByOther('effect-199', 'b')).toBe(true);

    tree.decline('effect-0', 'b');
    expect(tree.declinedByOther('effect-0', 'a')).toBe(true);
    expect(tree.declinedByOther('effect-0', 'b')).toBe(false);
  });
});

describe('the one question at a time', () => {
  const never = new AbortController().signal;

  it('goes to the first that asks, and the others wait: only one holds the turn at any time', async () => {
    const tree = new TaskTree('root');
    const first = tree.tryTurn();
    expect(first).not.toBeNull();
    expect(tree.tryTurn()).toBeNull();

    const held: string[] = [];
    const second = tree.waitTurn(never).then((turn) => {
      held.push('second');
      return turn;
    });
    const third = tree.waitTurn(never).then((turn) => {
      held.push('third');
      return turn;
    });
    await Promise.resolve();
    expect(held).toEqual([]);

    first?.();
    const secondTurn = await second;
    expect(held).toEqual(['second']);
    expect(tree.tryTurn()).toBeNull();

    secondTurn?.();
    const thirdTurn = await third;
    expect(held).toEqual(['second', 'third']);
    thirdTurn?.();
    expect(tree.tryTurn()).not.toBeNull();
  });

  it('is given in the order in which the agents came, whoever came first', async () => {
    const tree = new TaskTree('root');
    const holder = tree.tryTurn();
    const order: number[] = [];
    const waiters = [0, 1, 2, 3].map((at) =>
      tree.waitTurn(never).then((turn) => {
        order.push(at);
        turn?.();
      }),
    );
    holder?.();
    await Promise.all(waiters);
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it('gives the turn back once only: a second call does not take it from the agent that has it now', async () => {
    const tree = new TaskTree('root');
    const first = tree.tryTurn();
    const second = tree.waitTurn(never);
    const third = tree.waitTurn(never);
    first?.();
    first?.();
    const secondTurn = await second;
    let thirdHasIt = false;
    void third.then(() => {
      thirdHasIt = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(thirdHasIt).toBe(false);
    secondTurn?.();
    await third;
    expect(thirdHasIt).toBe(true);
  });

  it('is given up by an agent that is stopped while it waits, which then holds nothing and blocks nobody', async () => {
    const tree = new TaskTree('root');
    const holder = tree.tryTurn();
    const stopped = new AbortController();
    const giveUp = tree.waitTurn(stopped.signal);
    const got: { turn: Turn | null } = { turn: null };
    const after = tree.waitTurn(never).then((turn) => {
      got.turn = turn;
    });
    stopped.abort();
    expect(await giveUp).toBeNull();

    holder?.();
    await after;
    expect(got.turn).not.toBeNull();
    expect(tree.tryTurn()).toBeNull();
    got.turn?.();
    expect(tree.tryTurn()).not.toBeNull();
  });

  it('is refused at once to an agent that was stopped already', async () => {
    const tree = new TaskTree('root');
    const stopped = new AbortController();
    stopped.abort();
    expect(await tree.waitTurn(stopped.signal)).toBeNull();
    expect(tree.tryTurn()).not.toBeNull();
  });
});
