import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useView } from '@renderer/settings/context';
import { SectionPage } from '@renderer/settings/ui/SectionPage';
import { ClipboardGroup } from './ClipboardGroup';
import { DownloadRulesGroup } from './DownloadRulesGroup';
import { FocusGroup } from './FocusGroup';
import { SearchGroup } from './SearchGroup';
import { useToolsSwitch } from './useToolsSwitch';
import { WindowsGroup } from './WindowsGroup';
import { WorkspacesGroup } from './WorkspacesGroup';

/** Settings > Tools: what the everyday tools of this PC may do. Every switch is off until it is turned on. */
export function ToolsSection() {
  const { tools } = useView();
  const files = useToolsSwitch('files');
  const fileChanges = useToolsSwitch('fileChanges');
  const duplicates = useToolsSwitch('duplicates');
  const summaries = useToolsSwitch('summaries');
  const clipboardAi = useToolsSwitch('clipboardAi');
  const transfer = useToolsSwitch('transfer');
  const cloudText = useToolsSwitch('cloudText');
  const routines = useToolsSwitch('routines');
  const palette = useToolsSwitch('palette');
  const paletteFiles = useToolsSwitch('paletteFiles');

  return (
    <SectionPage section="tools">
      <SettingsGroup
        title="Files and folders"
        footer="Everything on this page is off until you turn it on."
        more="What a task may do is still decided by Settings > Guardian."
      >
        <ToggleRow
          label="Look for files and folders"
          description="“Find PDFs from last month in downloads”"
          more={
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
          description="“Organize my downloads”. It asks first."
          more={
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
          description="“Find duplicate files in downloads”"
          more={
            'Find files that hold exactly the same bytes in one of your folders ("find duplicate files in downloads"). It shows every copy that it would remove and the one of each set that stays, and moves them to the Recycle Bin only after your yes. ' +
            'By default only copies that are named as copies or that lie next to the file that stays are offered. Files of programs, projects, games, saved web pages and files that are not on this PC are left alone. ' +
            'It all happens on this PC: no file, name or path goes to an AI model. Tasks cannot find or remove duplicates.'
          }
          checked={tools.duplicates}
          onChange={duplicates.change}
          below={duplicates.notice}
        />
      </SettingsGroup>
      <SettingsGroup title="Documents and what you copy">
        <ToggleRow
          label="Summarize documents"
          description="“Summarize budget.docx”"
          more={
            'Ask for a summary of one document in the bar ("summarize budget.docx", "give me a summary of the report in my downloads"). ' +
            'It reads Word, PowerPoint, OpenDocument, web page and text files in your Documents, Desktop, Downloads and Pictures folders, and hides the passwords, card numbers, keys and ID numbers that it can tell before a model reads them. ' +
            'The summary is shown to you and is not kept in the history. Tasks cannot use it.'
          }
          checked={tools.summaries}
          onChange={summaries.change}
          below={summaries.notice}
        />
        <ToggleRow
          label="Rewrite and translate what I copied"
          description="“Make what I copied more polite”"
          more={
            'Ask in the bar to summarize, rewrite, proofread or translate what is on your clipboard ("make what I copied more polite", "translate my clipboard into Hindi"), or an item of the clipboard history by its number. ' +
            'It reads the copy only when you ask, never one that a password manager made or one that looks like a password, a key or a card number, and from the bar your clipboard changes only when you press Copy or say "copy that". ' +
            'Where Guardian lets tasks use your clipboard (Settings > Guardian, Your clipboard), a task can do it too, with a model on this PC only and without being shown a word: the result is put on your clipboard.'
          }
          checked={tools.clipboardAi}
          onChange={clipboardAi.change}
          below={clipboardAi.notice}
        />
        <ToggleRow
          label="Paste into other apps"
          description="“Paste what I copied into Notepad”"
          more={
            'Ask in the bar to put what you copied, an item of the clipboard history or the selected text of another app into an app that you name ("paste what I copied into Notepad", "copy the selected text from Chrome into Word"). ' +
            'The window is found by its program, you are shown what goes where and asked first, and Beekeeper presses Ctrl+V there (and Ctrl+C where the selection is). It never does so in a terminal, a remote desktop, File Explorer, Start or a password manager. ' +
            'Where Guardian lets tasks use your clipboard, a task can paste what is on your clipboard or an item of the history (never a selection): it always asks you first, without showing you the text, and leaves to the bar what the bar would warn about.'
          }
          checked={tools.transfer}
          onChange={transfer.change}
          below={transfer.notice}
        />
        <ToggleRow
          label="Let a cloud model read what you ask about"
          description="It asks you each time first."
          more={
            'When the model for a summary or for what you copied is in the cloud, Beekeeper asks you first, and says which model and how much of which. ' +
            'With this off, or with "Keep questions on this PC" on under AI, your documents and what you copied are read only by a model on this PC.'
          }
          checked={tools.cloudText}
          onChange={cloudText.change}
          below={cloudText.notice}
        />
      </SettingsGroup>
      <SettingsGroup title="While you type">
        <ToggleRow
          label="Suggest matches as you type"
          description="Commands, apps and settings, as you type."
          more={
            'While you type in the bar, matches are listed above it: commands, pages of Settings, your apps, and your workspaces (with “Start workspaces” on). ' +
            'The arrow keys choose one and Enter runs it; with none chosen, Enter sends what you typed, as before. Nothing you type is kept or sent anywhere.'
          }
          checked={tools.palette}
          onChange={palette.change}
          below={palette.notice}
        />
        <ToggleRow
          label="Also suggest file names"
          description="Others can see them on your screen."
          more={
            'The names of files and folders in your Documents, Desktop, Downloads and Pictures folders are listed too, while “Look for files and folders” above is on. ' +
            'They show up while you type other things, so leave this off if others can see your screen. A private session lists none.'
          }
          checked={tools.paletteFiles}
          onChange={paletteFiles.change}
          below={paletteFiles.notice}
        />
      </SettingsGroup>
      <SearchGroup />
      <DownloadRulesGroup />
      <ClipboardGroup />
      <WindowsGroup />
      <WorkspacesGroup />
      <FocusGroup />
      <SettingsGroup title="Meetings and your day">
        <ToggleRow
          label="Meetings and daily routines"
          description="“Start a meeting for 30 minutes”"
          more={
            'Say "start a meeting for 30 minutes" in the bar, then "meeting note ..." and "action item ...": each is saved as an ordinary note on this PC. ' +
            '"End the meeting" gives the summary, with a button that sets a reminder for tomorrow for each of the first five action items. "Wrap up my day" shows what waits tomorrow and what you noted today. ' +
            'It uses no AI model and sends nothing; as with anything you ask, a later question to an AI model includes your last few requests.'
          }
          checked={tools.routines}
          onChange={routines.change}
          below={routines.notice}
        />
      </SettingsGroup>
    </SectionPage>
  );
}
