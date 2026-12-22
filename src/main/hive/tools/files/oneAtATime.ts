/**
 * One change of the files of the user at a time, whatever makes it: a sorting, a renaming, an undo, or a removal of copies. Two removals that ran together could each find the file that
 * the other is about to remove still there, and take the last copy of it away.
 */
export type OneAtATime = <T>(job: () => Promise<T>) => Promise<T>;

export function createOneAtATime(): OneAtATime {
  let busy: Promise<unknown> = Promise.resolve();
  // The next job begins when the one before has ended, however it ended.
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = busy.then(job, job);
    busy = run.catch(() => undefined);
    return run;
  };
}
