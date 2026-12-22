import { useEffect, useRef, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { SettingRow, SettingsGroup, StatusPill } from '@renderer/components/forms';
import { Toggle } from '@renderer/components/Toggle';
import { MAX_CUSTOM_BEES, type CustomBee } from '@shared/hive/agents/custom';
import { useController, useSettingsStore, useView } from '../../context';
import { marksOf, toolsText } from '../../lib/bees';
import { patchOf } from '../../lib/patch';
import type { SaveResult } from '../../controller';
import { ConfirmButton } from '../../ui/ConfirmButton';
import { InlineNotice } from '../../ui/InlineNotice';
import { BeeEditor, Marks } from './BeeEditor';

const FULL = `You can make up to ${MAX_CUSTOM_BEES} bees. Remove one to make another.`;
const ROOM = `You can make up to ${MAX_CUSTOM_BEES} bees.`;

/** What a person is told of where the words that they write go, and what a bee of their own may and may not do. */
const FOOTER =
  'A bee of your own works like the built-in ones: the Queen hands it one part of a task at a time, it has only the tools that you choose, and Guardian looks at every step it takes. What you write can only narrow what it does. A bee that reads this PC (the notes and the timers too) never gets the internet, your browser or your mail app, so that what it learns here cannot be carried out. The name, the line and the instructions stay in your settings on this PC and are not shared or exported; while a task runs they go with it to the language model that you chose, like the words of the task itself, and a model may repeat them in an answer. Changing, switching off or removing a bee stops a task that has that bee at work.';

/** Which form is open: the one for a new bee, or the one for the bee with this id. */
type Open = { id: string | null };

/** What is told of one bee under its name: its tools and what they touch. */
function Facts({ bee }: { bee: CustomBee }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[12.5px] leading-[18px] text-fg-muted">Tools: {toolsText(bee)}</p>
      <Marks marks={marksOf(bee.kits)} />
    </div>
  );
}

/**
 * The bees that the user made (AG-14): a list with a switch, Edit and Remove for each, and a form for a new bee or a changed one. Every change is the whole list, saved at once and
 * refused in words when the main process could not write it (see `SettingsController.save`); the words are said beside the list, or beside the buttons of the form.
 */
export function CustomBeesCard() {
  const controller = useController();
  const { ai } = useView();
  const bees = ai.customBees;
  const failure = useSettingsStore((state) => state.saveFailures['ai.customBees']);
  const [open, setOpen] = useState<Open | null>(null);
  // Which control the words of the latest refusal belong to: the form says its own beside its buttons, and the list says those of its switches and its Remove buttons, with the form open or not.
  const [origin, setOrigin] = useState<'form' | 'list'>('list');
  const goBack = useRef<string | null>(null);
  const full = bees.length >= MAX_CUSTOM_BEES;
  const helping = ai.agentEnabled && ai.agentTeamEnabled;

  // The form of a bee that is gone (removed from elsewhere) is closed.
  useEffect(() => {
    if (open !== null && open.id !== null && !bees.some((one) => one.id === open.id)) {
      setOpen(null);
    }
  }, [open, bees]);

  // The cursor goes back to the button that opened the form, or to the bee that was saved.
  useEffect(() => {
    const target = goBack.current;
    if (open !== null || target === null) return;
    goBack.current = null;
    document.querySelector<HTMLElement>(`[data-bee-focus="${target}"]`)?.focus();
  }, [open, bees]);

  /** The list as it is now, and not as it was when the page was drawn: two presses in a row each start from what the other left. */
  const latest = (): readonly CustomBee[] =>
    controller.store.getState().view?.ai.customBees ?? bees;
  /** The list is sent whole. While the words of an earlier refusal are still said, a list that the page already shows is sent again: the main process holds that change in memory, and the request is what makes it write it. */
  const saveList = (list: readonly CustomBee[]): Promise<SaveResult> => {
    const again = controller.store.getState().saveFailures['ai.customBees'] !== undefined;
    return controller.save(patchOf('ai', 'customBees', [...list]), { again });
  };

  const saveBee = (bee: CustomBee): Promise<SaveResult> => {
    setOrigin('form');
    const list = latest();
    const existing = list.find((one) => one.id === bee.id);
    if (existing === undefined && list.length >= MAX_CUSTOM_BEES) {
      return Promise.resolve({ saved: false, message: FULL });
    }
    // The switch of the row is the one place that says whether a bee is on: a form that was open while it was switched does not undo it.
    return saveList(
      existing === undefined
        ? [...list, bee]
        : list.map((one) => (one.id === bee.id ? { ...bee, enabled: existing.enabled } : one)),
    );
  };

  const setEnabled = (id: string, enabled: boolean): void => {
    setOrigin('list');
    void saveList(latest().map((one) => (one.id === id ? { ...one, enabled } : one)));
  };

  const remove = async (id: string): Promise<void> => {
    setOrigin('list');
    await saveList(latest().filter((one) => one.id !== id));
  };

  const close = (id: string | null): void => {
    goBack.current = id ?? 'add';
    setOpen(null);
  };

  const editing = open === null || open.id === null ? null : bees.find((one) => one.id === open.id);

  return (
    <>
      <SettingsGroup title="Your own bees" footer={FOOTER}>
        {bees.length === 0 ? (
          <SettingRow
            label="No bees of your own yet"
            description="A bee of your own is a helper that you describe in your own words and give a few tools. The Queen hands it the parts of a task that fit what it is for."
          />
        ) : null}
        {bees.map((bee) => (
          <SettingRow
            key={bee.id}
            stacked
            label={bee.name}
            status={bee.enabled ? undefined : <StatusPill>Off</StatusPill>}
            description={bee.purpose}
            below={<Facts bee={bee} />}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Toggle
                checked={bee.enabled}
                label={`Use ${bee.name}`}
                onChange={(on) => setEnabled(bee.id, on)}
              />
              <Button
                size="sm"
                icon="edit"
                aria-label={`Edit ${bee.name}`}
                data-bee-focus={bee.id}
                disabled={open !== null}
                onClick={() => setOpen({ id: bee.id })}
              >
                Edit
              </Button>
              <ConfirmButton
                label={`Remove ${bee.name}`}
                confirmLabel={`Yes, remove ${bee.name}`}
                icon="trash-can"
                onConfirm={() => remove(bee.id)}
              />
            </div>
          </SettingRow>
        ))}
        <SettingRow
          label="Add a bee"
          description={full ? FULL : ROOM}
          below={
            bees.length > 0 && !helping ? (
              <InlineNotice tone="warning">
                Your bees are only asked for while “Plan tasks” and “Let bees help” are both on.
              </InlineNotice>
            ) : undefined
          }
        >
          <Button
            size="sm"
            variant="primary"
            icon="plus"
            data-bee-focus="add"
            disabled={full || open !== null}
            onClick={() => setOpen({ id: null })}
          >
            Add a bee
          </Button>
        </SettingRow>
        {failure !== undefined && (open === null || origin === 'list') ? (
          <div className="px-4 py-3">
            <InlineNotice tone="danger">{failure}</InlineNotice>
          </div>
        ) : null}
      </SettingsGroup>
      {open !== null && editing !== undefined ? (
        <BeeEditor
          key={open.id ?? 'new'}
          bee={editing}
          bees={bees}
          onSave={saveBee}
          onClose={close}
        />
      ) : null}
    </>
  );
}
