import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NetworkList } from '@renderer/settings/sections/privacy/NetworkList';
import { DESKDIVE_WINDOWS_X64 } from '@shared/hive/engine';

/** The features of the table "What can use the network" of PRIVACY.md, as it is written. */
function privacyRows(): string[] {
  const text = readFileSync(join(process.cwd(), 'PRIVACY.md'), 'utf8').replace(/\r\n/g, '\n');
  const start = text.indexOf('## What can use the network');
  const end = text.indexOf('\n\n', text.indexOf('| ---', start));
  const rows = text
    .slice(text.indexOf('| ---', start), end)
    .split('\n')
    .slice(1)
    .filter((line) => line.startsWith('|'));
  return rows.map((row) => (row.split('|')[1] ?? '').trim());
}

/** What each feature of that table is called on the page. A row that is not here is a service that the page does not say is used. */
const TITLE_OF: Readonly<Record<string, string>> = {
  Weather: 'Weather',
  'Automatic location': 'Automatic weather location',
  Dictionary: 'Dictionary',
  'Natural voice': 'Natural voice download',
  'Whisper recognition': 'Whisper speech models',
  'Light voice model': 'Voice model download',
  'Screen engine': 'Screen engine download',
  'Web search / translate': 'Web search, Translate and websites',
  'Search on Google or YouTube': 'Web search, Translate and websites',
  'Opening a website': 'Web search, Translate and websites',
  'Opening the Windows default browser': 'Web search, Translate and websites',
  Updates: 'Update check',
  'Azure Speech (optional)': 'Azure (optional)',
  'Azure OpenAI (optional)': 'Azure (optional)',
  'ElevenLabs (optional)': 'ElevenLabs (optional)',
  'Live conversation (optional)': 'Live conversation (optional)',
  'Rewriting what you copied (optional)': 'Rewriting what you copied (optional)',
  'Your own language models (optional)': 'Your own language models (optional)',
  'Summaries of documents (optional)': 'Summaries of documents (optional)',
  'Tasks with several steps (optional)': 'Tasks with several steps (optional)',
  'Working a workflow out (optional)': 'Working a workflow out (optional)',
  'Reading web pages for a task (optional)': 'Reading web pages for a task (optional)',
  'Plug-ins for tasks (optional)': 'Plug-ins for tasks (optional)',
  'Documents on a file server': 'Documents on a file server',
  'Exporting or importing a workflow': 'Exporting or importing a workflow',
  'Folder of a trigger on a share': 'Folder of a trigger on a share',
  'Internet checks of the PC doctor (optional)': 'Internet checks of the PC doctor (optional)',
};

function shown() {
  render(<NetworkList />);
  return screen.getByRole('group', { name: 'What can use the internet' });
}

const titlesOf = (group: HTMLElement): string[] =>
  within(group)
    .getAllByRole('listitem')
    .map((item) => item.querySelector('p')?.textContent ?? '');

