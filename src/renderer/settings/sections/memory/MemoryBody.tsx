import { motion, type Variants } from 'framer-motion';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MemoryItem } from '@shared/memory/types';
import { spring } from '@renderer/motion/tokens';
import { LookAlikeMemories } from '@renderer/extras/learned/LookAlikeMemories';
import { useController } from '../../context';
import { useMemoryView } from '../../hooks/useMemoryView';
import { pluralize } from '../../lib/format';
import {
  editRefusal,
  FORGET_ALL_WITHDRAWN,
  forgetAllRefusal,
  forgetRefusal,
  keyLostNote,
  leftoverWarning,
  newestFirst,
  startFreshRefusal,
  typedNote,
} from '../../lib/memory';
import { InlineNotice } from '../../ui/InlineNotice';
import { InlineConfirm } from './InlineConfirm';
import { MemoryEditForm, type EditMessage } from './MemoryEditForm';
import { MemoryProblem } from './MemoryProblem';
import { MemoryRow } from './MemoryRow';

const groupVariants: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: spring.soft },
};

/** Where the focus goes when the row that had it is forgotten: the row that takes its place, or the heading when none is left. */
interface FocusPlan {
  /** The row that is being forgotten. */
  gone: string;
  next: string | null;
  /** The request was answered: a list that still holds `gone` then is a list where nothing was forgotten. */
  answered: boolean;
}

/** The form that is open: for which memory and which of its versions, and what is said under its field. */
interface Edit {
  id: string;
  /** The version that the row showed when the form was opened: what the user types is their change of that one, and the memory refuses it if it moved. */
  version: number;
  /** The words that the row showed then. */
  original: string;
  /** The key that the memory was kept under then, if it was kept under one: an edit whose words no longer state it ends it. */
  key: string | undefined;
  /** The words in the field are other than `original`. */
  dirty: boolean;
  /** The words are being saved. */
  busy: boolean;
  message: EditMessage | null;
}

const OPEN_FIRST = 'Save or cancel the edit that is open first.';

/** The time, brought up to date every minute so that "2 hours ago" does not stay what it was when the page opened. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

/**
 * What Beekeeper remembers: the list, what can be done to it (forget one, forget all) and, when the memory cannot be opened, why and
 * the one thing that can be done. What was done is told in words, on the page and to a screen reader; neither holds the text of a
 * memory, which is only in its row (and in the name of the button that forgets it). The memory is asked for when this is shown, and
 * not before: `off` is the memory being off while the user looks at what it kept, and `focusOnMount` is that look being asked for by
 * pressing a button that this takes the place of, so the focus goes to where the list begins.
 */
