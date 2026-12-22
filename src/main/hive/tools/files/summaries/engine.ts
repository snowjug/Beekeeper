/**
 * Summarizing one document of the user with a language model (TO-13): the one place that decides, whatever asks, which file may be read, which model may be given its words, and what of them.
 *
 * A search finds the file, it is read carefully (`read.ts`), its words are taken out (`extract.ts`), passwords, card numbers, keys and ID numbers that can be told are masked, and the words go,
 * marked as data and with no tool to use, to one model and no other. A model in the cloud gets them only when the user allowed that in Settings, after a question that says which model and how
 * much, and when it was asked about; what was asked about is looked at again before anything is sent.
 */
import { win32 } from 'node:path';
import type { ProviderInfo } from '@shared/ai/providers';
import { singleLine } from '@shared/guardian/text';
import { MAX_WORDS, type FileQuery } from '@shared/hive/tools/fileQuery';
import type { ChatRequest, FinishReason } from '../../../../ai/chat';
import { describeFailure } from '../../../../ai/errors';
import type { RunEvent } from '../../../../ai/fallback';
import { hideSensitive } from '../../../../guardian/mask';
import { UNTRUSTED_DATA_POLICY, wrapUntrusted } from '../../../../guardian/untrusted';
import type { FileSearchPort } from '../../ports';
import { inside } from '../changes/guard';
import { documentKind, extractText, type DocumentKind } from './extract';
import { readDocument, type ReadDeps, type ReadLimits, type ReadRefusal } from './read';

/** The most characters of a document that are given to a model on this PC, whose room is small, and to one in the cloud. */
export const LOCAL_CHARS = 12_000;
export const CLOUD_CHARS = 48_000;
/** What is masked before it is cut to what is sent: a secret that stands across the cut is masked whole. */
const MASK_MARGIN = 8_000;
const TEXT_LIMITS: ReadLimits = { maxBytes: 400_000, partial: true };
const PACKAGE_LIMITS: ReadLimits = { maxBytes: 20 * 1024 * 1024, partial: false };
/** The most that a summary may be: an answer that goes on is not a summary, and is ended. */
const MAX_SUMMARY_CHARS = 8_000;
const MAX_FOUND = 50;
/** The most files that are offered to choose from. */
export const MAX_CHOICES = 5;

export interface SummaryModels {
  /** The model that a summary would be asked of first, of those on this PC only or of all that the settings allow; null when there is none. */
  choose(localOnly: boolean): ProviderInfo | null;
  /** Asks that model, and no other. Throws an `AiError`. */
  run(request: ChatRequest, signal: AbortSignal, model: ProviderInfo): AsyncIterable<RunEvent>;
}

/** What the audit log is told of a summary that is asked of a model: numbers and the model, never a file name or a word of the document. */
export interface SummaryNote {
  phase: 'begin' | 'end';
  local: boolean;
  model: string;
  chars: number;
  ok?: boolean;
  private?: true;
}

export interface SummariesDeps extends ReadDeps {
  search: Pick<FileSearchPort, 'search'>;
  models: SummaryModels;
  /** Why nothing may be summarized now: the switch, then Guardian's permission to read files. */
  hold: () => 'off' | 'denied' | null;
  /** Whether a model in the cloud may be given a document now: the switch of Settings > Tools, and not "Keep questions on this PC". */
  cloudAllowed: () => boolean;
  readOnly: () => boolean;
  isPrivate: () => boolean;
  nonce: () => string;
  /** False is that the log could not be written, and then nothing is sent. */
  audit: (note: SummaryNote) => boolean;
}

export type SummaryRefusal =
  | ReadRefusal
  | 'off'
  | 'denied'
  | 'not-found'
  | 'unsupported'
  | 'binary'
  | 'bad-format'
  | 'empty'
  /** No model is set up that may be asked. */
  | 'no-model'
  /** Only a model in the cloud is set up, and the cloud is not allowed. */
  | 'cloud-off'
  /** A model in the cloud is not asked while read-only mode is on. */
  | 'read-only'
  /** A list of passwords is not sent to the cloud. */
  | 'credentials'
  | 'session-ended'
  /** The model that was asked about is not the one that would be asked now. */
  | 'model-changed'
  | 'no-record'
  | 'no-answer'
  | 'model-failed';

