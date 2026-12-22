/**
 * What the doctor remembers of its checks (DO-16, ME-06): the kinds of problem, on how many days each was found, the fixes that helped, and a way to forget all of it. Read when
 * the group is shown and again after forgetting.
 */
import { useCallback, useEffect, useState } from 'react';
import type { DoctorMemoryView } from '@shared/hive/doctor/health';
import { showToast } from '@renderer/components/Toast';
import { SettingRow, SettingsGroup } from '@renderer/components/forms';
import { useController } from '../../context';
import { pluralize } from '../../lib/format';
import { ConfirmButton } from '../../ui/ConfirmButton';
import { InlineNotice } from '../../ui/InlineNotice';

export function RememberedGroup({ on }: { on: boolean }) {
  const controller = useController();
  const [view, setView] = useState<DoctorMemoryView | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setView(await controller.bridge.invoke('doctor:memory'));
    } catch (error) {
      controller.report('doctor:memory', error);
    }
  }, [controller]);

  useEffect(() => {
    void load();
  }, [load, on]);

  const forget = async (): Promise<void> => {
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
      footer="Only the kinds of problem, the days and the names of programs whose closing helped, sealed for your Windows account on this PC and kept for 90 days at most. Forgetting it is for good."
    >
      {view.state === 'private' ? (
        <InlineNotice icon="lock">Nothing is shown or noted in a private session.</InlineNotice>
      ) : view.state === 'unreadable' ? (
        <InlineNotice tone="warning">
          What was remembered cannot be read. Forgetting it puts the file aside and begins again.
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
