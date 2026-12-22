/**
 * "summarize budget.docx", "give me a summary of the report in my downloads", "summarize 2": the document is found by its name, read, and summarized by a model on this PC. A model in the
 * cloud gets its words only after a question that says which model and how much of which document, and only when Settings lets it. The words of a request must name a file (an ending, a word
 * such as "document", or a folder): "summarize my day" or "summarize this" are not this command.
 */
import { defineCommand } from '../types';
import {
  cloudQuestion,
  documentChoicesCard,
  summaryCard,
  summaryRefusalCard,
} from '../../hive/tools/files/summaries/present';
import type { Refused, Summary } from '../../hive/tools/files/summaries/engine';
import { statusCard } from '../lib/status';
import { FOLDER, FOLDER_WORDS } from './organizeFiles';
import { lastListed, whichOf, WHICH, type Listed } from './searchFiles';

const ASK = String.raw`(?:summari[sz]e|sum\s+up|tl\s*;?\s*dr(?:\s+of)?|(?:(?:give|show|get|make|find|write|pull\s+up)(?:\s+me)?\s+)?(?:(?:a|the)\s+)?(?:(?:short|quick|brief)\s+)?summary\s+of)`;
const ASKED = new RegExp(String.raw`^${ASK}\s*:?\s+(.+)$`);
const IN_FOLDER = new RegExp(
  String.raw`^(.*?)\s+(?:in|from|inside)\s+(?:my\s+|the\s+)?${FOLDER}(?:\s+folder)?$`,
);
const NOUN = String.raw`(?:(?:word|text|powerpoint)\s+)?(?:file|document|doc|presentation|slide\s*deck|slides|deck)`;
const NOUN_FIRST = new RegExp(
  String.raw`^(?:(?:the|my|a)\s+)?${NOUN}\s+(?:(?:called|named|titled|about|on|for|regarding)\s+)?(.+)$`,
);
const NOUN_LAST = new RegExp(String.raw`^(?:(?:the|my)\s+)?(.+?)\s+${NOUN}$`);
/** The endings that say a word is a file name, also of the kinds that are not read yet (the answer then says so). */
const ENDING =
  /\.(?:txt|md|markdown|csv|tsv|json|xml|ya?ml|ini|rst|log|html?|docx|pptx|odt|odp|pdf|docm|doc|rtf|xlsx|xls|pptm|ppt)$/;
/** What names no document: words for many of them, and words that point at what is on the screen. A name with an ending is one all the same. */
const NO_NAME =
  /^(?:all|everything|stuff|things|files|documents|docs|it|this|that|these|those|my|the|a|word|text|powerpoint)\b/;
const ON_SCREEN = /^the\s+(?:open|current|selected|highlighted)\b|\bon\s+(?:the|my)\s+screen\b/;
const URL = /\bhttps?:|\bwww\./;
/** A second step ("and email it to Sam") makes it a task, which this command does not do. */
export const SECOND_STEP =
  /(?:\band|\bthen|,)\s+(?:then\s+)?(?:e-?mail|send|share|save|copy|paste|translate|read|open|print|post|upload)\b/;

const NUMBERED = new RegExp(
  String.raw`^(?:summari[sz]e|sum\s+up)\s+(?:the\s+)?(?:(?:number|file|document|result)\s+)?(?:#\s*)?${WHICH}(?:\s+(?:one|file|document|result))?$`,
);
const THAT_ONE =
  /^(?:summari[sz]e|sum\s+up)\s+(?:it|that|that one|that file|the file|the result|the document)$/;

type SummarizeSlots =
  | { kind: 'name'; name: string; folder: string | undefined }
  | { kind: 'number'; number: number; listed: Listed[] };

