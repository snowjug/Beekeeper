import { useState } from 'react';
import { Button } from '@renderer/components/Button';
import { SettingRow, ToggleRow } from '@renderer/components/forms';
import { TEST_COMMAND_CHARS } from '@shared/hive/settings';
import { useController, useView } from '../../context';
import { TextField } from '../../ui/fields';
import { InlineNotice } from '../../ui/InlineNotice';
import { useRestrictiveSetting } from './restrictive';

/** A command that is too long is not kept: the settings would take it for none, which switches the tests off. */
const tooLong = (command: string): string | null =>
  command.length > TEST_COMMAND_CHARS
    ? `At most ${TEST_COMMAND_CHARS} characters. Put a longer command in a script of the project.`
    : null;

/**
 * The project folder that a task may read (AG-07): the switch, and the folder, which this page cannot name: it asks the main process to show the folder dialog of Windows, or takes the folder away. The
 * test command of the folder (AG-07c) is the user's own words.
 */
export function ProjectFolderRows() {
  const { ai } = useView();
  const controller = useController();
  const reading = useRestrictiveSetting('agentDeveloper');
  const edits = useRestrictiveSetting('agentDeveloperEdits');
  const kept = useRestrictiveSetting('developerFolder');
  const testing = useRestrictiveSetting('developerTestCommand');
  const [choosing, setChoosing] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const folder = ai.developerFolder;
  const runs = ai.developerTestCommand !== '';

  // While a change did not reach the disk its row stays, with its words, though the new value would hide it.
  const failed = [reading, edits, kept, testing].some((row) => row.notice !== undefined);

  if (!ai.agentEnabled && !ai.agentTeamEnabled && !ai.agentDeveloper && folder === '' && !failed) {
    return null;
  }

  const choose = async (): Promise<void> => {
    setChoosing(true);
    setRefused(null);
    const answer = await controller.run('Could not set the project folder', (bridge) =>
      bridge.invoke('developer:chooseFolder'),
    );
    setChoosing(false);
    if (answer?.state === 'refused') setRefused(answer.message);
  };

  const changes = ai.agentDeveloperEdits
    ? runs
      ? 'A file is changed, and the test command run, only after you confirmed it.'
      : 'Nothing in the folder is run, and a file is changed only after you confirmed it.'
    : runs
      ? 'Nothing in the folder is changed, and the test command below is run only after you confirmed it.'
      : 'Nothing in the folder is changed or run.';

  return (
    <>
      <ToggleRow
        label="Let tasks read a project folder"
        description="Only the one folder you choose."
        more={`A task may list, read and search the files of one folder that you choose, such as a code project: the Developer Bee does it while the bees help, the Queen herself when they are off. It needs the same permission as any look at your files (by default you are asked once for each task). ${changes} Files whose names say that they hold passwords or keys, installed and built files, version-control folders and links are not read, and with “Hide passwords and card numbers from tasks” on in Guardian those found inside a file are hidden. What is read goes to the language models that plan the task, their fallbacks too: with a model in the cloud it leaves this PC, and “Keep questions on this PC” keeps it here. Once a task has read the folder, every change needs your click.`}
        checked={ai.agentDeveloper}
        onChange={reading.change}
        below={
          <>
            {reading.notice}
            {ai.agentDeveloper && folder === '' ? (
              <InlineNotice tone="warning">
                Choose the folder below: until then nothing is read.
              </InlineNotice>
            ) : ai.agentDeveloper && !ai.agentEnabled ? (
              <InlineNotice tone="warning">
                Files are only read for a task that Beekeeper plans: switch on “Plan tasks” too.
              </InlineNotice>
            ) : null}
          </>
        }
      />
      {ai.agentDeveloper || folder !== '' || kept.notice ? (
        <SettingRow
          label="Project folder"
          description={
            folder === '' ? (
              'No folder is chosen.'
            ) : (
              <span className="[overflow-wrap:anywhere]">{folder}</span>
            )
          }
          below={
            <>
              {kept.notice}
              {refused === null ? null : (
                <InlineNotice tone="warning" live>
                  {refused}
                </InlineNotice>
              )}
            </>
          }
        >
          <div className="flex gap-2">
            <Button size="sm" icon="folder" disabled={choosing} onClick={() => void choose()}>
              {folder === '' ? 'Choose folder' : 'Change folder'}
            </Button>
            {folder === '' ? null : (
              <Button size="sm" variant="ghost" onClick={() => kept.change('')}>
                Remove folder
              </Button>
            )}
          </div>
        </SettingRow>
      ) : null}
      {(ai.agentDeveloper && folder !== '') || edits.notice ? (
        <ToggleRow
          label="Let tasks change files of that folder"
          description="Each change needs your click."
          more="A task may replace whole lines of a file of the folder, or make a new one, after you confirmed it in a window of Windows that shows every line that is taken out or put in. Files whose names say that they hold passwords or keys, links and version-control folders are never written. The Queen makes the change; the Developer Bee only says what it would be."
          checked={ai.agentDeveloperEdits}
          onChange={edits.change}
          below={edits.notice}
        />
      ) : null}
      {(ai.agentDeveloper && folder !== '') || testing.notice ? (
        <SettingRow
          label="Test command"
          description="For example npm test. It runs only when you allow it."
          more="What runs the tests of the folder, such as npm test or python -m pytest. A task may then ask to run it: Beekeeper shows it in a window of Windows and, only when you allow it, runs it in the folder as you would in a terminal. It runs the code of the project with your rights, so allow it only for code that you trust. Variables whose names say that they hold keys, tokens or passwords, or whose values carry a password, are not given to it, and the models read what it writes, as they read a file. Empty: nothing is run."
          below={testing.notice}
        >
          <TextField
            label="Test command of the project"
            placeholder="npm test"
            value={ai.developerTestCommand}
            onCommit={testing.change}
            validate={tooLong}
            debounceMs={0}
            mono
          />
        </SettingRow>
      ) : null}
    </>
  );
}
