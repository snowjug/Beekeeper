import { useMemo } from 'react';
import { isGuideOnly } from '@shared/guardian/policy';
import { ToggleRow, SettingsGroup } from '@renderer/components/forms';
import { useController, useSettingsStore, useSetter, useView } from '../../context';
import { hasSeeingToolModel, hasToolModel } from '../../lib/agent';
import { describeEngine } from '../../lib/describe';
import { DownloadRow } from '../../ui/DownloadRow';
import { InlineNotice } from '../../ui/InlineNotice';

/** Whether tasks may look at the screen and work it, and the engine (DeskDive) that does it for them. */
export function DriveCard() {
  const { ai, guardian } = useView();
  const setAi = useSetter('ai');
  const controller = useController();
  const status = useSettingsStore((store) => store.drive);
  const failure = useSettingsStore((store) => store.driveError);
  const summary = useMemo(() => (status === null ? null : describeEngine(status)), [status]);
  const supported = status?.supported ?? true;
  const ready = status?.state === 'ready';
  const leftToYou = isGuideOnly(guardian);

  return (
    <SettingsGroup
      title="Using the screen"
      footer="Every look at the screen and every click, key press or scroll goes through Guardian. With the default settings a task asks you once for the screen and then looks at it for as long as it runs, and Beekeeper asks you before each click, key press or scroll; it never types text that looks like a password or a key, never touches a password manager or the apps you never want touched, and Esc stops everything. Pictures of your screen go to the language model that plans the task, so with a model in the cloud they leave this PC; “Keep questions on this PC” under Choosing a model keeps them here."
    >
      <ToggleRow
        label="Let tasks use the screen"
        description="When a step cannot be done with a command, Beekeeper can take a picture of your screen and click, type and scroll in an app to do what you asked, one step at a time. Off, tasks only use commands."
        checked={ai.driveEnabled}
        onChange={(on) => setAi('driveEnabled', on)}
        below={
          <>
            {ai.driveEnabled && !ai.agentEnabled ? (
              <InlineNotice tone="warning">
                Tasks are off, so this does nothing yet. Turn on “Plan tasks” above.
              </InlineNotice>
            ) : null}
            {ai.driveEnabled && supported && !ready ? (
              <InlineNotice tone="warning">
                The screen engine is not downloaded yet, so tasks cannot use the screen. Download it
                below.
              </InlineNotice>
            ) : null}
            {ai.driveEnabled && !hasSeeingToolModel(ai) ? (
              <InlineNotice tone="warning">
                {hasToolModel(ai)
                  ? 'No model that can use tools and see pictures is switched on. Tasks can still read what a window says and wait for it to change, but they cannot look at the screen, or click, type and scroll in it. Turn on “Can see pictures” for a model that can use tools under Language models to let them.'
                  : 'No model that can use tools and see pictures is switched on, so tasks cannot use the screen. Turn on “Can use tools” and “Can see pictures” for a model under Language models.'}
              </InlineNotice>
            ) : null}
            {ai.driveEnabled && leftToYou ? (
              <InlineNotice icon="info">
                {guardian.autonomy === 'suggest'
                  ? '“Suggest only” is on in Guardian'
                  : 'Read-only mode is on in Guardian'}
                , so tasks will look at your screen and show you where to click and what to type,
                but will not click, type or scroll for you.
              </InlineNotice>
            ) : null}
          </>
        }
      />
      {supported ? (
        <DownloadRow
          title="Screen engine"
          description="DeskDive, an open-source program (MIT or Apache-2.0) that takes the pictures of your screen and moves the mouse. It is downloaded once from github.com, checked against a checksum that is part of Beekeeper, started when a task needs the screen and ended again a minute after the last such task is over."
          summary={summary}
          unavailable={
            summary === null && failure !== null
              ? { message: failure, onRetry: () => void controller.refreshDrive() }
              : null
          }
          subject="Screen engine"
          refusal={summary === null ? null : failure}
          onDownload={() => controller.installDrive()}
          onCancel={() => controller.cancelDrive()}
          onRemove={() => controller.removeDrive()}
        />
      ) : (
        <InlineNotice icon="info">
          The screen engine is not available for this PC, so tasks cannot use the screen here.
        </InlineNotice>
      )}
    </SettingsGroup>
  );
}