/** The name (and folder) of the document that the words after the verb ask for, or null when they name no file. */
function documentAsked(asked: string): { name: string; folder: string | undefined } | null {
  if (URL.test(asked) || SECOND_STEP.test(asked) || ON_SCREEN.test(asked)) return null;
  const inFolder = IN_FOLDER.exec(asked);
  const folder = inFolder === null ? undefined : FOLDER_WORDS[inFolder[2] ?? ''];
  let rest = inFolder === null ? asked : (inFolder[1] ?? '');
  const noun = NOUN_FIRST.exec(rest) ?? NOUN_LAST.exec(rest);
  if (noun !== null) rest = noun[1] ?? '';
  const name = rest
    .replace(/^(?:my|the)\s+/, '')
    .replace(/^(["'])(.+)\1$/, '$2')
    .trim();
  const ending = ENDING.test(name);
  if (name === '' || name.length > 200 || (!ending && NO_NAME.test(name))) return null;
  return noun !== null || folder !== undefined || ending ? { name, folder } : null;
}

export const summarizeDocumentCommand = defineCommand<SummarizeSlots>({
  id: 'summarize-document',
  number: 66,
  group: 'productivity',
  title: 'Summarize a document',
  icon: 'note',
  examples: [
    'Summarize budget.docx',
    'Give me a summary of the report in my downloads',
    'Summarize the document called meeting notes',
  ],
  readsQuotedText: true,

  match(input, ctx) {
    const listed = lastListed(ctx);
    if (listed !== null) {
      const numbered = NUMBERED.exec(input.text);
      const number =
        numbered !== null
          ? whichOf(numbered[1])
          : listed.length === 1 && THAT_ONE.test(input.text)
            ? 1
            : null;
      if (number !== null) return { slots: { kind: 'number', number, listed }, score: 0.98 };
    }
    const asked = ASKED.exec(input.text)?.[1];
    if (asked === undefined) return null;
    const document = documentAsked(asked);
    return document === null ? null : { slots: { kind: 'name', ...document }, score: 0.97 };
  },

  async run(slots, ctx) {
    const summaries = ctx.services.tools?.summaries;
    const refuse = (refused: Refused) => ({
      cards: [summaryRefusalCard(ctx, refused)],
      failed: true,
    });
    if (summaries === undefined) return refuse({ ok: false, reason: 'off' });
    const held = summaries.unavailable();
    if (held !== null) return refuse({ ok: false, reason: held });

    let path: string;
    let listed: Listed[];
    if (slots.kind === 'number') {
      const entry = slots.listed[slots.number - 1];
      listed = slots.listed;
      if (entry === undefined) {
        return {
          cards: [
            statusCard(ctx, {
              tone: 'warning',
              icon: 'search',
              title: `There is no number ${slots.number} in that list`,
              detail: `It has ${listed.length === 1 ? 'one entry' : `${listed.length} entries`}.`,
            }),
          ],
          context: { found: listed },
          failed: true,
        };
      }
      if (entry.kind === 'folder') {
        return { ...refuse({ ok: false, reason: 'not-a-file' }), context: { found: listed } };
      }
      path = entry.path;
    } else {
      const found = await summaries.find(
        { name: slots.name, ...(slots.folder === undefined ? {} : { folder: slots.folder }) },
        ctx.signal,
      );
      if (!found.ok) return refuse(found);
      const [first] = found.documents;
      // A name that more than one file has, or that was not looked for everywhere, is the user's to choose.
      if (first === undefined || found.documents.length !== 1 || found.more) {
        return {
          cards: [documentChoicesCard(ctx, found.documents, found.more)],
          speech: 'I found more than one. Which one should I summarize?',
          context: { found: found.documents.map((entry) => ({ path: entry.path, kind: 'file' })) },
          pin: true,
        };
      }
      path = first.path;
      listed = [{ path, kind: 'file' }];
    }
    const context = { found: listed };

    const ready = await summaries.prepare(path, ctx.signal);
    if (!ready.ok) return { ...refuse(ready), context };
    const { prepared } = ready;
    if (prepared.model.local) {
      const summary = await summaries.summarize(prepared, ctx.signal);
      if (!summary.ok) return { ...refuse(summary), context };
      return {
        cards: [summaryCard(ctx, prepared.name, summary)],
        speech: 'Here is the summary.',
        context,
        pin: true,
      };
    }

    let result: Summary | Refused | undefined;
    const words = cloudQuestion(prepared);
    const question = ctx.services.confirm.request({
      action: 'send-to-cloud',
      title: words.title,
      detail: words.detail,
      confirmLabel: 'Send and summarize',
      danger: false,
      run: async (signal) => {
        result = await summaries.summarize(prepared, signal);
        if (!result.ok && result.reason === 'stopped') throw new Error('stopped');
      },
      outcome: () => {
        if (result === undefined) return undefined;
        return result.ok
          ? summaryCard(ctx, prepared.name, result)
          : summaryRefusalCard(ctx, result);
      },
    });
    return {
      // The summary that follows is private, so "copy that" does not go back to an answer before it.
      cards: [
        { ...question, sensitive: true, summary: 'Asked before a document went to the cloud' },
      ],
      speech: 'Please confirm on the screen before I send the document to the cloud.',
      context,
      pin: true,
    };
  },
});
