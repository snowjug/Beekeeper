import { useEffect, useState } from 'react';
import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useController } from '../../context';

/**
 * A private session: while it is on, nothing that is asked is saved. The state lives in the main process
 * (so the bar and this page always agree); this page asks for it and listens for changes.
 */
export function PrivateGroup() {
  const controller = useController();
  // Unknown until the main process has said: the switch stays off-limits rather than showing a guess.
  const [on, setOn] = useState<boolean | null>(null);

  useEffect(() => {
    let current = true;
    const off = controller.bridge.on('guardian:state', (state) => setOn(state.privateSession));
    controller.bridge
      .invoke('guardian:status')
      .then((state) => {
        // A change heard while this was on its way is newer than the answer.
        if (current) setOn((known) => known ?? state.privateSession);
      })
      .catch((error: unknown) => controller.report('guardian:status', error));
    return () => {
      current = false;
      off();
    };
  }, [controller]);

  const change = async (next: boolean): Promise<void> => {
    const state = await controller.run('Could not change the private session', (bridge) =>
      bridge.invoke('guardian:setPrivate', { on: next }),
    );
    if (state !== undefined) setOn(state.privateSession);
  };

  return (
    <SettingsGroup
      title="Private session"
      footer="It is off every time Beekeeper starts. The button with the lock in the bar does the same."
    >
      <ToggleRow
        label="Don’t save what I ask"
        description="Nothing is added to the history."
        more="Until you turn this off or quit Beekeeper, nothing you ask is added to the history, and when it ends the conversation so far is forgotten. Steps an agent takes are recorded without the details of what they were about."
        checked={on ?? false}
        disabled={on === null}
        onChange={(next) => void change(next)}
      />
    </SettingsGroup>
  );
}
