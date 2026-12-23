import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import {
  describeItem,
  MAX_ITEMS,
  MAX_NAME,
  MAX_PATH,
  MAX_URL,
  WORKSPACES_GROUP_TITLE,
  WORKSPACES_SWITCH_LABEL,
  WorkspaceItemSchema,
  WorkspaceSchema,
  type Workspace,
  type WorkspaceItem,
} from '@shared/hive/tools/workspaces/model';
import { SAYABLE_NAME_RULE, isSayable } from '@shared/hive/tools/workspaces/sayable';
import type { WorkspaceSaveResult, WorkspacesListing } from '@shared/hive/tools/workspaces/ipc';
import { SNAPS, type Snap } from '@shared/hive/tools/windows/types';
import { PLACE_WORDS, WINDOWS_SWITCH_LABEL } from '@shared/hive/tools/windows/words';
import { Button, IconButton } from '@renderer/components/Button';
import {
  SelectField,
  SettingRow,
  SettingsGroup,
  StatusPill,
  ToggleRow,
} from '@renderer/components/forms';
import { showToast } from '@renderer/components/Toast';
import { useController, useView } from '@renderer/settings/context';
import { ConfirmButton } from '@renderer/settings/ui/ConfirmButton';
import { InlineNotice } from '@renderer/settings/ui/InlineNotice';
import { useToolsSwitch } from './useToolsSwitch';
import { ReadError } from './ReadError';
import { useStillThere } from './useStillThere';

const INPUT_CLASS =
  'h-9 min-w-0 rounded-control border border-line bg-sunken px-3 text-[14px] text-fg placeholder:text-fg-faint disabled:opacity-50';

type Kind = WorkspaceItem['kind'];

/** One item as it is typed: the kind, what it is (a program, a full path, an address) and, for a program, the place that its window goes to. */
interface DraftItem {
  key: number;
  kind: Kind;
  value: string;
  slot: Snap | '';
}

interface Draft {
  /** The workspace that is changed; absent for a new one. */
  id?: string;
  name: string;
  items: DraftItem[];
  /** The name that was asked to be kept and refused: it is what the complaint about the name is about, for as long as the name is still that one. */
  refused?: string;
}

const KINDS: readonly { value: Kind; label: string }[] = [
  { value: 'app', label: 'Program' },
  { value: 'file', label: 'File' },
  { value: 'url', label: 'Web page' },
];

const HINTS: Readonly<Record<Kind, string>> = {
  app: 'Program, e.g. Word or chrome',
  file: 'Full path, e.g. C:\\Users\\you\\Documents\\plan.docx',
  url: 'Web address, e.g. https://example.com/plan',
};

const MAX_VALUE: Readonly<Record<Kind, number>> = { app: 60, file: MAX_PATH, url: MAX_URL };

const upper = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const SLOT_OPTIONS = [
  { value: '', label: 'Leave the window where it opens' },
  ...SNAPS.map((snap) => ({ value: snap, label: upper(PLACE_WORDS[snap]) })),
];

const REASONS: Readonly<Record<Extract<WorkspaceSaveResult, { ok: false }>['reason'], string>> = {
  invalid: 'That is not a workspace that Beekeeper can keep.',
  'too-many': 'You have the most workspaces that Beekeeper keeps. Delete one first.',
  exists: 'There is a workspace with that name already.',
  unknown: 'That workspace is not there any more.',
  locked: 'The file that holds the workspaces is in use by another program. Try again in a moment.',
};

/** What is said of a change that the file does not have yet: it is tried again by itself, and until it is written it is gone if Beekeeper closes. */
const NOT_ON_DISK =
  'The file that holds your workspaces could not be written yet, so it will be gone if Beekeeper closes before it can. Beekeeper keeps trying.';

/** What is said of a deletion that the file does not have yet: the workspace is gone from the list and not from the file, which is what Beekeeper reads when it starts. */
const DELETE_NOT_ON_DISK =
  'The file that holds your workspaces could not be written yet, so it may come back when Beekeeper starts again. Beekeeper keeps trying, and Try again on this page asks it to now.';

let nextKey = 0;
const blankItem = (kind: Kind = 'app'): DraftItem => ({
  key: (nextKey += 1),
  kind,
  value: '',
  slot: '',
});