// c-docs 112251 F2 (P0): the page said that the few things that use the internet are listed, and that everything else happens on this PC, and the list had no word of the language models that the user adds (a cloud
// service that is sent the question, and the text and the pictures that a task reads) nor of the web pages that a search opens. What the page says is all of it is what PRIVACY.md says is all of it.
describe('the list of what can use the internet, in Settings > Privacy', () => {
  it('has an entry for every row of the table of PRIVACY.md, and a row that has none fails here', () => {
    const rows = privacyRows();
    expect(rows.length).toBeGreaterThan(10);
    const titles = titlesOf(shown());
    for (const row of rows) {
      const title = TITLE_OF[row];
      expect(title, `PRIVACY.md lists "${row}" and the page has no name for it`).toBeDefined();
      expect(titles, `the page does not list "${title ?? row}"`).toContain(title);
    }
  });

  it('says that a language model that the user adds is sent the question, the instructions and the circled image, and that a model in the cloud is not asked when the questions are kept on this PC', () => {
    const group = shown();
    const item = within(group).getByText('Your own language models (optional)').closest('li');
    expect(item).not.toBeNull();
    const text = item?.textContent ?? '';
    expect(text).toContain('your question');
    expect(text).toContain('standing instructions');
    expect(text).toContain('circled image');
    expect(text).toContain('the address that you typed for that model');
    expect(text).toContain('A model on this PC keeps them here');
    expect(text).toContain('"Keep questions on this PC" keeps them away from a model in the cloud');
  });

  it('says that Work it out sends a workflow, with what its steps were given, to the models of a task, and that Run sends nothing to a model (c-docs 010204 F1)', () => {
    const group = shown();
    const item = within(group).getByText('Working a workflow out (optional)').closest('li');
    expect(item).not.toBeNull();
    const text = item?.textContent ?? '';
    expect(text).toContain('Work it out…');
    expect(text).toContain('what it is for');
    expect(text).toContain('the text of a note');
    expect(text).toContain('With a model in the cloud this leaves this PC');
    expect(text).toContain('"Keep questions on this PC" keeps it here');
    expect(text).toContain('Run sends nothing to a model');
  });

  it('says that a task that reads a web page asks first with the whole address, sends nothing but the request, and gives the words of the page to the model that plans it', () => {
    const group = shown();
    const item = within(group).getByText('Reading web pages for a task (optional)').closest('li');
    expect(item).not.toBeNull();
    const text = item?.textContent ?? '';
    expect(text).toContain('Let tasks read web pages');
    expect(text).toContain('the whole address in the question');
    expect(text).toContain('its path and its query can carry words');
    expect(text).toContain('never one of this PC or of a network');
    expect(text).toContain('no cookie, no sign-in, no referrer');
    expect(text).toContain('The words of the page go to the model that plans the task');
    expect(text).toContain(
      '"Keep questions on this PC" does not keep the request for the page away',
    );
  });

  it('says that what a task reads (a window, a picture of the screen) goes to the model that plans it, and leaves this PC with a model in the cloud', () => {
    const group = shown();
    const item = within(group).getByText('Tasks with several steps (optional)').closest('li');
    const text = item?.textContent ?? '';
    expect(text).toContain('goes to the model that plans it');
    expect(text).toContain('your notes if it listed them');
    expect(text).toContain('the text of a window');
    expect(text).toContain('a picture of the screen');
    expect(text).toContain('With a model in the cloud this leaves this PC');
  });

  it('says that the web pages that a search or a website opens are asked for by the browser, with what the user said', () => {
    const group = shown();
    const text = within(group)
      .getByText('Web search, Translate and websites')
      .closest('li')?.textContent;
    expect(text).toContain('bing.com');
    expect(text).toContain('offers a button that opens bing.com when you press it');
    expect(text).toContain('Beekeeper sends nothing itself: your browser asks the site');
  });

  it('names the host that the screen engine comes from as its catalogue has it, and says that it runs on this PC', () => {
    const host = new URL(DESKDIVE_WINDOWS_X64.artifact.url).hostname;
    const text = within(shown()).getByText('Screen engine download').closest('li')?.textContent;
    expect(text).toContain(`once, from ${host}.`);
    expect(text).toContain('the engine runs on this PC');
  });

  it('says that a file server that Windows keeps the folders on is asked, with the sign-in of Windows, and that keeping the questions on this PC does not keep that away', () => {
    const text = within(shown()).getByText('Documents on a file server').closest('li')?.textContent;
    expect(text).toContain('\\\\server\\share');
    expect(text).toContain('with the sign-in that Windows adds');
    expect(text).toContain('"Keep questions on this PC" does not keep that away');
  });

  it('says in its footer that what a task reads goes only to the model that was chosen to plan it', () => {
    shown();
    const footer = screen.getByText(/Everything else, including speech recognition/);
    expect(footer.textContent).toContain(
      'What a task reads or sees goes only to the model that you chose to plan it',
    );
  });
});