export interface Refused {
  ok: false;
  reason: SummaryRefusal;
  /** For `model-failed`: what the model's side said, in words for the user. */
  message?: string;
}

export interface FoundDocument {
  path: string;
  name: string;
  /** Where it is, from the folder of the user that holds it: "Downloads\Work". */
  where: string;
}

export interface PreparedSummary {
  name: string;
  where: string;
  /** How many characters of the document are given to the model. */
  chars: number;
  /** Not all of the document is given. */
  cut: boolean;
  /** The document holds words that try to give orders to a model. */
  injection: boolean;
  model: ProviderInfo;
  request: ChatRequest;
  /** It was made in a private session: nothing is done with it once that session is over. */
  private: boolean;
  session: number;
  /** How many changes had found a permission taken back when its preparing began: one more, and nothing is done with it. */
  since: number;
  /** The same of what only a model in the cloud needs: the cloud switch and read-only mode. */
  cloudSince: number;
}

export interface Summary {
  ok: true;
  text: string;
  model: ProviderInfo;
  cutInput: boolean;
  cutAnswer: boolean;
  injection: boolean;
}

export interface Summaries {
  unavailable(): 'off' | 'denied' | null;
  /** The documents that a name may mean: one when the name is one file's, several to choose from, or none. */
  find(
    request: { name: string; folder?: string },
    signal: AbortSignal,
  ): Promise<{ ok: true; documents: FoundDocument[]; more: boolean } | Refused>;
  /** Reads the document and chooses the model; nothing is sent. */
  prepare(
    path: string,
    signal: AbortSignal,
  ): Promise<{ ok: true; prepared: PreparedSummary } | Refused>;
  /** Asks the model of the prepared summary, after looking again at whether it may still be asked. */
  summarize(prepared: PreparedSummary, signal: AbortSignal): Promise<Summary | Refused>;
  /** A setting may have turned: a summary that a model is writing and that may no longer be made is ended. */
  refresh(): void;
  endPrivateSession(): void;
}

const refused = (reason: SummaryRefusal, message?: string): Refused => ({
  ok: false,
  reason,
  ...(message === undefined ? {} : { message }),
});

/** Names are compared as a person types them: no case, and the straight quotes and dashes for the curly ones and the long ones. */
export const foldName = (name: string): string =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

const stemOf = (name: string): string => name.slice(0, name.length - win32.extname(name).length);

/** The words of a name, as a search takes them. */
const wordsOf = (name: string): string[] =>
  foldName(name)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== '')
    .slice(0, MAX_WORDS);

const CREDENTIAL_NAME =
  /pass(?:word|wd|phrase)s?|credentials?|secrets?|logins?|recovery.?codes?|seed.?phrase/i;
const PASSWORD_COLUMN = /(?:^|[,;\t])\s*"?(?:password|passwd|pwd)"?\s*(?:[,;\t]|$)/i;

/** Whether a document looks like a list of passwords, by its name or by the heads of its columns: a browser's export of them, or a note of them. */
const listsPasswords = (name: string, text: string): boolean =>
  CREDENTIAL_NAME.test(name) || text.split('\n', 3).some((line) => PASSWORD_COLUMN.test(line));

const INSTRUCTIONS = [
  'You summarize a document for the person whose document it is.',
  UNTRUSTED_DATA_POLICY,
  'Write only the summary: one sentence that says what the document is, then its main points as a short list of at most 8 lines, at most 200 words in all. Say nothing that the document does not say, and give no links.',
].join(' ');