export function MemoryBody({ off, focusOnMount }: { off: boolean; focusOnMount: boolean }) {
  const controller = useController();
  const { view, privateSession: inPrivateSession, failed, refresh } = useMemoryView();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const plan = useRef<FocusPlan | null>(null);
  const forgetting = useRef(false);
  const retried = useRef(false);
  const takesFocus = useRef(focusOnMount);
  const [problem, setProblem] = useState<string | null>(null);
  /** The memory whose forget is under way: every button that changes the list is off meanwhile, and the one that was pressed says what it is doing. */
  const [pending, setPending] = useState<string | null>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  const forgetButtons = useRef(new Map<string, HTMLButtonElement>());
  const [announcement, setAnnouncement] = useState<{ n: number; text: string } | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  // What an edit said of the memory that it left without its key, for each such memory: until it is edited again, or the page is left.
  const [lost, setLost] = useState<ReadonlyMap<string, string>>(() => new Map());
  const saving = useRef(false);
  const afterEdit = useRef<string | null>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const said = useRef(0);
  const now = useNow(60_000);

  const items = useMemo(() => (view === null ? [] : newestFirst(view.items)), [view]);

  useEffect(() => {
    if (takesFocus.current) heading.current?.focus();
  }, []);

  // The list has changed: if the row that had the focus is gone, the focus goes where the plan says.
  useEffect(() => {
    const current = plan.current;
    if (current === null) return;
    if (items.some((item) => item.id === current.gone)) {
      if (current.answered) {
        plan.current = null;
        // Nothing was forgotten: the button of the row was off while the request was under way, and a button that is off keeps no focus, so it is given back, unless the user moved it meanwhile.
        const active = document.activeElement;
        if (active === null || active === document.body) {
          // Without scrolling: the words of what was refused were brought into view, and the row may be far above them.
          forgetButtons.current.get(current.gone)?.focus({ preventScroll: true });
        }
      }
      return;
    }
    plan.current = null;
    const next = current.next === null ? undefined : rows.current.get(current.next);
    (next ?? heading.current)?.focus();
  }, [items]);

  // A refusal is said under the list, which may be under the window as well: it is brought into view, and the focus stays where it is. (jsdom has no `scrollIntoView`.)
  useEffect(() => {
    const notice = problemRef.current;
    if (problem === null || notice === null || typeof notice.scrollIntoView !== 'function') return;
    notice.scrollIntoView({ block: 'nearest' });
  }, [problem]);

  // The form is closed: the focus goes to the Edit button of its row, which the row has again.
  useEffect(() => {
    if (edit !== null || afterEdit.current === null) return;
    const id = afterEdit.current;
    afterEdit.current = null;
    editButtons.current.get(id)?.focus();
  }, [edit]);

  // The memory that is being edited is not on the list any more (it was forgotten somewhere else): the form goes with it, and the focus to where the
  // list begins. It is said so, unless the list is empty, which says it better.
  useEffect(() => {
    if (edit === null || edit.busy || view === null) return;
    if (items.some((item) => item.id === edit.id)) return;
    setEdit(null);
    if (items.length > 0) setProblem(editRefusal('not-found'));
    heading.current?.focus();
  }, [edit, items, view]);

  // The list that answers "Try again" takes the place of the button that was pressed: the focus goes to where the list begins.
  useEffect(() => {
    if (!retried.current || view === null) return;
    retried.current = false;
    if (view.state === 'ready' || view.state === 'absent') heading.current?.focus();
  }, [view]);

  const tryAgain = (): void => {
    retried.current = true;
    void refresh();
  };

  /** Said to a screen reader; each call is a new node, so that the same words are heard again. */
  const announce = (text: string): void =>
    setAnnouncement((previous) => ({ n: (previous?.n ?? 0) + 1, text }));

  /** Said under the field of the form: another number each time, so that the same words are said again. */
  const say = (kind: EditMessage['kind'], text: string): EditMessage => {
    said.current += 1;
    return { n: said.current, kind, text };
  };

  /** Opens the form of a memory, unless another is open with words in it that would be lost (or are being saved): that one is kept, and the user is told. */
  const openEdit = (item: MemoryItem): void => {
    if (edit !== null && edit.dirty) {
      const message = say('note', OPEN_FIRST);
      setEdit((current) => (current === null ? current : { ...current, message }));
      return;
    }
    setProblem(null);
    setLost((current) => {
      if (!current.has(item.id)) return current;
      const next = new Map(current);
      next.delete(item.id);
      return next;
    });
    setEdit({
      id: item.id,
      version: item.version,
      original: item.text,
      key: item.key,
      dirty: false,
      busy: false,
      message: null,
    });
  };

  const markDirty = useCallback((dirty: boolean): void => {
    setEdit((current) =>
      current === null || current.dirty === dirty ? current : { ...current, dirty },
    );
  }, []);

  /** Closes the form; the focus goes to the Edit button of the row, once the row has it again. */
  const closeEdit = (id: string): void => {
    afterEdit.current = id;
    setEdit(null);
  };

  const cancelEdit = (): void => {
    if (edit !== null && !edit.busy) closeEdit(edit.id);
  };

  const saveEdit = async (words: string): Promise<void> => {
    const form = edit;
    if (form === null || saving.current) return;
    // The same words, once the blanks at their ends are cut: nothing to save, and nothing is asked of the memory.
    if (words === form.original) {
      closeEdit(form.id);
      return;
    }
    saving.current = true;
    setEdit({ ...form, busy: true, message: null });
    const keepOpen = (message: EditMessage): void =>
      setEdit((current) => (current === null ? current : { ...current, busy: false, message }));
    try {
      const result = await controller.bridge.invoke('memory:edit', {
        id: form.id,
        version: form.version,
        text: words,
      });
      if (result.ok) {
        // The list as the memory has it now, so that the row shows the new words when the form is gone.
        await refresh();
        // New words that no longer state what a typed memory was kept for end it: the memory holds the words only. The user is told once, in words that are said
        // and under the row.
        const gone =
          form.key !== undefined && result.item.key === undefined ? keyLostNote(form.key) : null;
        if (gone !== null) setLost((current) => new Map(current).set(form.id, gone));
        if (result.leftover === true) {
          // The warning says that the words were saved; the sentence of the key is another matter, and is said as well.
          setProblem(leftoverWarning('Saved'));
          if (gone !== null) announce(gone);
        } else {
          announce(gone === null ? 'Saved.' : `Saved. ${gone}`);
        }
        closeEdit(form.id);
      } else if (result.reason === 'stale') {
        setProblem(editRefusal('stale'));
        closeEdit(form.id);
        await refresh();
      } else if (result.reason === 'not-found') {
        const at = items.findIndex((one) => one.id === form.id);
        plan.current = {
          gone: form.id,
          next: items[at + 1]?.id ?? items[at - 1]?.id ?? null,
          answered: true,
        };
        setProblem(editRefusal('not-found'));
        setEdit(null);
        await refresh();
      } else {
        const about = result.reason === 'secret' || result.reason === 'invalid' ? 'words' : 'other';
        keepOpen(say(about, editRefusal(result.reason)));
        await refresh();
      }
    } catch (error) {
      controller.report('memory:edit', error);
      keepOpen(say('other', editRefusal('unknown-outcome')));
      await refresh();
    } finally {
      saving.current = false;
    }
  };

  const forget = async (item: MemoryItem): Promise<void> => {
    if (forgetting.current) return;
    forgetting.current = true;
    setPending(item.id);
    const at = items.findIndex((one) => one.id === item.id);
    plan.current = {
      gone: item.id,
      next: items[at + 1]?.id ?? items[at - 1]?.id ?? null,
      answered: false,
    };
    setProblem(null);
    try {
      const result = await controller.bridge.invoke('memory:forget', {
        id: item.id,
        version: item.version,
      });
      if (!result.ok) setProblem(forgetRefusal(result.reason));
      else if (result.leftover === true) setProblem(leftoverWarning('Forgotten'));
      else announce('Forgotten.');
    } catch (error) {
      controller.report('memory:forget', error);
      setProblem(forgetRefusal('unknown-outcome'));
    }
    if (plan.current !== null) plan.current.answered = true;
    forgetting.current = false;
    setPending(null);
    await refresh();
  };

  /** Forgets all of the list that the user was asked about, whose digest is `snapshot`: the main process does it only while the memory is that list. */
  const forgetAll = async (snapshot: string): Promise<void> => {
    const first = items[0];
    if (first !== undefined) plan.current = { gone: first.id, next: null, answered: false };
    setProblem(null);
    try {
      const result = await controller.bridge.invoke('memory:forgetAll', {
        confirm: true,
        snapshot,
      });
      if (!result.ok) setProblem(forgetAllRefusal(result.reason));
      else if (result.leftover === true) setProblem(leftoverWarning('Everything was forgotten'));
      else announce('Everything was forgotten.');
    } catch (error) {
      controller.report('memory:forgetAll', error);
      setProblem(forgetRefusal('unknown-outcome'));
    }
    if (plan.current !== null) plan.current.answered = true;
    await refresh();
  };

  const startFresh = async (): Promise<void> => {
    setProblem(null);
    try {
      const result = await controller.bridge.invoke('memory:startFresh', { confirm: true });
      if (result.ok) {
        announce('Beekeeper has started with an empty memory.');
        heading.current?.focus();
      } else {
        setProblem(startFreshRefusal(result.reason));
      }
    } catch (error) {
      controller.report('memory:startFresh', error);
      setProblem(startFreshRefusal('unknown-outcome'));
    }
    await refresh();
  };

  let body: ReactNode;
  if (view === null) {
    body = failed ? (
      <MemoryProblem kind="failed" onTryAgain={tryAgain} onStartFresh={startFresh} />
    ) : (
      <p className="px-4 py-3 text-[13px] leading-5 text-fg-muted">Reading...</p>
    );
  } else if (view.state === 'locked' || view.state === 'damaged' || view.state === 'unavailable') {
    body = <MemoryProblem kind={view.state} onTryAgain={tryAgain} onStartFresh={startFresh} />;
  } else {
    body = (
      <>
        {items.length === 0 ? (
          <p className="px-4 py-3 text-[13px] leading-5 text-fg-muted">
            {off
              ? 'Nothing is kept.'
              : 'Nothing yet. Say “remember that” and then what to remember, to the assistant.'}
          </p>
        ) : (
          <ul aria-labelledby={headingId} className="divide-y divide-line">
            {items.map((item) => (
              <MemoryRow
                key={item.id}
                ref={(node) => {
                  if (node) rows.current.set(item.id, node);
                  else rows.current.delete(item.id);
                }}
                item={item}
                now={now}
                disabled={inPrivateSession || pending !== null}
                pending={pending === item.id}
                lost={lost.get(item.id) ?? null}
                onForget={(one) => void forget(one)}
                onEdit={openEdit}
                editRef={(node) => {
                  if (node) editButtons.current.set(item.id, node);
                  else editButtons.current.delete(item.id);
                }}
                forgetRef={(node) => {
                  if (node) forgetButtons.current.set(item.id, node);
                  else forgetButtons.current.delete(item.id);
                }}
                form={
                  edit !== null && edit.id === item.id ? (
                    <MemoryEditForm
                      original={edit.original}
                      sets={typedNote(edit.key)}
                      busy={edit.busy}
                      message={edit.message}
                      onSave={(words) => void saveEdit(words)}
                      onCancel={cancelEdit}
                      onDirty={markDirty}
                    />
                  ) : null
                }
              />
            ))}
          </ul>
        )}
        <div className="px-4 py-3">
          <InlineConfirm
            label="Forget all"
            icon="trash-can"
            question={
              items.length === 1
                ? 'Forget the one thing that is kept? This cannot be undone.'
                : `Forget all ${pluralize(items.length, 'thing')}? This cannot be undone.`
            }
            confirmLabel="Forget all"
            disabled={items.length === 0 || inPrivateSession || pending !== null}
            about={view.snapshot}
            onConfirm={forgetAll}
            onWithdrawn={() => setProblem(FORGET_ALL_WITHDRAWN)}
            onDisabled={() => heading.current?.focus()}
          />
        </div>
      </>
    );
  }

  return (
    <>
      {off ? (
        <InlineNotice icon="info">
          Memory is off. The assistant neither reads nor writes it. This is what it kept before, and
          you can still change or forget it here.
        </InlineNotice>
      ) : null}
      {inPrivateSession ? (
        <InlineNotice icon="lock">
          A private session is on: nothing is remembered or forgotten until it ends.
        </InlineNotice>
      ) : null}
      <motion.section variants={groupVariants} aria-labelledby={headingId}>
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="mb-2 px-1 text-[12px] font-semibold tracking-wide text-fg-muted uppercase [overflow-wrap:anywhere]"
        >
          What Beekeeper remembers
        </h2>
        <div className="bk-glass-card divide-y divide-line rounded-card">{body}</div>
        <div role="status">
          {problem === null ? null : (
            <div ref={problemRef} className="mt-2">
              <InlineNotice tone="warning">{problem}</InlineNotice>
            </div>
          )}
        </div>
        <div role="status" className="sr-only">
          {announcement === null ? null : <span key={announcement.n}>{announcement.text}</span>}
        </div>
      </motion.section>
      <LookAlikeMemories items={items} privateSession={inPrivateSession} />
    </>
  );
}
