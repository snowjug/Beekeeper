/**
 * The tools of the Queen for what was copied (TO-04, TO-05, TO-18): the history without a word of it, an item put back on the clipboard, a paste into a program that is named and a rewrite by a model on this PC.
 * No word of the clipboard reaches the model that plans the task, nor the one that looks a step over: a list says the kind, the length, the program and the age of each item, the questions say the same, and
 * what is pasted or rewritten is read and written by the program alone. An item is named by its number in the list that the task was given, never in the one that the bar shows, and a yes holds to what was
 * asked about: the item by its id, the clipboard by its sequence number. A paste always asks, and is not made where the question of the bar would warn of more than what this one says.
 */
import { z } from 'zod';
import type { Card, CommandResult, TextCard } from '@shared/cards';
import { TRANSLATE_CODES, TRANSLATE_LANGUAGES } from '@shared/circle/translate';
import { singleLine } from '@shared/guardian/text';
import { CLIPBOARD_KINDS, type ClipboardKind } from '@shared/hive/tools/clipboard/item';
import { isBrowser } from '@shared/hive/tools/clipboard/transfer';
import { TONES, type WritingTask } from '@shared/hive/tools/clipboard/writing';
import { ProgramNameSchema } from '@shared/hive/tools/windows/program';
import { statusCard } from '../../../commands/lib/status';
import type { AnyCommandModule, RunContext } from '../../../commands/types';
import { codeSpan } from '../files/present';
import { hiddenModule } from '../hidden';
import { defineTool, type HiveTool, type ToolContext } from '../types';
import type { ClipboardHistory, ItemMeta } from './history';
import type { ClipboardProbe } from './ports';
import { ageText, failureCard, KIND_WORDS, refusalCard } from './present';
import { BROWSER_WARNING, type TransferSource } from './transfer';
import { ITEM_LEFT, transferredCard, transferRefusalCard } from './transferPresent';
import type { WritingSource } from './writing';
import { writingRefusalCard, writingWords } from './writingPresent';

/** How many items of the history a task is told of. */
const MAX_SHOWN = 20;
/** How many lists of tasks are remembered. */
const MAX_TASKS = 50;
/** What the model is shown of a list, in characters. */
const LIST_CHARS = 3000;

export interface ClipboardToolsDeps {
  /** What the history keeps, without a word of it; absent where there is none. */
  history?: Pick<ClipboardHistory, 'metadata'>;
  /** The clipboard of this PC, as far as it tells what is on it without its words. */
  probe?: Pick<ClipboardProbe, 'sequence' | 'owner' | 'ready'>;
  /** Puts a rewrite on the clipboard. */
  write?: (text: string) => Promise<void>;
  /** Whether Guardian still lets tasks do this: asked again before each read, model and write, and right before the keys, for the leave may be taken back while a step runs. */
  allowed: (kind: ClipboardStep) => boolean;
  /** Whether a private session is on now: a task that was asked in one that has ended does nothing more, as the tools for files do. */
  isPrivate: () => boolean;
  now: () => number;
}

export type ClipboardStep = 'clipboard.read' | 'clipboard.put' | 'clipboard.transfer';

const itemNumber = z.number().int().min(1).max(MAX_SHOWN);
const listArgs = z.object({ kind: z.enum(CLIPBOARD_KINDS).optional() }).strict();
const copyArgs = z.object({ item: itemNumber }).strict();
const pasteArgs = z.object({ app: ProgramNameSchema, item: itemNumber.optional() }).strict();
const rewriteArgs = z
  .object({
    action: z.enum(['summarize', 'proofread', 'rewrite', 'translate']),
    tone: z.enum(TONES).optional(),
    language: z.enum(TRANSLATE_CODES).optional(),
    item: itemNumber.optional(),
  })
  .strict()
  .superRefine((args, ctx) => {
    if (args.action === 'translate' && args.language === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: '"language" is needed to translate',
        path: ['language'],
      });
    }
  });

