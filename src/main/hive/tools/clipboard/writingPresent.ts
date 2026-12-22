/** The words of what TO-05 answers: the card of the result, of a question that a model in the cloud is asked after, and of every refusal. */
import type { StatusCard, TextCard } from '@shared/cards';
import { asShown } from '@shared/guardian/text';
import { TRANSLATE_LANGUAGES } from '@shared/circle/translate';
import type { WritingTask } from '@shared/hive/tools/clipboard/writing';
import { statusCard } from '../../../commands/lib/status';
import type { RunContext } from '../../../commands/types';
import type { PreparedWriting, Refused, WritingRefusal, Written } from './writing';

/** How much of what would be sent the question shows. */
const PREVIEW_CHARS = 300;

const flatten = (text: string, max: number): string => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** A name, as a person reads it. The words that would be sent are shown as they are (they are what no reader sees left out already). */
const oneLine = (text: string, max: number): string => flatten(asShown(text), max);

/** What is called what, for each thing that can be done. */
function words(task: WritingTask): {
  title: string;
  done: string;
  announce: string;
  speech: string;
  send: string;
} {
  switch (task.kind) {
    case 'summarize':
      return {
        title: 'Summary of what you copied',
        done: 'Summarized what you copied',
        announce: 'The summary is ready.',
        speech: 'Here is the summary.',
        send: 'Send and summarize',
      };
    case 'rewrite':
      return {
        title: task.tone === null ? 'Rewritten' : `Rewritten to be ${task.tone}`,
        done: 'Rewrote what you copied',
        announce: 'The new wording is ready.',
        speech: 'Here is the new wording.',
        send: 'Send and rewrite',
      };
    case 'proofread':
      return {
        title: 'Proofread',
        done: 'Proofread what you copied',
        announce: 'The corrected text is ready.',
        speech: 'Here is the corrected text.',
        send: 'Send and proofread',
      };
    case 'translate':
      return {
        title: `Translated into ${TRANSLATE_LANGUAGES[task.to].name}`,
        done: 'Translated what you copied',
        announce: 'The translation is ready.',
        speech: 'Here is the translation.',
        send: 'Send and translate',
      };
  }
}

export const writingWords = words;

export function writtenCard(ctx: RunContext, task: WritingTask, written: Written): TextCard {
  const { title, done, announce } = words(task);
  const notes = [
    `By ${oneLine(written.model.label, 60)}, ${written.model.local ? 'on this PC' : 'in the cloud'}. Your clipboard is unchanged.`,
    ...(written.cutInput ? ['Only the first part of the text was read.'] : []),
    ...(written.cutAnswer ? ['The answer was cut short, so it cannot be copied.'] : []),
    ...(written.newAddress
      ? [
          'The answer holds a web or email address that was not in your text: check it before you use it.',
        ]
      : []),
  ];
  return {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    title,
    markdown: written.text,
    plain: true,
    inertLinks: true,
    footnote: notes.join(' '),
    // A cut answer is copied neither by the button nor by "copy that", which a card with `sensitive` keeps out of.
    ...(written.cutAnswer ? { sensitive: true } : { copyText: written.text }),
    summary: done,
    announce,
  };
}

/** The question before a text goes to a model in the cloud: which model, how much, and how it begins. */
export function writingQuestion(prepared: PreparedWriting): { title: string; detail: string } {
  const amount = `${prepared.text.length.toLocaleString('en-US')} characters${prepared.cut ? ' (the first part)' : ''}`;
  return {
    title: 'Send what you copied to a model in the cloud?',
    detail:
      `${oneLine(prepared.model.label, 60)} would be given ${amount}, which begins: “${flatten(prepared.text, PREVIEW_CHARS)}”. ` +
      'It is given no tools, and nothing else is sent.',
  };
}

const REFUSALS: Readonly<
  Record<WritingRefusal, { title: string; detail: string; tone?: 'neutral' }>
> = {
  off: {
    title: 'Rewriting what you copy is off',
    detail: 'Turn it on in Settings > Tools.',
    tone: 'neutral',
  },
  unreadable: { title: 'I could not look at the clipboard', detail: 'Ask again in a moment.' },
  excluded: {
    title: 'That copy is left alone',
    detail: 'The program that made it marked it as private.',
  },
  'unknown-source': {
    title: 'I cannot tell where that was copied from',
    detail: 'The program may have been closed since. Copy it again and ask right away.',
  },
  'password-program': {
    title: 'That copy is left alone',
    detail: 'It was copied from a password manager.',
  },
  blank: { title: 'There is no text on the clipboard', detail: '' },
  secret: {
    title: 'That copy is left alone',
    detail: 'It looks like a password, a key or a card number.',
  },
  changed: { title: 'The clipboard changed while I read it', detail: 'Ask again.' },
  'read-failed': { title: 'Another program had the clipboard open', detail: 'Ask again.' },
  'history-off': {
    title: 'There are no numbered items',
    detail: 'The clipboard history is off. Turn it on in Settings > Tools.',
  },
  private: {
    title: 'The clipboard history is not shown',
    detail: 'A private session is on.',
  },
  stale: {
    title: 'Which item?',
    detail: 'Show your clipboard history again, then ask by the number.',
  },
  'no-item': {
    title: 'That item is not there any more',
    detail: 'Show your clipboard history again.',
  },
  'too-long': {
    title: 'That is too long',
    detail: 'I would have to cut it to rewrite or translate it, so copy a shorter part.',
  },
  'cloud-off': {
    title: 'Only a model in the cloud is set up',
    detail:
      'It is not allowed to read what you copy. Turn on “Let a cloud model read what you ask about” in Settings > Tools.',
  },
  'no-model': { title: 'No language model is set up', detail: 'Add one under Settings > AI.' },
  'read-only': {
    title: 'Read-only mode is on',
    detail: 'Nothing is sent to a model in the cloud.',
  },
  'model-changed': {
    title: 'The model changed while you were asked',
    detail: 'Nothing was sent. Ask again.',
  },
  'model-failed': { title: 'The model did not answer', detail: '' },
  'no-answer': { title: 'The model gave no answer', detail: '' },
  stopped: { title: 'Stopped', detail: '', tone: 'neutral' },
  'session-ended': {
    title: 'The private session ended',
    detail: 'What was asked in it was dropped.',
  },
  'no-record': {
    title: 'Nothing was sent',
    detail: 'The log of Guardian could not be written.',
  },
};

export function writingRefusalCard(ctx: RunContext, refused: Refused): StatusCard {
  const { title, detail, tone } = REFUSALS[refused.reason];
  const said = refused.detail ?? detail;
  return statusCard(ctx, {
    tone: tone ?? 'warning',
    icon: 'info',
    title,
    ...(said === '' ? {} : { detail: said }),
  });
}
