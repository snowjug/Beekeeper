import { useEffect, useState } from 'react';
import type { RollbackState, RollbackView } from '@shared/guardian/rollback';
import { Button } from '@renderer/components/Button';
import { SettingRow, SettingsGroup, StatusPill, type PillTone } from '@renderer/components/forms';
import { showToast } from '@renderer/components/Toast';
import { useController } from '../../context';
import { formatWhen } from '../../lib/audit';

/** What each state is called beside the change; a change that is ready says nothing, and has the button. */
const STATE_PILL: Readonly<Record<RollbackState, { tone: PillTone; text: string } | null>> = {
  ready: null,
  undoing: { tone: 'info', text: 'Putting it back' },
  undone: { tone: 'success', text: 'Undone' },
  stale: { tone: 'warning', text: 'Changed again since' },
  failed: { tone: 'danger', text: 'Could not be put back' },
  expired: { tone: 'neutral', text: 'Too old' },
};

/** A change can be put back while it is ready, and a failed try may be made again: what is stale, old or done is left as it is. */
const canUndo = (state: RollbackState): boolean => state === 'ready' || state === 'failed';

/**
 * What Beekeeper changed for an agent and can put back (GU-18): the list is kept by the main process, which also does the undo (after it has looked that the thing is
 * as the step left it); this page asks for the list, follows its changes, and asks for one undo at a time. Only the words of the change are here, never the data.
 */
export function RollbackGroup() {
  const controller = useController();
  const [list, setList] = useState<RollbackView[] | null>(null);

  useEffect(() => {
    let current = true;
    const off = controller.bridge.on('guardian:rollbacksChanged', (next) => setList(next));
    controller.bridge
      .invoke('guardian:rollbacks')
      .then((first) => {
        // A change heard while this was on its way is newer than the answer.
        if (current) setList((known) => known ?? first);
      })
      .catch((error: unknown) => controller.report('guardian:rollbacks', error));
    return () => {
      current = false;
      off();
    };
  }, [controller]);

  const undo = async (view: RollbackView): Promise<void> => {
    const result = await controller.run('Could not put it back', (bridge) =>
      bridge.invoke('guardian:undo', { id: view.id }),
    );
    if (result === undefined) return;
    showToast(
      result.ok
        ? { title: 'Put back', message: result.said, tone: 'success' }
        : { title: 'Left as it is', message: result.message, tone: 'warning' },
    );
  };

  return (
    <SettingsGroup
      title="Changes you can undo"
      more="Beekeeper keeps this list only while it runs, and forgets what a private session changed when that session ends. A change that was made again since, by you or by something else, is left as it is."
    >
      {list === null || list.length === 0 ? (
        <SettingRow
          label={list === null ? 'Reading...' : 'Nothing to put back'}
          description={
            list === null ? undefined : 'Volume, brightness, notes and timers show here.'
          }
          more={
            list === null
              ? undefined
              : 'When an agent changes the volume, the brightness, a note or a timer for you, the change is listed here for a while and you can put it back.'
          }
        />
      ) : (
        <ul aria-label="Changes that can be put back" className="divide-y divide-line">
          {list.map((view) => {
            const pill = STATE_PILL[view.state];
            return (
              <li key={view.id}>
                <SettingRow
                  label={view.label}
                  status={
                    pill === null ? undefined : (
                      <StatusPill tone={pill.tone}>{pill.text}</StatusPill>
                    )
                  }
                  description={[
                    formatWhen(new Date(view.at).toISOString()),
                    view.note === undefined ? '' : view.note,
                  ]
                    .filter((part) => part !== '')
                    .join('. ')}
                >
                  <Button
                    size="sm"
                    icon="undo"
                    disabled={!canUndo(view.state)}
                    aria-label={`Undo: ${view.label}`}
                    onClick={() => void undo(view)}
                  >
                    Undo
                  </Button>
                </SettingRow>
              </li>
            );
          })}
        </ul>
      )}
    </SettingsGroup>
  );
}