/** How a step was asked: whether its task is private now, and whether the private session that it was asked in is over (never for a task that is not private). */
interface Asked {
  privately: () => boolean;
  over: () => boolean;
}
interface ListSlots extends Asked {
  kind?: ClipboardKind;
  task: string;
}
interface CopySlots extends Asked {
  id: string;
  number: number;
}
interface PasteSlots extends Asked {
  app: string;
  source: TransferSource;
  /** Where the clipboard stood when the question was made; null for an item of the history. */
  sequence: number | null;
  /** The warnings that the question said. */
  said: readonly string[];
}
interface RewriteSlots extends Asked {
  task: WritingTask;
  source: WritingSource;
  /** The copy that is rewritten; null for an item of the history. */
  sequence: number | null;
  /** Where the clipboard stood when the question was made: what the result replaces. Null when Windows would not say. */
  replaces: number | null;
}

const plural = (count: number, noun: string): string =>
  `${String(count)} ${count === 1 ? noun : `${noun}s`}`;

/** What is told of an item: never a word of it. `program` shows its program. */
const describeItem = (
  item: ItemMeta,
  now: number,
  program: (name: string) => string = (name) => name,
): string =>
  [
    KIND_WORDS[item.kind],
    plural(item.chars, 'character'),
    `from ${item.app === null ? 'an unknown program' : program(item.app)}`,
    `copied ${ageText(item.at, now)}`,
    ...(item.pinned ? ['pinned'] : []),
  ].join(', ');

function writingTaskOf(args: z.infer<typeof rewriteArgs>): { task: WritingTask; verb: string } {
  switch (args.action) {
    case 'summarize':
      return { task: { kind: 'summarize' }, verb: 'Summarize' };
    case 'proofread':
      return { task: { kind: 'proofread' }, verb: 'Proofread' };
    case 'rewrite':
      return {
        task: { kind: 'rewrite', tone: args.tone ?? null },
        verb: args.tone === undefined ? 'Rewrite' : `Make ${args.tone}`,
      };
    case 'translate': {
      // The schema says that a translation has its language.
      const to = args.language as (typeof TRANSLATE_CODES)[number];
      return {
        task: { kind: 'translate', to },
        verb: `Translate into ${TRANSLATE_LANGUAGES[to].name}`,
      };
    }
  }
}

const failed = (card: Card): CommandResult => ({ cards: [card], failed: true });

const notWritten = (ctx: RunContext, title: string, detail: string): CommandResult =>
  failed(statusCard(ctx, { tone: 'warning', icon: 'info', title, detail }));

/** The permission was taken back since the step was allowed. */
const forbidden = (ctx: RunContext): CommandResult =>
  notWritten(
    ctx,
    'Tasks may not use your clipboard now',
    'What Guardian allows was changed in Settings, so nothing was done.',
  );

function listCards(ctx: RunContext, items: readonly ItemMeta[]): Card[] {
  const head = statusCard(ctx, {
    tone: 'neutral',
    icon: 'copy',
    title:
      items.length === 0
        ? 'Nothing in the clipboard history'
        : `${plural(items.length, 'item')} in the clipboard history`,
  });
  if (items.length === 0) return [head];
  const now = ctx.now.getTime();
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: now,
    markdown: items
      .map((item, index) => `${String(index + 1)}. ${describeItem(item, now, codeSpan)}`)
      .join('\n'),
    announce: `Clipboard history, ${plural(items.length, 'item')}.`,
  };
  return [head, list];
}

