import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useView } from '@renderer/settings/context';
import { SectionPage } from '@renderer/settings/ui/SectionPage';
import { ClipboardGroup } from './ClipboardGroup';
import { DownloadRulesGroup } from './DownloadRulesGroup';
import { FocusGroup } from './FocusGroup';
import { useToolsSwitch } from './useToolsSwitch';
import { WindowsGroup } from './WindowsGroup';
import { WorkspacesGroup } from './WorkspacesGroup';

/** Settings > Tools: what the everyday tools of this PC may do. Every switch is off until it is turned on. */
export function ToolsSection() {
  const { tools } = useView();
  const files = useToolsSwitch('files');
  const fileChanges = useToolsSwitch('fileChanges');
  const duplicates = useToolsSwitch('duplicates');

  return (
    <SectionPage section="tools">
      <SettingsGroup
        title="Files and folders"
        footer="Everything on this page is off until you turn it on. What a task may do is still decided by Settings > Guardian."
      >
        <ToggleRow
          label="Look for files and folders"
          description={
            'Ask for them in plain words in the bar ("find PDFs about taxes from last month in downloads") or in a task. ' +
            'It looks at the names in your Documents, Desktop, Downloads and Pictures folders, shows what it found and opens a file only when you say so. ' +
            'Asking in the bar stays on this PC. In a task, the names and paths that it finds are given to the AI model that plans the task, as the result of any other step is (a model on this PC, or the one in the cloud that you chose under AI).'
          }
          checked={tools.files}
          onChange={files.change}
          below={files.notice}
        />
        <ToggleRow
          label="Organize files and folders"
          description={
            'Sort the files of a folder into folders of it, for example your Downloads ("organize my downloads"), or give many of them other names ("rename my files in downloads to lowercase"), and put the last change back ("undo"). ' +
            'It always shows what it would do and waits for your yes. It only changes files inside that folder, one by one, and never replaces, copies or deletes one; the ending of a name (.pdf) stays as it is. ' +
            'A sorting or a renaming that you ask for in the bar stays on this PC. In a task, the names of files and folders that the plan shows are given to the AI model that plans the task, before you are asked (a model on this PC, or the one in the cloud that you chose under AI).'
          }
          checked={tools.fileChanges}
          onChange={fileChanges.change}
          below={fileChanges.notice}
        />
        <ToggleRow
          label="Find duplicate files"
          description={
            'Find files that hold exactly the same bytes in one of your folders ("find duplicate files in downloads"). It shows every copy that it would remove and the one of each set that stays, and moves them to the Recycle Bin only after your yes. ' +
            'By default only copies that are named as copies or that lie next to the file that stays are offered. Files of programs, projects, games, saved web pages and files that are not on this PC are left alone. ' +
            'It all happens on this PC: no file, name or path goes to an AI model. Tasks cannot find or remove duplicates.'
          }
          checked={tools.duplicates}
          onChange={duplicates.change}
          below={duplicates.notice}
        />
      </SettingsGroup>
      <DownloadRulesGroup />
      <ClipboardGroup />
      <WindowsGroup />
      <WorkspacesGroup />
      <FocusGroup />
    </SectionPage>
  );
}