const draftOf = (workspace: Workspace): Draft => ({
  id: workspace.id,
  name: workspace.name,
  items: workspace.items.map((item) => ({
    key: (nextKey += 1),
    kind: item.kind,
    value: item.kind === 'app' ? item.app : item.kind === 'file' ? item.path : item.url,
    slot: item.kind === 'app' ? (item.slot ?? '') : '',
  })),
});

/** What the person typed as the items that a workspace holds, or what is wrong with them in words of ours. */
function itemsOf(
  draft: Draft,
): { ok: true; items: WorkspaceItem[] } | { ok: false; message: string } {
  const items: WorkspaceItem[] = [];
  for (const [index, one] of draft.items.entries()) {
    const value = one.value.trim();
    if (value === '') {
      return { ok: false, message: `Item ${String(index + 1)} is empty: fill it in or remove it.` };
    }
    const parsed = WorkspaceItemSchema.safeParse(
      one.kind === 'app'
        ? { kind: 'app', app: value, ...(one.slot === '' ? {} : { slot: one.slot }) }
        : one.kind === 'file'
          ? { kind: 'file', path: value }
          : { kind: 'url', url: value },
    );
    if (!parsed.success) {
      return {
        ok: false,
        message: `Item ${String(index + 1)}: ${parsed.error.issues[0]?.message ?? 'that is not something that a workspace holds'}.`,
      };
    }
    items.push(parsed.data);
  }
  return items.length === 0
    ? { ok: false, message: 'Add at least one program, file or web page.' }
    : { ok: true, items };
}

