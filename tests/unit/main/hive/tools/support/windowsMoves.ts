import { noReplaceMoveOver } from '@main/system/noReplaceMove';
import type { Win32Move } from '@main/system/win32Move';
import type { FakeOps } from './fakeOps';

/**
 * The disk is moved through the port of the engine, over a Windows that answers as NTFS is said to: a name that is there under other letters is a name that is taken (183). `refuse` says what else
 * it refuses (a number of Windows), by the paths that the call is about.
 */
export function windowsMoves(
  ops: FakeOps,
  refuse: (from: string, to: string) => number | null = () => null,
): void {
  const raw = ops.move.bind(ops);
  const plain = (path: string): string => path.replace(/^\\\\\?\\/, '');
  let last = 0;
  const native: Win32Move = {
    moveFileExW: (source, target) => {
      const from = plain(source);
      const to = plain(target);
      const sameButForLetters = from !== to && ops.key(from) === ops.key(to);
      const error =
        refuse(from, to) ?? (!ops.has(from) ? 2 : sameButForLetters || ops.has(to) ? 183 : null);
      if (error !== null) {
        last = error;
        return 0;
      }
      void raw(from, to);
      return 1;
    },
    getLastError: () => last,
  };
  const port = noReplaceMoveOver(native);
  ops.move = (from, to, proceed) =>
    port.move(from, to, proceed).then((result) => (result === 'not-found' ? 'missing' : result));
}
