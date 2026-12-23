import { useMemo } from 'react';
import { isGuideOnly } from '@shared/guardian/policy';
import type { EngineStatus } from '@shared/hive/engine';
import { ToggleRow, SettingsGroup } from '@renderer/components/forms';
import { useController, useSettingsStore, useSetter, useView } from '../../context';
import { hasSeeingToolModel, hasToolModel } from '../../lib/agent';
import { describeEngine } from '../../lib/describe';
import { DownloadRow } from '../../ui/DownloadRow';
import { InlineNotice } from '../../ui/InlineNotice';

/**
 * What is said of the screen engine when tasks cannot use the screen yet, by what is known of it. The advice to download it
 * is given only of an engine that is known not to be downloaded, where its Download button is: one whose state could not be
 * read is not known to be missing (nor to be there, and its row offers nothing but to try again), and one that is being
 * downloaded, or whose download failed, has the buttons that fit that. Nothing is said while the state is being read for the
 * first time: the row says so, and an answer that comes in a moment, most often that it is ready, should not first show a
 * warning.
 */
function engineNotice(status: EngineStatus | null, failure: string | null): string | null {
  if (status === null) {
    return failure === null
      ? null
      : 'The state of the screen engine could not be read, so it is not known whether tasks can use the screen. Try again below.';
  }
  switch (status.state) {
    case 'ready':
      return null;
    case 'missing':
      return 'The screen engine is not downloaded yet, so tasks cannot use the screen. Download it below.';
    case 'downloading':
    case 'extracting':
      return 'The screen engine is still being downloaded and checked, so tasks cannot use the screen yet.';
    case 'error':
      return 'The screen engine is not ready, so tasks cannot use the screen. The row below says why.';
  }
}

/** Whether tasks may look at the screen and work it, and the engine (DeskDive) that does it for them. */
export function DriveCard() {
  const { ai, guardian } = useView();
  const setAi = useSetter('ai');
  const controller = useController();
  const status = useSettingsStore((store) => store.drive);
  const failure = useSettingsStore((store) => store.driveError);
  const summary = useMemo(() => (status === null ? null : describeEngine(status)), [status]);
  const supported = status?.supported ?? true;
  const notice = ai.driveEnabled && supported ? engineNotice(status, failure) : null;
  const leftToYou = isGuideOnly(guardian);

  return (
    <SettingsGroup
      title="Using the screen"
      footer="Guardian checks every click and key press."
      more="Every look at the screen and every click, key press or scroll goes through Guardian. With the default settings a task asks you once for the screen and then looks at it for as long as it runs, and Beekeeper asks you before each click, key press or scroll; it never types text that looks like a password or a key, never touches a password manager or the apps you never want touched, and Esc stops everything. Pictures of your screen go to the language model that plans the task, so with a model in the cloud they leave this PC; “Keep questions on this PC” under Choosing a model keeps them here."
    >
      <ToggleRow
        label="Let tasks use the screen"
        description="It can see your screen, click and type."
        more="When a step cannot be done with a command, Beekeeper can take a picture of your screen and click, type and scroll in an app to do what you asked, one step at a time. Off, tasks only use commands."
        checked={ai.driveEnabled}
        onChange={(on) => setAi('driveEnabled', on)}
        below={
          <>
            {ai.driveEnabled && !ai.agentEnabled ? (
              <InlineNotice tone="warning">
                Tasks are off, so this does nothing yet. Turn on “Plan tasks” above.
              </InlineNotice>
            ) : null}
            {notice === null ? null : <InlineNotice tone="warning">{notice}</InlineNotice>}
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
      <ToggleRow
        label="Tell tasks which program you were in"
        description="Only the program’s name."
        more="When you open the bar, Beekeeper notes which program you were in. If you then ask for a task, the model that plans it is told the program’s name, from a list of common programs such as “Notepad”: never a window’s title or anything in it. It goes to the same models as the task."
        checked={ai.agentActiveContext}
        onChange={(on) => setAi('agentActiveContext', on)}
        below={
          ai.agentActiveContext ? (
            <>
              {ai.agentEnabled && ai.driveEnabled ? null : (
                <InlineNotice tone="warning">
                  Turn on “Plan tasks” and “Let tasks use the screen”: until both are on, no program
                  is told.
                </InlineNotice>
              )}
              {ai.driveEnabled && guardian.screenAccess !== 'allow' ? (
                <InlineNotice tone="warning">
                  No program is told while Guardian’s “Your screen” is not set to Always. Change it
                  under Guardian.
                </InlineNotice>
              ) : null}
            </>
          ) : null
        }
      />
      {supported ? (
        <DownloadRow
          title="Screen engine"
          description="DeskDive, open source. Takes pictures and moves the mouse."
          more="DeskDive, an open-source program (MIT or Apache-2.0) that takes the pictures of your screen and moves the mouse. It is downloaded once from github.com, checked against a checksum that is part of Beekeeper, started when a task needs the screen and ended again a minute after the last such task is over."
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
