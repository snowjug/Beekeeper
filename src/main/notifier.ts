/**
 * The one place that tells the user of something with a notice of the PC (R19 of the design of the everyday tools), so that a mode that asks for quiet (focus mode, TO-16) can hold back the notices that
 * arrive by themselves, and no others. Every notice is of one of three kinds, said by whoever sends it:
 *  - `informational`: it arrives by itself (an update that the automatic check found). Held while a hold is on.
 *  - `own`: the answer to something that the person just asked, or what they set to be told (a timer, a screenshot that was saved, the answer to "check for updates", the end of a task, the notices of focus
 *    mode itself). Never held.
 *  - `essential`: what the person must know (a stop that could not undo something, a question that a task waits on). Never held.
 * A kind that is not one of these is shown: what cannot be judged is not hidden. The real notices of the PC are made in `notifier.electron.ts`, and a test fails for any other place that makes one. What a held
 * notice said is not kept: a notice that is held is dropped and counted.
 */
import { failureForLog } from '@shared/failure';
import { silentLogger, type Logger } from '@shared/logger';

export type NoticeKind = 'informational' | 'own' | 'essential';

export interface Notice {
  title: string;
  body: string;
  kind: NoticeKind;
  /** What happens when the notice is clicked. */
  onClick?: () => void;
}

export type NotifyResult = 'shown' | 'held' | 'unsupported' | 'failed';

export interface Released {
  /** How many notices were held while the hold was on. */
  count: number;
}

export interface Hold {
  /** Ends this hold, and says how many notices it held. A second call says nothing and changes nothing. */
  release(): Released;
}

export interface Notifier {
  notify(notice: Notice): NotifyResult;
  /**
   * For a notice that its sender shows itself (a toast of the bar): whether it is to be shown now. One that is held is counted, and its sender drops it. The PC being unable to show notices has no say in it.
   */
  admit(kind: NoticeKind): 'shown' | 'held';
  /** From now on the notices that arrive by themselves are held, until every hold that was asked for is let go of. */
  hold(): Hold;
  holding(): boolean;
}

export interface NotifierDeps {
  /** Whether the PC can show notices, asked every time. */
  supported(): boolean;
  /** Makes the notice. It may throw: the notifier does not fail for it. */
  show(notice: { title: string; body: string; onClick?: () => void }): void;
  logger?: Logger;
}

interface Holding {
  count: number;
}

export function createNotifier(deps: NotifierDeps): Notifier {
  const logger = deps.logger ?? silentLogger;
  const holds = new Set<Holding>();

  const admit = (kind: NoticeKind): 'shown' | 'held' => {
    if (kind !== 'informational' || holds.size === 0) return 'shown';
    for (const hold of holds) hold.count += 1;
    return 'held';
  };

  return {
    notify(notice) {
      if (!deps.supported()) return 'unsupported';
      if (admit(notice.kind) === 'held') return 'held';
      try {
        deps.show({
          title: notice.title,
          body: notice.body,
          ...(notice.onClick === undefined ? {} : { onClick: notice.onClick }),
        });
        return 'shown';
      } catch (error) {
        // What went wrong is logged, and the words of the notice are not: they may be of a task or of a document.
        logger.warn('A notice could not be shown', failureForLog(error));
        return 'failed';
      }
    },

    admit,

    hold() {
      const holding: Holding = { count: 0 };
      holds.add(holding);
      return {
        release() {
          if (!holds.delete(holding)) return { count: 0 };
          return { count: holding.count };
        },
      };
    },

    holding: () => holds.size > 0,
  };
}
