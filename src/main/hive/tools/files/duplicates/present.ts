/**
 * What the user is told about copies of files: what was found, which file of each set stays and which would go to the Recycle Bin (every one of them is named), and what was done. Written
 * from the plan and the answers of the engine only; names are code spans, whole, with what cannot be seen written as its code.
 */
import { win32 } from 'node:path';
import type { Card, CardAction, TextCard } from '@shared/cards';
import { formatBytes } from '@shared/hive/doctor/text';
import type { DuplicateScope, KeepPolicy } from '@shared/hive/tools/duplicates';
import type { FileKindName } from '@shared/hive/tools/fileKinds';
import { statusCard } from '../../../../commands/lib/status';
import type { RunContext } from '../../../../commands/types';
import type { HoldReason } from '../changes/engine';
import { visibleText } from '../changes/present';
import { codeSpan } from '../present';
import type { Removed } from './apply';
import type { DuplicateRefusal, Refused } from './engine';
import type { DuplicatePlan } from './plan';
import type { LeftAlone } from './scan';

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : many}`;

const folderName = (root: string): string => visibleText(win32.basename(root));

const LEFT_WORDS: Readonly<Record<LeftAlone, readonly [string, string]>> = {
  hidden: ['hidden thing', 'hidden things'],
  link: ['link', 'links'],
  downloading: ['file that is being downloaded', 'files that are being downloaded'],
  placeholder: [
    'file or folder that is not on this PC',
    'files or folders that are not on this PC',
  ],
  linked: ['file with a second name', 'files with a second name'],
  recent: ['file changed a moment ago', 'files changed a moment ago'],
  name: [
    'thing with a name that Windows would misread',
    'things with names that Windows would misread',
  ],
  unreadable: ['thing that could not be read', 'things that could not be read'],
  empty: ['empty file', 'empty files'],
  shortcut: ['shortcut or system file', 'shortcuts and system files'],
  program: [
    'folder of a program, a project, a game or a saved page',
    'folders of programs, projects, games or saved pages',
  ],
  protected: ['protected folder', 'protected folders'],
  deep: ['folder that is too deep to look in', 'folders that are too deep to look in'],
};

export function leftAlone(left: DuplicatePlan['left']): string {
  return (Object.keys(LEFT_WORDS) as LeftAlone[])
    .flatMap((why) => {
      const count = left[why] ?? 0;
      return count === 0 ? [] : [plural(count, ...LEFT_WORDS[why])];
    })
    .join(', ');
}

/** What the files are called in words that ask about them, by their kind. */
const NOUN_OF: Partial<Record<FileKindName, string>> = {
  image: 'photos',
  video: 'videos',
  document: 'documents',
  audio: 'music',
};

/** The words that ask for a search of a folder with these choices, as the bar takes them: what a button of a card says. */
export function searchWords(
  options: { kinds: readonly FileKindName[]; keep: KeepPolicy; scope: DuplicateScope },
  folder: string,
): string {
  const noun = (options.kinds[0] === undefined ? undefined : NOUN_OF[options.kinds[0]]) ?? 'files';
  const all = options.scope === 'all' ? 'all ' : '';
  const keep = options.keep === 'original' ? '' : `, keep the ${options.keep}`;
  return `find ${all}duplicate ${noun} in my ${folder}${keep}`;
}

/** Whether a folder is one that OneDrive keeps on the user's other devices as well. */
const inOneDrive = (path: string): boolean => /\\onedrive(?: - [^\\]+)?(?:\\|$)/i.test(path);

/** What each set keeps and loses, a line for each: every file that would go is named. */
export function removalLines(plan: DuplicatePlan): string {
  const shown = (path: string): string => codeSpan(visibleText(win32.relative(plan.root, path)));
  return plan.sets
    .map((set) => {
      const each = set.remove.length > 1 ? ' each' : '';
      return `- Keep ${shown(set.keeper.path)} \u00b7 remove ${set.remove.map((file) => shown(file.path)).join(', ')} (${formatBytes(set.sizeBytes)}${each})`;
    })
    .join('\n');
}

/** The cards that show what a search found, before anything is removed. `name` is what Windows calls the folder, which a moved one does not share with its directory. */
export function duplicateCards(
  ctx: RunContext,
  plan: DuplicatePlan,
  options: { readOnly: boolean; name?: string | undefined },
): Card[] {
  const folder = options.name === undefined ? folderName(plan.root) : visibleText(options.name);
  const left = leftAlone(plan.left);
  const none = plan.removals === 0 && plan.elsewhere === 0;
  const detail = [
    plan.removals === 0
      ? none
        ? 'No file is a copy of another.'
        : 'No file says that it is a copy of another in the same folder.'
      : `${plural(plan.removals, 'file')} in ${plural(plan.sets.length, 'set')} of copies, ${formatBytes(plan.bytes)} in all. One file of each set stays. Nothing has been removed.`,
    plan.elsewhere === 0
      ? ''
      : `${plural(plan.elsewhere, 'file that is the same as another is', 'files that are the same as others are')} in other folders and not named as copies: they stay.`,
    plan.capped ? 'Only the first of them are listed: ask again afterwards for the rest.' : '',
    plan.partial ? 'Not everything was looked at: the folder is very large.' : '',
    plan.unreadable === 0 ? '' : `${plural(plan.unreadable, 'file')} could not be read.`,
    left === '' ? '' : `Left alone: ${left}.`,
    plan.removals > 0 && inOneDrive(plan.rootReal)
      ? 'This folder is in OneDrive: removing a copy removes it on your other devices as well.'
      : '',
    plan.removals > 0 && options.readOnly ? 'Read-only mode is on, so nothing can be removed.' : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
  const actions: CardAction[] =
    plan.elsewhere > 0 && plan.scope === 'copies'
      ? [
          {
            type: 'command',
            label: 'Include other folders',
            // The same search, with the other folders too.
            text: searchWords({ ...plan, scope: 'all' }, folder.toLowerCase()),
          },
        ]
      : [];
  const card = statusCard(ctx, {
    tone: 'neutral',
    icon: none ? 'check' : 'app',
    title: none
      ? `No duplicate files in ${folder}`
      : plan.removals === 0
        ? `Some files in ${folder} are the same`
        : `${plural(plan.removals, 'copy', 'copies')} in ${folder}`,
    detail,
    ...(actions.length === 0 ? {} : { actions }),
  });
  if (plan.removals === 0) return [card];
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    markdown: removalLines(plan),
  };
  return [card, list];
}

/** The title and the words of the question that asks whether to remove them. */
export function removalQuestion(
  plan: DuplicatePlan,
  name?: string,
): { title: string; detail: string } {
  const folder = name === undefined ? folderName(plan.root) : visibleText(name);
  return {
    title: `Move ${plural(plan.removals, 'copy', 'copies')} in ${folder} to the Recycle Bin?`,
    detail: `One file of each set stays where it is. The copies (${formatBytes(plan.bytes)}) can be restored from the Recycle Bin, and their space is free only once it is emptied.`,
  };
}

export function removedCard(ctx: RunContext, outcome: ({ ok: true } & Removed) | Refused): Card {
  if (!outcome.ok) return duplicateRefusalCard(ctx, outcome, []);
  const detail = [
    outcome.removed === 0
      ? ''
      : `Restore them from the Recycle Bin if you need them. Their ${formatBytes(outcome.bytes)} is free once you empty it.`,
    outcome.changed === 0
      ? ''
      : `${plural(outcome.changed, 'file was', 'files were')} left: ${outcome.changed === 1 ? 'it' : 'they'} or the file that stays changed since the search.`,
    outcome.failed === 0
      ? ''
      : `Windows could not put ${plural(outcome.failed, 'file')} in the Recycle Bin (a program has it open, perhaps): left where it was.`,
    outcome.stoppedBy === 'stop'
      ? 'You stopped it before all of them.'
      : outcome.stoppedBy === 'hold'
        ? 'It stopped before all of them, since changing files was turned off.'
        : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
  const clean = outcome.changed === 0 && outcome.failed === 0 && outcome.stoppedBy === null;
  return statusCard(ctx, {
    tone: clean ? 'success' : 'warning',
    icon: clean ? 'check' : 'warning',
    title:
      outcome.removed === 0
        ? 'No file was removed'
        : `Moved ${plural(outcome.removed, 'file')} to the Recycle Bin`,
    ...(detail === '' ? {} : { detail }),
  });
}

/** What "undo" comes to after copies were removed: they are in the Recycle Bin, and Beekeeper takes nothing out of it. */
export function recycleBinCard(ctx: RunContext): Card {
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'info',
    title: 'Those copies are in the Recycle Bin',
    detail:
      'Beekeeper does not take files out of the Recycle Bin: open it, select them and press Restore. To put back an earlier sorting or renaming, say "undo the sorting" or "undo the renaming".',
  });
}

/** What is not done, and what to do about it, when something holds the search or the removal back. */
export function duplicatesHeldCard(ctx: RunContext, held: HoldReason): Card {
  switch (held) {
    case 'off':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'settings',
        title: 'Finding duplicate files is off',
        detail:
          'Turn it on in Settings > Tools. It looks for files that hold the same bytes in one of your folders, shows you which copies it would move to the Recycle Bin, and waits for your yes.',
      });
    case 'denied':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'lock',
        title: 'Using your files is off',
        detail: "You turned off Beekeeper's permission to use files in Settings > Guardian.",
      });
    case 'read-only':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'lock',
        title: 'Read-only mode is on',
        detail:
          'Nothing is changed while it is on, so no file was removed. You can turn it off in Settings > Guardian.',
      });
  }
}

const REFUSALS: Readonly<Record<Exclude<DuplicateRefusal, 'held'>, readonly [string, string]>> = {
  'bad-request': ['I could not make sense of that', 'Nothing was looked at.'],
  'no-such-folder': [
    'I cannot look there',
    'I can look in your Documents, Desktop, Downloads and Pictures folders.',
  ],
  protected: ['That folder is protected', 'Nothing was looked at.'],
  moved: ['That folder is not as it was', 'Ask again. Nothing was removed.'],
  'not-local': ['That folder is not on this PC', 'Nothing was looked at.'],
  'not-fixed': [
    'That folder is not on a fixed drive of this PC',
    'Copies are removed only where Windows keeps a Recycle Bin for sure. Nothing was looked at.',
  ],
  unreadable: ['That folder could not be read', 'Nothing was removed.'],
  'session-ended': ['The private session ended', 'Nothing was removed.'],
  stopped: ['Stopped', 'Nothing was removed.'],
  missing: [
    'That list of copies is gone',
    'Ask again to see what there is now. Nothing was removed.',
  ],
  expired: [
    'That list of copies is too old',
    'Ask again to see what there is now. Nothing was removed.',
  ],
  'not-yours': [
    'That list of copies is gone',
    'Ask again to see what there is now. Nothing was removed.',
  ],
  'no-record': [
    'The audit log could not be written',
    'No file is removed without a line in the log. Nothing was removed.',
  ],
};

export function duplicateRefusalCard(
  ctx: RunContext,
  refusal: Refused,
  folders: readonly string[],
): Card {
  if (refusal.reason === 'held') return duplicatesHeldCard(ctx, refusal.held ?? 'off');
  const [title, detail] = REFUSALS[refusal.reason];
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'warning',
    title,
    detail:
      refusal.reason === 'no-such-folder' && folders.length > 0
        ? `I can look in ${folders.join(', ')}.`
        : detail,
  });
}