export function createSummaries(deps: SummariesDeps): Summaries {
  /** Which private session is on, counted by their ends. */
  let session = 0;
  /** The changes that found the permission taken back, and why the last one did: what began before one is not made, though it is given again. */
  let withdrawals = 0;
  let withdrawnAs: SummaryRefusal | null = null;
  const withdrawnSince = (since: number): SummaryRefusal | null =>
    withdrawals === since ? null : withdrawnAs;
  /** The same of the cloud switch and read-only mode, which only a model in the cloud needs. */
  let cloudWithdrawals = 0;
  let cloudWithdrawnAs: SummaryRefusal | null = null;
  const cloudBar = (): SummaryRefusal | null => {
    if (!deps.cloudAllowed()) return 'cloud-off';
    return deps.readOnly() ? 'read-only' : null;
  };

  const whereOf = (path: string): string => {
    const root = deps.roots().find((candidate) => inside(candidate, path));
    if (root === undefined) return win32.basename(win32.dirname(path));
    const within = win32.relative(root, win32.dirname(path));
    return within === '' ? win32.basename(root) : win32.join(win32.basename(root), within);
  };

  const sameModel = (a: ProviderInfo, b: ProviderInfo | null): boolean =>
    b !== null &&
    a.id === b.id &&
    a.model === b.model &&
    a.local === b.local &&
    a.endpoint === b.endpoint;

  /** Why a prepared summary may not be asked for now: the switch, Guardian's permission, its private session and, for a model in the cloud, the cloud switch and read-only mode. */
  const barred = (prepared: PreparedSummary): SummaryRefusal | null => {
    const reason = deps.hold() ?? withdrawnSince(prepared.since);
    if (reason !== null) return reason;
    if (prepared.private && (session !== prepared.session || !deps.isPrivate())) {
      return 'session-ended';
    }
    if (prepared.model.local) return null;
    return cloudBar() ?? (cloudWithdrawals === prepared.cloudSince ? null : cloudWithdrawnAs);
  };

  /** One for each summary that a model is writing: it looks again at whether that may go on. */
  const writing = new Set<() => unknown>();
  const lookAgain = (): void => {
    for (const look of writing) look();
  };

  return {
    unavailable: deps.hold,

    async find({ name, folder }, signal) {
      const reason = deps.hold();
      if (reason !== null) return refused(reason);
      const words = wordsOf(name);
      if (words.length === 0) return refused('not-found');
      const query: FileQuery = {
        words,
        kinds: [],
        extensions: [],
        include: 'files',
        ...(folder === undefined ? {} : { root: folder.toLowerCase() }),
      };
      const { found, truncated } = await deps.search.search(query, MAX_FOUND, signal);
      if (signal.aborted) return refused('stopped');
      const files = found.filter((file) => file.kind !== 'folder');
      if (files.length === 0) return refused('not-found');
      const wanted = foldName(name);
      // A file of that very name is meant, readable or not: another whose name only holds the words never takes its place.
      const named = files.filter((file) => foldName(file.name) === wanted);
      const documents = (named.length > 0 ? named : files).filter(
        (file) => documentKind(file.name) !== null,
      );
      if (documents.length === 0) return refused('unsupported');
      const exact = documents.filter(
        (file) => foldName(file.name) === wanted || foldName(stemOf(file.name)) === wanted,
      );
      // One file is meant when the name is its own, or when nothing else was found: never when not everything was looked at.
      const best = exact.length > 0 ? exact : documents;
      const chosen =
        !truncated && best.length === 1
          ? best
          : [...exact, ...documents.filter((file) => !exact.includes(file))];
      return {
        ok: true,
        documents: chosen
          .slice(0, MAX_CHOICES)
          .map((file) => ({ path: file.path, name: file.name, where: whereOf(file.path) })),
        more: truncated || chosen.length > MAX_CHOICES,
      };
    },

    async prepare(path, signal) {
      const reason = deps.hold();
      if (reason !== null) return refused(reason);
      const privately = deps.isPrivate();
      const began = session;
      const since = withdrawals;
      const cloudSince = cloudWithdrawals;
      const name = win32.basename(path);
      const kind: DocumentKind | null = documentKind(name);
      if (kind === null) return refused('unsupported');
      const limits = kind === 'text' || kind === 'html' ? TEXT_LIMITS : PACKAGE_LIMITS;
      const held = (): boolean => deps.hold() === null && withdrawnSince(since) === null;
      const read = await readDocument(deps, path, limits, signal, held);
      const gone = deps.hold() ?? withdrawnSince(since);
      if (gone !== null) return refused(gone);
      if (!read.ok) return refused(read.why);
      const extracted = extractText(kind, read.bytes, read.cut);
      if (!extracted.ok) {
        return refused(extracted.why === 'unreadable' ? 'bad-format' : extracted.why);
      }
      const cloud = deps.cloudAllowed();
      const first = deps.models.choose(!cloud);
      if (first === null) {
        return refused(!cloud && deps.models.choose(false) !== null ? 'cloud-off' : 'no-model');
      }
      // What may not go to the cloud goes to a model on this PC when there is one, and is refused when there is none.
      const mayNot: SummaryRefusal | null = first.local
        ? null
        : listsPasswords(name, extracted.text)
          ? 'credentials'
          : deps.readOnly()
            ? 'read-only'
            : null;
      const model = mayNot === null ? first : deps.models.choose(true);
      if (model === null) return refused(mayNot ?? 'no-model');
      const most = model.local ? LOCAL_CHARS : CLOUD_CHARS;
      const wrapped = wrapUntrusted(extracted.text.slice(0, most + MASK_MARGIN), {
        source: 'file',
        // A name can hold a number that is as private as the words in the file. What the label of the block loses (these signs, what is not seen, doubled blanks) is taken out first, or a number
        // would be put together again after the mask.
        label: hideSensitive(singleLine(name.replace(/["<>&]/g, ''), 255)).text,
        nonce: deps.nonce(),
        maxChars: most,
        hide: true,
      });
      return {
        ok: true,
        prepared: {
          name,
          where: whereOf(path),
          chars: Math.min(wrapped.originalLength, most),
          cut: read.cut || extracted.cut === true || extracted.text.length > most,
          injection: wrapped.scan.severity === 'high',
          model,
          request: {
            messages: [
              { role: 'system', content: INSTRUCTIONS },
              { role: 'user', content: `Summarize this document.\n${wrapped.text}` },
            ],
            temperature: 0.2,
            maxOutputTokens: 700,
          },
          private: privately,
          session: began,
          since,
          cloudSince,
        },
      };
    },

    async summarize(prepared, signal) {
      const reason = barred(prepared);
      if (reason !== null) return refused(reason);
      const { model } = prepared;
      // The model that was asked about is the model that is asked: the same, at the same address.
      if (!sameModel(model, deps.models.choose(model.local))) return refused('model-changed');
      const note = (phase: SummaryNote['phase'], ok?: boolean): boolean => {
        try {
          return deps.audit({
            phase,
            local: model.local,
            model: model.model,
            chars: prepared.chars,
            ...(ok === undefined ? {} : { ok }),
            ...(prepared.private ? { private: true } : {}),
          });
        } catch {
          return false;
        }
      };
      if (!note('begin')) return refused('no-record');
      let text = '';
      let finish: FinishReason | null = null;
      // The first reason against it that is seen ends the asking for good, though it is taken away again while the model's side closes.
      const withdrawal = new AbortController();
      let revoked: SummaryRefusal | null = null;
      const look = (): SummaryRefusal | null => {
        revoked ??= barred(prepared);
        if (revoked !== null) withdrawal.abort();
        return revoked;
      };
      writing.add(look);
      try {
        const asked = AbortSignal.any([signal, withdrawal.signal]);
        for await (const event of deps.models.run(prepared.request, asked, model)) {
          if (look() !== null) break;
          if (event.type === 'text') {
            text += event.delta;
            if (text.length > MAX_SUMMARY_CHARS) {
              finish = 'length';
              break;
            }
          } else if (event.type === 'done') {
            finish = event.reason;
          }
        }
      } catch (error) {
        note('end', false);
        if (signal.aborted) return refused('stopped');
        const why = look();
        if (why !== null) return refused(why);
        return refused('model-failed', describeFailure(error));
      } finally {
        writing.delete(look);
      }
      const why = look();
      note('end', why === null);
      if (signal.aborted) return refused('stopped');
      if (why !== null) return refused(why);
      const summary = text.slice(0, MAX_SUMMARY_CHARS).trim();
      if (summary === '') return refused('no-answer');
      return {
        ok: true,
        text: summary,
        model,
        cutInput: prepared.cut,
        cutAnswer: finish === 'length',
        injection: prepared.injection,
      };
    },

    refresh() {
      const reason = deps.hold();
      if (reason !== null) {
        withdrawals += 1;
        withdrawnAs = reason;
      }
      const cloud = cloudBar();
      if (cloud !== null) {
        cloudWithdrawals += 1;
        cloudWithdrawnAs = cloud;
      }
      lookAgain();
    },

    endPrivateSession() {
      session += 1;
      lookAgain();
    },
  };
}
