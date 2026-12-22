/**
 * What the user is shown of a summary of a document (TO-13): which document is meant, the question before a model in the cloud is given its words, the summary itself and why one cannot be
 * made. The names of files are whatever the disk has, so they are shown as plain words; the summary is what a model wrote from the words of a file, so its links cannot be opened and it is
 * never what "copy that" or "repeat that" take.
 */
import type { CardAction, StatusCard, TextCard } from '@shared/cards';
import { statusCard } from '../../../../commands/lib/status';
import type { RunContext } from '../../../../commands/types';
import { shownText } from '../present';
import type { FoundDocument, PreparedSummary, Refused, Summary, SummaryRefusal } from './engine';

interface Words {
  title: string;
  detail: string;
  tone?: StatusCard['tone'];
}

const WORDS: Readonly<Record<SummaryRefusal, Words>> = {
  off: {
    title: 'Summarizing documents is off',
    detail: 'Turn on “Summarize documents” in Settings > Tools.',
  },
  denied: {
    title: "I'm not allowed to read your files",
    detail: 'File access is turned off in Settings > Guardian.',
  },
  'not-found': {
    title: 'I found no document with that name',
    detail:
      'I look in your Documents, Desktop, Downloads and Pictures folders. Say more of the name, or the folder: “summarize report.docx in downloads”.',
  },
  unsupported: {
    title: "I can't read that kind of file yet",
    detail:
      'I read Word, PowerPoint, OpenDocument, web page and text files, not PDF or Excel files.',
  },
  binary: { title: 'That file is not text', detail: 'I read documents and text files only.' },
  'bad-format': {
    title: "I couldn't read that document",
    detail: 'It may be damaged, or protected by a password.',
  },
  empty: { title: 'There are no words in that document', detail: 'It may hold only pictures.' },
  'no-model': {
    title: 'No AI model is set up',
    detail: 'Add one in Settings > AI, for example a model on this PC with Ollama.',
  },
  'cloud-off': {
    title: 'No model on this PC can summarize it',
    detail:
      'Documents go to a model on this PC only. Set one up in Settings > AI, or turn on “Let a cloud model read what you ask about” in Settings > Tools and turn off “Keep questions on this PC”.',
  },
  'read-only': {
    title: 'Nothing is sent to the cloud in read-only mode',
    detail: 'Turn it off in Settings > Guardian, or set up a model on this PC.',
  },
  credentials: {
    title: "I don't send lists of passwords to the cloud",
    detail: 'This document looks like it holds passwords. A model on this PC can summarize it.',
  },
  'session-ended': { title: 'The private session is over', detail: 'Ask again.' },
  'model-changed': {
    title: 'The AI model changed',
    detail: 'Ask again: the document goes only to the model that I named.',
  },
  'no-record': {
    title: "I couldn't write the activity log",
    detail: 'Nothing was sent. What goes to a model is recorded first.',
    tone: 'error',
  },
  'no-answer': { title: 'The model gave no answer', detail: 'Try again.' },
  'model-failed': { title: 'The model could not summarize it', detail: '', tone: 'error' },
  gone: { title: 'That file is not there any more', detail: 'It may have been moved.' },
  'not-a-file': { title: 'That is not a file', detail: 'Name a document to summarize.' },
  linked: {
    title: "I don't read through links",
    detail: 'The file, or a folder on the way to it, is a link.',
  },
  hidden: { title: 'That file is hidden', detail: "I don't read hidden files." },
  cloud: {
    title: 'That file is only in the cloud',
    detail: 'Download it first: “Always keep on this device” in File Explorer.',
  },
  'too-large': {
    title: 'That document is too large',
    detail: 'I read Word, PowerPoint and OpenDocument files of up to 20 MB.',
  },
  outside: {
    title: 'That file is not in a folder that I read',
    detail: 'I read your Documents, Desktop, Downloads and Pictures folders.',
  },
  secret: {
    title: "I don't read files of keys or passwords",
    detail: 'By its name this file holds secrets, so it is left alone.',
  },
  changed: { title: 'The file changed while I was reading it', detail: 'Ask again.' },
  unreadable: {
    title: "I couldn't read that file",
    detail: 'Another program may have it open, or I may not be allowed to.',
    tone: 'error',
  },
  stopped: { title: 'Stopped', detail: 'Nothing was summarized.', tone: 'neutral' },
};

export function summaryRefusalCard(ctx: RunContext, refused: Refused): StatusCard {
  const words = WORDS[refused.reason];
  const detail = refused.message ?? words.detail;
  return statusCard(ctx, {
    tone: words.tone ?? 'warning',
    icon: 'info',
    title: words.title,
    ...(detail === '' ? {} : { detail }),
  });
}

/** Several documents may be meant: each is a button that asks for that one by its number. */
export function documentChoicesCard(
  ctx: RunContext,
  documents: readonly FoundDocument[],
  more: boolean,
): StatusCard {
  const actions: CardAction[] = documents.map((document, index) => ({
    type: 'command',
    // The whole names, on as many lines as they take: names that differ only at their ends are told apart by them.
    label: `${index + 1}. ${shownText(document.name, 255)} in ${shownText(document.where, 255)}`,
    text: `summarize ${index + 1}`,
  }));
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'search',
    title: 'Which one should I summarize?',
    detail: more
      ? 'Press one, or say “summarize 1”. There are more: say more of the name, or the folder.'
      : 'Press one, or say “summarize 1”.',
    actions,
  });
}

/** The question before the words of a document go to a model in the cloud: which model, and how much of which document. */
export function cloudQuestion(prepared: PreparedSummary): { title: string; detail: string } {
  const amount = `${prepared.chars.toLocaleString('en-US')} characters${prepared.cut ? ' (the first part)' : ''}`;
  return {
    title: `Send “${shownText(prepared.name, 255)}” to a model in the cloud?`,
    detail:
      `${shownText(prepared.model.label, 60)} would be given ${amount} of it, from ${shownText(prepared.where, 60)}, with the passwords, card numbers, keys and ID numbers ` +
      'that I can tell hidden. It is given no tools, and nothing else is sent.',
  };
}

export function summaryCard(ctx: RunContext, name: string, summary: Summary): TextCard {
  const notes = [
    `Summarized by ${shownText(summary.model.label, 60)}, ${summary.model.local ? 'on this PC' : 'in the cloud'}.`,
    ...(summary.cutInput ? ['Only the first part of the document was read.'] : []),
    ...(summary.cutAnswer ? ['The summary was cut short.'] : []),
    ...(summary.injection
      ? ['The document holds words that try to give orders to an AI: check the summary against it.']
      : []),
  ];
  return {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    title: `Summary of ${shownText(name, 80)}`,
    markdown: summary.text,
    footnote: notes.join(' '),
    inertLinks: true,
    sensitive: true,
    copyText: summary.text,
    summary: 'Summarized a document',
    announce: 'The summary is ready.',
  };
}