function Editor({
  draft,
  problem,
  nameRefused,
  nameRef,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  problem: string | null;
  /** The name that was typed is one that cannot be kept: the rule that says which names are allowed is then the complaint. */
  nameRefused: boolean;
  nameRef: RefObject<HTMLInputElement>;
  busy: boolean;
  onChange: (next: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const ruleId = useId();
  const setItem = (key: number, change: Partial<DraftItem>): void => {
    onChange({
      ...draft,
      items: draft.items.map((one) => (one.key === key ? { ...one, ...change } : one)),
    });
  };
  return (
    <SettingRow
      label={draft.id === undefined ? 'New workspace' : 'Change the workspace'}
      description="Its programs, files and web pages are opened one after the other, in this order. A program can be given a place on the screen for its window."
      stacked
      below={
        problem === null ? undefined : (
          <p role="alert" className="text-[12.5px] leading-[18px] text-danger">
            {problem}
          </p>
        )
      }
    >
      <form
        aria-label={draft.id === undefined ? 'New workspace' : 'Change the workspace'}
        aria-busy={busy}
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <input
          ref={nameRef}
          type="text"
          aria-label="Workspace name"
          aria-describedby={ruleId}
          aria-invalid={nameRefused}
          placeholder="Name, e.g. Writing"
          value={draft.name}
          readOnly={busy}
          maxLength={MAX_NAME}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          className={`${INPUT_CLASS} w-full max-w-[320px]`}
        />
        <p
          id={ruleId}
          role={nameRefused ? 'alert' : undefined}
          className={`max-w-[520px] text-[12.5px] leading-[18px] ${nameRefused ? 'text-danger' : 'text-fg-muted'}`}
        >
          {SAYABLE_NAME_RULE}
        </p>
        {draft.items.map((one, index) => {
          const number = String(index + 1);
          return (
            <div key={one.key} className="flex flex-wrap items-center gap-2">
              <SelectField
                label={`Item ${number} kind`}
                value={one.kind}
                options={KINDS}
                readOnly={busy}
                onChange={(value) => setItem(one.key, { kind: value as Kind, value: '', slot: '' })}
              />
              <input
                type="text"
                aria-label={`Item ${number}`}
                placeholder={HINTS[one.kind]}
                value={one.value}
                readOnly={busy}
                maxLength={MAX_VALUE[one.kind]}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setItem(one.key, { value: event.target.value })}
                className={`${INPUT_CLASS} w-[320px] max-w-full`}
              />
              {one.kind === 'app' ? (
                <SelectField
                  label={`Item ${number} place`}
                  value={one.slot}
                  options={SLOT_OPTIONS}
                  readOnly={busy}
                  onChange={(value) => setItem(one.key, { slot: value as Snap | '' })}
                />
              ) : null}
              <IconButton
                icon="trash-can"
                size="sm"
                label={`Remove item ${number}`}
                disabled={busy}
                onClick={() =>
                  onChange({ ...draft, items: draft.items.filter((it) => it.key !== one.key) })
                }
              />
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            icon="plus"
            disabled={busy || draft.items.length >= MAX_ITEMS}
            onClick={() => onChange({ ...draft, items: [...draft.items, blankItem()] })}
          >
            Add an item
          </Button>
          <Button type="submit" size="sm" variant="primary" aria-disabled={busy ? true : undefined}>
            {busy ? 'Saving...' : 'Save workspace'}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </SettingRow>
  );
}

/** Settings > Tools > Workspaces (TO-11): the switch, the workspaces that are kept, and what each holds. */
export function WorkspacesGroup() {
  const controller = useController();
  const { tools } = useView();
  const start = useToolsSwitch('workspaces');
  const [listing, setListing] = useState<WorkspacesListing | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const reads = useRef(0);
  const retried = useRef(false);
  const { watch, stillThere } = useStillThere();
  // Counts the times that the editor was asked for, by Change or New workspace: each time it is brought into view with the cursor in the name, as the list above it may be longer than the window.
  const [asked, setAsked] = useState(0);

  const edit = (next: Draft): void => {
    setProblem(null);
    setDraft(next);
    setAsked((count) => count + 1);
  };

  useEffect(() => {
    nameField.current?.scrollIntoView?.({ block: 'center' });
    nameField.current?.focus({ preventScroll: true });
  }, [asked]);

  // Only the last read that was asked for is heard: an older answer, or an older failure, that comes after a newer one is not the state of the page.
  const reload = useCallback((): void => {
    reads.current += 1;
    const mine = reads.current;
    setReading(true);
    controller.bridge.invoke('workspaces:list').then(
      (next) => {
        if (mine !== reads.current) return;
        setListing(next);
        setFailed(false);
        setReading(false);
      },
      (error: unknown) => {
        if (mine !== reads.current) return;
        setFailed(true);
        setReading(false);
        controller.report('workspaces:list', error);
      },
    );
  }, [controller]);

  useEffect(reload, [reload]);
  // What the bar keeps or deletes while the page is open is shown; a draft that is being edited is not touched.
  useEffect(() => controller.bridge.on('workspaces:changed', reload), [controller, reload]);

  // The button of "Try again" is gone when the answer comes: the focus goes to the button that the group can be used by, unless the person has gone on to something else.
  useEffect(() => {
    if (!retried.current || failed || reading || listing === null) return;
    retried.current = false;
    if (stillThere()) newButton.current?.focus();
  }, [failed, reading, listing, stillThere]);

  const save = async (): Promise<void> => {
    if (draft === null || busy) return;
    const name = draft.name.trim();
    if (name === '') {
      setProblem('Give the workspace a name.');
      return;
    }
    // A name that cannot be said cannot start the workspace: it is refused here, as main does, before anything is asked of it.
    if (!WorkspaceSchema.shape.name.safeParse(name).success) {
      setProblem(null);
      setDraft({ ...draft, refused: name });
      nameField.current?.focus();
      return;
    }
    const items = itemsOf(draft);
    if (!items.ok) {
      setProblem(items.message);
      return;
    }
    setBusy(true);
    setProblem(null);
    const result = await controller.run('Could not keep the workspace', (bridge) =>
      bridge.invoke('workspaces:save', {
        ...(draft.id === undefined ? {} : { id: draft.id }),
        name,
        items: items.items,
      }),
    );
    setBusy(false);
    if (result === undefined) return;
    if (!result.ok) {
      setProblem(result.message ?? REASONS[result.reason]);
      return;
    }
    showToast(
      result.onDisk
        ? { title: `Kept the ${result.workspace.name} workspace`, tone: 'success' }
        : {
            title: `Kept the ${result.workspace.name} workspace, but only in memory`,
            message: NOT_ON_DISK,
            tone: 'warning',
            durationMs: 8000,
          },
    );
    setDraft(null);
    reload();
  };

  const remove = async (workspace: Workspace): Promise<void> => {
    const result = await controller.run('Could not delete the workspace', (bridge) =>
      bridge.invoke('workspaces:delete', { id: workspace.id }),
    );
    if (result === undefined) return;
    if (!result.ok) {
      showToast({ title: REASONS[result.reason], tone: 'error' });
    } else if (result.onDisk) {
      showToast({ title: `Deleted the ${workspace.name} workspace`, tone: 'success' });
    } else {
      showToast({
        title: `Removed the ${workspace.name} workspace from the list, but not from the disk`,
        message: DELETE_NOT_ON_DISK,
        tone: 'warning',
        durationMs: 8000,
      });
    }
    reload();
  };

  return (
    <SettingsGroup
      title={WORKSPACES_GROUP_TITLE}
      footer="Off until you turn it on. A workspace is started only when you ask in the bar and say yes to the question; it opens what it holds and never closes anything. What it holds is kept in a file on this PC: the names of programs, the paths of files and web addresses, and nothing of what is in them."
    >
      <ToggleRow
        label={WORKSPACES_SWITCH_LABEL}
        description={
          'Say "start my writing workspace" in the bar to open a few programs, files and web pages together. ' +
          `"Save my windows as writing" makes a workspace of the programs that are open now and where their windows are: that, and putting a window in its place, also need "${WINDOWS_SWITCH_LABEL}". ` +
          'Files open only while "Look for files and folders" is on and inside your folders. ' +
          'In a task, the names of your workspaces, of their programs and files (without folders) and the sites of their pages are given to the AI model that plans the task (a model on this PC, or the one in the cloud that you chose under AI).'
        }
        checked={tools.workspaces}
        onChange={start.change}
        below={start.notice}
      />
      {!failed && listing?.ready === true && !listing.onDisk ? (
        <SettingRow
          label="Your latest change is only in memory"
          status={<StatusPill tone="warning">Not on the disk</StatusPill>}
          description="The file that holds your workspaces could not be written yet. A workspace that you kept may be gone, and one that you deleted may come back, if Beekeeper closes before it can. It tries again by itself."
        >
          <Button size="sm" variant="secondary" icon="refresh" onClick={() => reload()}>
            Try again
          </Button>
        </SettingRow>
      ) : null}
      {failed ? (
        <ReadError
          title="Beekeeper could not ask for your workspaces just now."
          description="Nothing here can be added or changed until it can."
          retrying={reading}
          onRetry={(button) => {
            retried.current = true;
            watch(button);
            reload();
          }}
        />
      ) : listing === null ? (
        <SettingRow label="Looking at your workspaces..." />
      ) : !listing.ready ? (
        <SettingRow
          label="Your workspaces cannot be read now"
          description="The file that holds them is in use by another program. Nothing can be changed until it can be read."
        />
      ) : listing.workspaces.length === 0 ? (
        <SettingRow
          label="No workspaces yet"
          description={
            'Say "save my windows as writing" in the bar to make one of the windows that are open, or add one here.'
          }
        />
      ) : (
        listing.workspaces.map((workspace) => (
          <SettingRow
            key={workspace.id}
            label={workspace.name}
            description={workspace.items.map((item) => describeItem(item)).join('; ')}
            below={
              isSayable(workspace.name) ? undefined : (
                <InlineNotice tone="warning">
                  {`This name cannot be said to start it, so the bar cannot start this workspace. Give it another name with Change. ${SAYABLE_NAME_RULE}`}
                </InlineNotice>
              )
            }
          >
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Change the ${workspace.name} workspace`}
                disabled={busy}
                onClick={() => edit(draftOf(workspace))}
              >
                Change
              </Button>
              <ConfirmButton
                label="Delete"
                confirmLabel="Yes, delete it"
                icon="trash-can"
                onConfirm={() => remove(workspace)}
              />
            </div>
          </SettingRow>
        ))
      )}
      {draft === null ? (
        <SettingRow label="Add a workspace">
          <Button
            ref={newButton}
            size="sm"
            variant="secondary"
            icon="plus"
            disabled={failed || listing === null || !listing.ready}
            onClick={() => edit({ name: '', items: [blankItem()] })}
          >
            New workspace
          </Button>
        </SettingRow>
      ) : (
        <Editor
          draft={draft}
          problem={problem}
          nameRefused={draft.refused === draft.name.trim()}
          nameRef={nameField}
          busy={busy}
          onChange={setDraft}
          onSave={() => void save()}
          onCancel={() => {
            setProblem(null);
            setDraft(null);
          }}
        />
      )}
    </SettingsGroup>
  );
}