export function createClipboardTools(deps: ClipboardToolsDeps): {
  tools: readonly HiveTool[];
  modules: readonly AnyCommandModule[];
  /** A private session ended, with the ids of the tasks that are private at that moment: what they ask of the clipboard from now on is dropped. */
  endPrivateSession(privateTasks: readonly string[]): void;
} {
  /** The tasks that were private when a private session ended: also once another session has begun. */
  const expired = new Set<string>();
  const expire = (tasks: readonly string[]): void => {
    for (const task of tasks) expired.add(task);
    for (const task of expired) {
      if (expired.size <= MAX_TASKS) break;
      expired.delete(task);
    }
  };
  const askedIn = (ctx: ToolContext): Asked => {
    const task = ctx.taskId ?? 'task';
    const privately = ctx.isPrivate ?? (() => false);
    return { privately, over: () => privately() && (expired.has(task) || !deps.isPrivate()) };
  };

  /** The ids of the items in the order in which each task was told of them. */
  const lists = new Map<string, readonly string[]>();
  const remember = (task: string, ids: readonly string[]): void => {
    lists.delete(task);
    lists.set(task, ids);
    const [oldest] = lists.keys();
    if (lists.size > MAX_TASKS && oldest !== undefined) lists.delete(oldest);
  };

  /** The item that a number of the task's list names, or why none. */
  const named = (
    task: string,
    number: number,
  ): { ok: true; item: ItemMeta } | { ok: false; message: string } => {
    const ids = lists.get(task);
    if (ids === undefined) {
      return {
        ok: false,
        message:
          'List the clipboard history first (list_clipboard_history): an item is named by its number in that list.',
      };
    }
    const kept = deps.history?.metadata();
    if (kept === undefined || !kept.ok) {
      return {
        ok: false,
        message:
          'The clipboard history cannot be looked at now: it is off, or a private session is on.',
      };
    }
    const item = kept.value.find((entry) => entry.id === ids[number - 1]);
    return item === undefined
      ? {
          ok: false,
          message: `There is no item ${String(number)} in the list of this task any more. List it again.`,
        }
      : { ok: true, item };
  };

  /** What is on the clipboard now, without its words; null while it cannot be told. */
  const onClipboard = (): { sequence: number; app: string | null } | null => {
    const sequence = deps.probe?.sequence() ?? null;
    return sequence === null ? null : { sequence, app: deps.probe?.owner()?.app ?? null };
  };

  /** The module of the clipboard is loaded at its first look, which it cannot answer yet: it is waited for before a question that needs it. */
  const loaded = async (): Promise<void> => {
    await deps.probe?.ready?.();
  };

  /**
   * Why a step of a task asked in a private session that has ended is not done. Asked again after the last wait of a step that changed something: the session may have ended meanwhile, and the task is then
   * told what may have changed and nothing of what it was.
   */
  const dropped = (
    ctx: RunContext,
    asked: Asked,
    detail = 'What was asked in it was dropped.',
  ): CommandResult | null =>
    asked.over() ? notWritten(ctx, 'The private session ended', detail) : null;

  /** What a paste or a rewrite is of, or why it cannot be told. */
  const wanted = (
    task: string,
    item: number | undefined,
  ):
    | {
        ok: true;
        source: { kind: 'current' } | { kind: 'entry'; id: string };
        /** The copy that is asked about; null for an item of the history. */
        sequence: number | null;
        /** Where the clipboard stands as the question is made; null when it cannot be told. */
        replaces: number | null;
        what: string;
        from: string;
      }
    | { ok: false; message: string } => {
    if (item !== undefined) {
      const found = named(task, item);
      if (!found.ok) return found;
      return {
        ok: true,
        source: { kind: 'entry', id: found.item.id },
        sequence: null,
        replaces: onClipboard()?.sequence ?? null,
        what: `item ${String(item)} of the clipboard list`,
        from: `It is ${describeItem(found.item, deps.now())}.`,
      };
    }
    const now = onClipboard();
    if (now === null) {
      return { ok: false, message: 'The clipboard cannot be looked at yet. Try again.' };
    }
    return {
      ok: true,
      source: { kind: 'current' },
      sequence: now.sequence,
      replaces: now.sequence,
      what: 'what is on your clipboard',
      from:
        now.app === null
          ? 'Which program copied it cannot be told.'
          : `It was copied from ${now.app}.`,
    };
  };

  /** A step of a task asked in a private session that has ended is refused as it is planned: nothing is looked at, and nothing is asked. */
  const ENDED = {
    ok: false,
    message: 'The private session ended: what was asked in it was dropped.',
  } as const;

  const listHistory = defineTool({
    name: 'list_clipboard_history',
    description:
      'List what the user copied lately, newest first after the pinned items: for each its number, kind, length, the program it came from and its age. The text is never shown to you. Use the numbers with copy_clipboard_item, paste_clipboard and rewrite_clipboard.',
    args: listArgs,
    plan: (args, ctx) => {
      const when = askedIn(ctx);
      if (when.over()) return ENDED;
      return {
        ok: true,
        command: 'tools-clipboard-list',
        slots: {
          ...(args.kind === undefined ? {} : { kind: args.kind }),
          task: ctx.taskId ?? 'task',
          ...when,
        } satisfies ListSlots,
        gate: {
          kind: 'clipboard.read',
          summary: 'List what was copied, without its text',
          audit: 'List the clipboard history',
        },
        observationChars: LIST_CHARS,
      };
    },
  });

  const copyItem = defineTool({
    name: 'copy_clipboard_item',
    description:
      'Put an item of the list of list_clipboard_history back on the clipboard. You are not shown its text.',
    args: copyArgs,
    plan: ({ item }, ctx) => {
      const when = askedIn(ctx);
      if (when.over()) return ENDED;
      const found = named(ctx.taskId ?? 'task', item);
      if (!found.ok) return found;
      return {
        ok: true,
        command: 'tools-clipboard-copy',
        slots: { id: found.item.id, number: item, ...when } satisfies CopySlots,
        gate: {
          kind: 'clipboard.put',
          summary: `Put item ${String(item)} of the clipboard list on your clipboard`,
          detail: `It is ${describeItem(found.item, deps.now())}.`,
          detailIsWhole: true,
          audit: 'Put a copy of the history on the clipboard',
        },
      };
    },
  });

  const paste = defineTool({
    name: 'paste_clipboard',
    description:
      'Paste what is on the clipboard, or an item of the list of list_clipboard_history ("item"), into the window of a program named by its file without .exe (notepad, winword, chrome). The user is asked first, every time. You are not shown the text.',
    args: pasteArgs,
    ready: loaded,
    plan: ({ app, item }, ctx) => {
      const when = askedIn(ctx);
      if (when.over()) return ENDED;
      const found = wanted(ctx.taskId ?? 'task', item);
      if (!found.ok) return found;
      const said = isBrowser(app) ? [BROWSER_WARNING] : [];
      const kept = item === undefined ? '' : ' Your clipboard will hold it afterwards.';
      return {
        ok: true,
        command: 'tools-clipboard-paste',
        slots: {
          app,
          source: found.source,
          sequence: found.sequence,
          said,
          ...when,
        } satisfies PasteSlots,
        gate: {
          kind: 'clipboard.transfer',
          summary: singleLine(`Paste ${found.what} into ${app}`, 280),
          detail: [`${found.from}${kept}`, ...said].join(' '),
          detailIsWhole: true,
          target: { programs: [app] },
          audit: 'Paste from the clipboard',
        },
      };
    },
  });

  const rewrite = defineTool({
    name: 'rewrite_clipboard',
    description:
      'Summarize, proofread, rewrite (with a "tone") or translate (into "language") what is on the clipboard, or an item of the list of list_clipboard_history ("item"), with a model on this PC. The result is put on the clipboard; you are not shown the text. Paste it with paste_clipboard if the user wants it somewhere.',
    args: rewriteArgs,
    ready: loaded,
    plan: (args, ctx) => {
      const when = askedIn(ctx);
      if (when.over()) return ENDED;
      const found = wanted(ctx.taskId ?? 'task', args.item);
      if (!found.ok) return found;
      const { task, verb } = writingTaskOf(args);
      return {
        ok: true,
        command: 'tools-clipboard-rewrite',
        slots: {
          task,
          source: found.source,
          sequence: found.sequence,
          replaces: found.replaces,
          ...when,
        } satisfies RewriteSlots,
        gate: {
          kind: 'clipboard.put',
          summary: singleLine(
            `${verb} ${found.what} with a model on this PC and put the result on your clipboard`,
            280,
          ),
          detail: `${found.from} The result replaces what is on your clipboard.`,
          detailIsWhole: true,
          audit: 'Rewrite what was copied',
        },
      };
    },
  });

  const modules: AnyCommandModule[] = [
    hiddenModule(
      'tools-clipboard-list',
      144,
      'List the clipboard history',
      (slots, ctx): CommandResult => {
        const history = ctx.services.tools?.clipboard;
        if (history === undefined) return failed(refusalCard(ctx, 'off'));
        if (!deps.allowed('clipboard.read')) return forbidden(ctx);
        const { kind, task } = slots as ListSlots;
        const over = dropped(ctx, slots as ListSlots);
        if (over !== null) return over;
        const kept = history.metadata();
        if (!kept.ok) return failed(failureCard(ctx, kept.reason));
        const items = kept.value
          .filter((item) => kind === undefined || item.kind === kind)
          .slice(0, MAX_SHOWN);
        remember(
          task,
          items.map((item) => item.id),
        );
        return { cards: listCards(ctx, items) };
      },
    ),
    hiddenModule(
      'tools-clipboard-copy',
      145,
      'Put a copy on the clipboard',
      async (slots, ctx): Promise<CommandResult> => {
        const history = ctx.services.tools?.clipboard;
        if (history === undefined) return failed(refusalCard(ctx, 'off'));
        if (!deps.allowed('clipboard.put')) return forbidden(ctx);
        const { id, number } = slots as CopySlots;
        const over = dropped(ctx, slots as CopySlots);
        if (over !== null) return over;
        const held = ctx.holdEffect?.(ctx.signal);
        let done: Awaited<ReturnType<typeof history.recopy>>;
        try {
          done = await history.recopy({ id }, held?.signal ?? ctx.signal);
        } finally {
          held?.release();
        }
        if (!done.ok) return failed(failureCard(ctx, done.reason));
        return (
          dropped(ctx, slots as CopySlots, 'The item may be on your clipboard.') ?? {
            cards: [
              statusCard(ctx, {
                tone: 'success',
                icon: 'copy',
                title: `Item ${String(number)} is on the clipboard`,
                detail: `It is ${describeItem(done.value, ctx.now.getTime())}.`,
              }),
            ],
          }
        );
      },
    ),
    hiddenModule(
      'tools-clipboard-paste',
      146,
      'Paste from the clipboard',
      async (slots, ctx): Promise<CommandResult> => {
        const transfer = ctx.services.tools?.transfer;
        if (transfer === undefined || transfer.unavailable() !== null) {
          return failed(transferRefusalCard(ctx, { ok: false, reason: 'off' }));
        }
        const { app, source, sequence, said } = slots as PasteSlots;
        const asked = slots as PasteSlots;
        const over = dropped(ctx, asked);
        if (over !== null) return over;
        // The engine asks the permission of no one (the paste of the bar needs none): a task's leave is asked here, and again by the engine right before the keys, as is whether its private session is over.
        const mayPaste = (): boolean => deps.allowed('clipboard.transfer') && !asked.over();
        if (!deps.allowed('clipboard.transfer')) return forbidden(ctx);
        // What was asked about, and nothing that was copied since.
        const changed = (): boolean => sequence !== null && deps.probe?.sequence() !== sequence;
        const moved = (): CommandResult =>
          failed(transferRefusalCard(ctx, { ok: false, reason: 'changed' }));
        if (changed()) return moved();
        const ready = await transfer.prepare(app, source, ctx.signal);
        if (ctx.signal.aborted) return { cards: [] };
        if (!ready.ok) return failed(transferRefusalCard(ctx, ready));
        const { prepared } = ready;
        if (sequence !== null && prepared.sequence !== sequence) return moved();
        const unsaid = prepared.warnings.filter((warning) => !said.includes(warning));
        if (unsaid.length > 0) {
          return notWritten(
            ctx,
            'Paste this one from the bar',
            `${unsaid.join(' ')} Say “paste what I copied into ${app}”: the bar shows what would be pasted, and where.`,
          );
        }
        const held = ctx.holdEffect?.(ctx.signal);
        let done: Awaited<ReturnType<typeof transfer.run>>;
        try {
          done = await transfer.run(prepared, held?.signal ?? ctx.signal, {
            allowed: mayPaste,
            privately: asked.privately,
          });
        } finally {
          held?.release();
        }
        // Windows that refuses the keys may have taken a part of them: the text may be in the window already, and the task asks before what it does next, as after a paste.
        if (!done.ok && done.reason === 'refused') {
          return {
            cards: [
              statusCard(ctx, {
                tone: 'warning',
                icon: 'info',
                title: 'Windows did not take all the keys',
                detail: `Look at ${app}: a part of the paste may have happened.`,
              }),
            ],
            failed: true,
            sensitive: 'clipboard',
          };
        }
        if (!done.ok) {
          // A history item that was put on the clipboard for the keys stays there, though nothing was pasted.
          const left = done.put === true ? ITEM_LEFT : undefined;
          return dropped(ctx, asked, left) ?? failed(transferRefusalCard(ctx, done));
        }
        // What was pasted can be read back off the window: the task asks before what it does next.
        const late = dropped(ctx, asked, `The text may be in ${app}.`);
        return { ...(late ?? { cards: [transferredCard(ctx, done)] }), sensitive: 'clipboard' };
      },
    ),
    hiddenModule(
      'tools-clipboard-rewrite',
      147,
      'Rewrite what was copied',
      async (slots, ctx): Promise<CommandResult> => {
        const writing = ctx.services.tools?.writing;
        const write = deps.write;
        if (writing === undefined || write === undefined || writing.unavailable() !== null) {
          return failed(writingRefusalCard(ctx, { ok: false, reason: 'off' }));
        }
        const { task, source, sequence, replaces } = slots as RewriteSlots;
        const mayPut = (): boolean => deps.allowed('clipboard.put');
        if (!mayPut()) return forbidden(ctx);
        const over = dropped(ctx, slots as RewriteSlots);
        if (over !== null) return over;
        const moved = (): CommandResult =>
          failed(writingRefusalCard(ctx, { ok: false, reason: 'changed' }));
        if (sequence !== null && deps.probe?.sequence() !== sequence) return moved();
        // The result replaces what was on the clipboard at the question: a copy made since (while the text is read or the model works) is not written over, and with no number of that moment nothing is.
        if (replaces === null) {
          return notWritten(
            ctx,
            'I cannot tell what is on your clipboard',
            'So a result would not be put over it. Ask again in a moment.',
          );
        }
        const ready = await writing.prepare(task, source, { localOnly: true });
        if (ctx.signal.aborted) return { cards: [] };
        if (!ready.ok) {
          return ready.reason === 'cloud-off'
            ? notWritten(
                ctx,
                'A task rewrites only with a model on this PC',
                'Set one up in Settings > AI, or ask in the bar to use a model in the cloud.',
              )
            : failed(writingRefusalCard(ctx, ready));
        }
        // What was read is what was asked about.
        if (sequence !== null && ready.prepared.sequence !== sequence) return moved();
        if (!mayPut()) return forbidden(ctx);
        // No model reads it once the private session that it was asked in is over.
        const gone = dropped(ctx, slots as RewriteSlots);
        if (gone !== null) return gone;
        const held = ctx.holdEffect?.(ctx.signal);
        const signal = held?.signal ?? ctx.signal;
        try {
          const written = await writing.run(
            ready.prepared,
            signal,
            (slots as RewriteSlots).privately,
          );
          if (!written.ok) return failed(writingRefusalCard(ctx, written));
          if (written.cutAnswer) {
            return notWritten(ctx, 'The answer was cut short', 'So it was not copied.');
          }
          if (written.newAddress) {
            return notWritten(
              ctx,
              'The answer holds an address that was not in your text',
              'So it was not copied. Ask in the bar to see it and check it.',
            );
          }
          if (ctx.beforeHandoff !== undefined && !(await ctx.beforeHandoff())) {
            return notWritten(ctx, 'Not copied', 'What was allowed does not hold any more.');
          }
          if (signal.aborted) {
            return failed(writingRefusalCard(ctx, { ok: false, reason: 'stopped' }));
          }
          if (!mayPut()) return forbidden(ctx);
          const late = dropped(ctx, slots as RewriteSlots);
          if (late !== null) return late;
          // Electron commits the write during the call (a `ScopedClipboardWriter` that ends before the promise resolves), so nothing of this program can come between this check and the write.
          if (deps.probe?.sequence() !== replaces) {
            return notWritten(
              ctx,
              'You copied something else meanwhile',
              'So the result was not put over it.',
            );
          }
          try {
            await write(written.text);
          } catch {
            return notWritten(
              ctx,
              'I could not put it on the clipboard',
              'Another program may have it open.',
            );
          }
          const after = dropped(ctx, slots as RewriteSlots, 'The result may be on your clipboard.');
          if (after !== null) return after;
          return {
            cards: [
              statusCard(ctx, {
                tone: 'success',
                icon: 'copy',
                title: `${writingWords(task).done}: the result is on your clipboard`,
                detail: [
                  `${plural(written.text.length, 'character')}, by ${singleLine(written.model.label, 60)}, on this PC.`,
                  ...(written.cutInput ? ['Only the first part of the text was read.'] : []),
                ].join(' '),
              }),
            ],
          };
        } finally {
          held?.release();
        }
      },
    ),
  ];

  return {
    tools: [listHistory, copyItem, paste, rewrite] as HiveTool[],
    modules,
    endPrivateSession: (privateTasks) => {
      expire(privateTasks);
      lists.clear();
    },
  };
}
