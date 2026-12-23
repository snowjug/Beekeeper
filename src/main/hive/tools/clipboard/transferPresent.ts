/** The words of what TO-18 answers: the question before what was copied is pasted into another app, what was done, and every refusal. */
import type { StatusCard } from '@shared/cards';
import { asShown } from '@shared/guardian/text';
import { statusCard } from '../../../commands/lib/status';
import type { RunContext } from '../../../commands/types';
import {
  programOf,
  type PreparedTransfer,
  type Transferred,
  type TransferRefusal,
  type TransferRefused,
} from './transfer';

/** How much of what would be pasted the question shows. */
const PREVIEW_CHARS = 300;

/** One line, with the line breaks shown: they are part of what is pasted. */
const flatten = (text: string, max: number): string => {
  const flat = text
    .replace(/\r\n|[\n\r\u2028\u2029]/gu, ' ⏎ ')
    .replace(/\s+/gu, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** A name or a title, as a person reads it. The words that are pasted are shown as they are (`shown`, what no reader sees left out). */
const oneLine = (text: string, max: number): string => flatten(asShown(text), max);

const count = (value: number, noun: string): string =>
  `${value.toLocaleString('en-US')} ${noun}${value === 1 ? '' : 's'}`;

export function transferQuestion(prepared: PreparedTransfer): { title: string; detail: string } {
  const app = programOf(prepared.window);
  const lines = prepared.original.split(/\r\n|[\n\r\u2028\u2029]/u).length;
  const amount = `${count(prepared.original.length, 'character')}${lines > 1 ? ` on ${count(lines, 'line')}` : ''}`;
  const selected = prepared.from === undefined ? '' : ` selected in ${oneLine(prepared.from, 40)}`;
  const kept =
    prepared.source.kind === 'item'
      ? `Item ${String(prepared.source.number)} is put on your clipboard and left there.`
      : prepared.source.kind === 'entry'
        ? 'The item is put on your clipboard and left there.'
        : prepared.source.kind === 'selection'
          ? 'Your clipboard now holds them.'
          : 'Your clipboard is not changed.';
  return {
    title: `Paste into ${oneLine(app, 40)}?`,
    detail: [
      `“${oneLine(prepared.window.title, 80)}” gets ${amount}${selected}: “${flatten(prepared.shown, PREVIEW_CHARS)}”.`,
      kept,
      ...prepared.warnings,
    ].join(' '),
  };
}

export function transferredCard(ctx: RunContext, done: Transferred): StatusCard {
  const amount = count(done.chars, 'character');
  const pressed =
    done.from === undefined
      ? `I pressed Ctrl+V in ${done.app} with ${amount}.`
      : `I copied ${amount} selected in ${done.from} and pressed Ctrl+V in ${done.app}.`;
  const left =
    done.source.kind === 'item'
      ? ` Item ${String(done.source.number)} is now on your clipboard.`
      : done.source.kind === 'entry'
        ? ' The item is now on your clipboard.'
        : done.source.kind === 'selection'
          ? ' Your clipboard now holds them.'
          : '';
  return statusCard(ctx, {
    tone: 'success',
    icon: 'check',
    title: `Sent to ${done.app}`,
    detail: `${pressed} If nothing appeared, no text box had the cursor.${left}`,
  });
}

type Refusal = { title: string; detail: string; tone?: 'neutral' };

const YOURSELF = 'Paste it yourself with Ctrl+V if you mean to.';

function refusalWords(reason: TransferRefusal, app: string): Refusal {
  const words: Readonly<Record<TransferRefusal, Refusal>> = {
    off: {
      title: 'Pasting into other apps is off',
      detail: 'Turn it on in Settings > Tools.',
      tone: 'neutral',
    },
    unreadable: { title: 'I could not look at the clipboard', detail: 'Ask again in a moment.' },
    excluded: {
      title: 'That copy is left alone',
      detail: `The program that made it marked it as private. ${YOURSELF}`,
    },
    'unknown-source': {
      title: 'I cannot tell where that was copied from',
      detail: 'The program may have been closed since. Copy it again and ask right away.',
    },
    'password-program': {
      title: 'That copy is left alone',
      detail: `It was copied from a password manager. ${YOURSELF}`,
    },
    blank: { title: 'There is no text on the clipboard', detail: '' },
    secret: {
      title: 'That copy is left alone',
      detail: `It looks like a password, a key or a card number. ${YOURSELF}`,
    },
    changed: { title: 'The clipboard changed', detail: 'Nothing was pasted. Ask again.' },
    'read-failed': { title: 'Another program had the clipboard open', detail: 'Ask again.' },
    'history-off': {
      title: 'There are no numbered items',
      detail: 'The clipboard history is off. Turn it on in Settings > Tools.',
    },
    private: { title: 'The clipboard history is not shown', detail: 'A private session is on.' },
    stale: {
      title: 'Which item?',
      detail: 'Show your clipboard history again, then ask by the number.',
    },
    'no-item': {
      title: 'That item is not there any more',
      detail: 'Show your clipboard history again.',
    },
    'no-source': {
      title: 'Which window?',
      detail: 'Name the app to copy from, or select the text and open the bar right after.',
    },
    'source-terminal': {
      title: 'I do not copy from a terminal',
      detail:
        'Ctrl+C there stops what is running. Copy it yourself and say “paste what I copied into …”.',
    },
    'source-left-alone': {
      title: `I do not copy from ${app}`,
      detail: 'It is a window that Beekeeper leaves alone. Copy it yourself if you mean to.',
    },
    'nothing-selected': {
      title: `Nothing was copied from ${app}`,
      detail: 'Select the text there first, and ask again.',
    },
    'same-window': {
      title: 'That is the window the text is selected in',
      detail: 'Name another app to paste it into.',
    },
    hidden: {
      title: 'That text has characters that cannot be seen',
      detail: `What I would show you would not be what is pasted. ${YOURSELF}`,
    },
    'no-windows': { title: 'I cannot see your windows', detail: 'Ask again in a moment.' },
    'not-open': {
      title: `I see no open window of ${app}`,
      detail: 'Open it, click where the text should go, and ask again.',
    },
    minimized: {
      title: `${app} is minimized`,
      detail: 'Bring it up, click where the text should go, and ask again.',
    },
    own: { title: 'That is a window of Beekeeper', detail: 'Nothing is pasted into it.' },
    unknown: { title: 'I cannot tell what that window is', detail: YOURSELF },
    terminal: {
      title: 'I do not paste into a terminal',
      detail: `A line break would run a command there. ${YOURSELF}`,
    },
    remote: {
      title: 'I do not paste into a remote desktop or a virtual machine',
      detail: `It is another computer, which I cannot look into. ${YOURSELF}`,
    },
    launcher: {
      title: 'I do not paste into File Explorer, Start or search',
      detail: 'What is typed there can start programs.',
    },
    protected: { title: `${app} is left alone`, detail: 'Guardian never touches it.' },
    multiline: {
      title: `I do not paste several lines into ${app}`,
      detail: `It has a terminal inside, where a line break would run a command. ${YOURSELF}`,
    },
    denied: { title: 'Guardian does not allow this', detail: '' },
    'window-changed': {
      title: 'The window changed since you were asked',
      detail: 'Nothing was pasted. Ask again.',
    },
    elevated: {
      title: `${app} runs as administrator`,
      detail: `Windows drops the keys that Beekeeper would send to it. ${YOURSELF}`,
    },
    'not-activated': {
      title: `I could not bring ${app} to the front`,
      detail: 'Nothing was pasted.',
    },
    moved: {
      title: 'Another window or copy came up first',
      detail: 'Nothing was pasted. Ask again.',
    },
    'keys-held': {
      title: 'Keys were held down',
      detail: 'Let go of Ctrl, Shift, Alt and the Windows key, and ask again.',
    },
    refused: { title: 'Windows did not take the keys', detail: 'Nothing was pasted.' },
    'write-failed': { title: 'I could not put it on the clipboard', detail: 'Ask again.' },
    'no-record': {
      title: 'Nothing was pasted',
      detail: 'The log of Guardian could not be written.',
    },
    stopped: { title: 'Stopped', detail: '', tone: 'neutral' },
    'session-ended': {
      title: 'The private session ended',
      detail: 'What was asked in it was dropped.',
    },
  };
  return words[reason];
}

/** What is said instead of “dropped” of a paste whose history item was put on the clipboard before its private session ended. */
export const ITEM_LEFT = 'Nothing was pasted. The item may be on your clipboard.';

export function transferRefusalCard(ctx: RunContext, refused: TransferRefused): StatusCard {
  const app = (refused.app ?? 'That program').slice(0, 40);
  const { title, detail, tone } = refusalWords(refused.reason, app);
  const said =
    refused.detail ??
    (refused.reason === 'session-ended' && refused.put === true ? ITEM_LEFT : detail);
  return statusCard(ctx, {
    tone: tone ?? 'warning',
    icon: 'info',
    title,
    ...(said === '' ? {} : { detail: said }),
  });
}
