import type { ActivitySnapshot } from '@shared/hive/activity';
import { Button } from '@renderer/components/Button';
import { SettingRow, SettingsGroup } from '@renderer/components/forms';
import { useView } from '../context';
import { useHiveActivity } from '../hooks/useHiveActivity';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { HistoryGroup } from './hive/History';
import { RightNowGroup } from './hive/RightNow';

/** What is not being kept, and why: a private session, or the history switch of Privacy. Nothing when it is being kept. */
function ModeNotice({ snapshot }: { snapshot: ActivitySnapshot }) {
  if (snapshot.private) {
    return (
      <InlineNotice>
        A private session is on. A task in it shows here only as running or over, and nothing of it
        is kept.
      </InlineNotice>
    );
  }
  if (!snapshot.recording) {
    return (
      <InlineNotice>
        The record of how tasks went is off while “Save conversation history” is off (Settings &gt;
        Privacy). Tasks still show here while they run.
      </InlineNotice>
    );
  }
  return null;
}

/**
 * The Hive (AG-15, AG-16, UX-11): what the Queen and her bees are doing right now, and how the tasks of this session went. It only shows and clears: the main process keeps the history and tells this page
 * of every change, and it has no switch of its own (the history follows "Save conversation history", and a private session keeps none).
 */
export function HiveSection() {
  const { snapshot, failed, refresh, clear } = useHiveActivity();
  const { ai } = useView();
  return (
    <SectionPage section="hive">
      {snapshot === null ? (
        failed ? (
          <InlineNotice
            tone="danger"
            action={
              <Button size="sm" icon="refresh" onClick={() => void refresh()}>
                Try again
              </Button>
            }
          >
            Could not read what the Hive is doing.
          </InlineNotice>
        ) : (
          <SettingsGroup>
            <SettingRow label="Reading what the Hive is doing…" />
          </SettingsGroup>
        )
      ) : (
        <>
          {ai.agentEnabled ? null : (
            <InlineNotice>
              Tasks are off, so nothing shows here yet. Turn on “Plan tasks” under AI.
            </InlineNotice>
          )}
          <ModeNotice snapshot={snapshot} />
          <RightNowGroup tasks={snapshot.tasks} />
          <HistoryGroup snapshot={snapshot} onClear={clear} />
        </>
      )}
    </SectionPage>
  );
}
