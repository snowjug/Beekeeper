/**
 * What the doctor remembers of its checks (DO-16, ME-06): the kinds of problem, on how many days each was found, the fixes that helped, and a way to forget all of it. Read when
 * the group is shown, after forgetting, when it changes and when a private session ends; hidden as soon as one begins.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DoctorMemoryView } from '@shared/hive/doctor/health';
import { showToast } from '@renderer/components/Toast';
import { SettingRow, SettingsGroup } from '@renderer/components/forms';
import { useController } from '../../context';
import { pluralize } from '../../lib/format';
import { ConfirmButton } from '../../ui/ConfirmButton';
import { InlineNotice } from '../../ui/InlineNotice';

export function RememberedGroup({ on, onForget }: { on: boolean; onForget: () => void }) {
  const controller = useController();
  const [view, setView] = useState<DoctorMemoryView | null>(null);
  // Only the answer of the last question is shown: one that was asked before a private session began says what it hides.
  const asked = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const mine = (asked.current += 1);
    try {
      const next = await controller.bridge.invoke('doctor:memory');
      if (mine === asked.current) setView(next);
    } catch (error) {
      controller.report('doctor:memory', error);
    }
  }, [controller]);

  useEffect(() => {
    void load();
  }, [load, on]);

  useEffect(() => {
    const offSession = controller.bridge.on('guardian:state', ({ privateSession }) => {
      if (!privateSession) {
        void load();
        return;
      }
      // Hidden at once, and whatever is on its way is dropped.
      asked.current += 1;
      setView({ state: 'private', problems: [], helped: [] });
    });
    const offMemory = controller.bridge.on('doctor:memoryChanged', () => void load());
    return () => {
      asked.current += 1;
      offSession();
      offMemory();
    };
  }, [controller, load]);

  const forget = async (): Promise<void> => {
    // What was shown elsewhere with what is remembered goes now, whatever comes of the forgetting.
    onForget();
    const result = await controller.run('Could not forget what the doctor remembers', (bridge) =>
      bridge.invoke('doctor:forgetMemory'),
    );
    if (result !== undefined) {
      showToast(
        result.ok
          ? { title: 'Forgotten', tone: 'success' }
          : { title: 'It could not be forgotten just now', tone: 'warning' },
      );
    }
    await load();
  };

  // Off with nothing kept: there is nothing to show.
  const nothing = view !== null && view.problems.length === 0 && view.helped.length === 0;
  if (view === null || (!on && nothing && view.state !== 'unreadable')) {
    return null;
  }

  return (
    <SettingsGroup
      title="What the doctor remembers"
      footer="Kept 90 days at most. Forgetting is for good."
      more="Only the kinds of problem, the days and the names of programs whose closing helped, sealed for your Windows account on this PC and kept for 90 days at most. Forgetting it is for good."
    >
      {view.state === 'private' ? (
        <InlineNotice icon="lock">Nothing is shown or noted in a private session.</InlineNotice>
      ) : view.state === 'unreadable' ? (
        <InlineNotice tone="warning">
          What was remembered cannot be read. Forgetting it deletes it for good and begins again.
        </InlineNotice>
      ) : nothing ? (
        <SettingRow label="Nothing yet" description="It notes what your next checks find." />
      ) : (
        <>
          {view.problems.map((problem) => (
            <SettingRow
              key={problem.label}
              label={problem.label}
              description={`Found on ${pluralize(problem.days, 'day')}, last on ${problem.lastDay}.`}
            />
          ))}
          {view.helped.map((fix) => (
            <SettingRow
              key={`${fix.label} ${fix.program} ${fix.forced.toString()}`}
              label={`What helped: ${fix.label.toLowerCase()}`}
              description={`It got better after ${fix.program} was ${fix.forced ? 'forced to close' : 'closed'}, on ${fix.day}.`}
            />
          ))}
        </>
      )}
      <SettingRow label="Forget what it remembers">
        <ConfirmButton
          label="Forget"
          confirmLabel="Yes, forget it"
          icon="trash-can"
          disabled={view.state === 'private' || (view.state !== 'unreadable' && nothing)}
          onConfirm={forget}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
