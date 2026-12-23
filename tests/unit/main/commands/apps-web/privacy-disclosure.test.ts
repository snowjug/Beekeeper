/**
 * What PRIVACY.md says the network is used for must be what the commands do: every site that a command hands a search to
 * is named in "What can use the network". The test runs the real commands against a fake browser and reads the real
 * document, so a new engine, or a changed address, cannot go out without the disclosure being changed with it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { webSearchFallback } from '@main/commands';
import { openWebsiteCommand } from '@main/commands/apps-web/open-website';
import { KNOWN_SITES } from '@main/commands/apps-web/sites';
import { webSearchCommand } from '@main/commands/apps-web/web-search';
import { youtubeCommand } from '@main/commands/apps-web/youtube';
import { createFilePort, type FileSystemPort } from '@main/hive/files/port';
import { createHarness, match, runCommand } from './support';

const PRIVACY = readFileSync(
  resolve(__dirname, '..', '..', '..', '..', '..', 'PRIVACY.md'),
  'utf8',
);

/** The text under a heading of the document, up to the next heading of the same level. */
function sectionOf(heading: string): string {
  const start = PRIVACY.indexOf(`## ${heading}`);
  if (start < 0) throw new Error(`PRIVACY.md has no section "${heading}"`);
  const next = PRIVACY.indexOf('\n## ', start + 1);
  return PRIVACY.slice(start, next < 0 ? undefined : next);
}

const NETWORK = sectionOf('What can use the network').toLowerCase();

/** What a command opens in the browser for something that was said. */
async function openedFor(command: typeof webSearchCommand, text: string): Promise<URL>;
async function openedFor(command: typeof youtubeCommand, text: string): Promise<URL>;
async function openedFor(
  command: typeof webSearchCommand | typeof youtubeCommand,
  text: string,
): Promise<URL> {
  const found = match(command as typeof webSearchCommand, text);
  if (found === null) throw new Error(`"${text}" is not understood by ${command.id}`);
  const harness = createHarness();
  await runCommand(command as typeof webSearchCommand, found.slots, harness);
  const url = harness.ui.openExternal.mock.calls[0]?.[0];
  if (url === undefined) throw new Error(`${command.id} opened nothing for "${text}"`);
  return new URL(url);
}

const named = (url: URL): string => url.hostname.replace(/^www\./, '');

describe('the sites that a search is handed to, and the table of what can use the network', () => {
  it.each([
    ['google cats', webSearchCommand, 'google.com'],
    ['bing cats', webSearchCommand, 'bing.com'],
    ['youtube cats', youtubeCommand, 'youtube.com'],
    ['play cats on youtube', youtubeCommand, 'youtube.com'],
  ] as const)('names the site of "%s"', async (text, command, host) => {
    const url = await openedFor(command as typeof webSearchCommand, text);
    expect(named(url)).toBe(host);
    expect(url.searchParams.get('q') ?? url.searchParams.get('search_query')).toBe('cats');
    expect(NETWORK).toContain(host);
  });

  it('names the site that words nothing else understood are searched on', async () => {
    const harness = createHarness();
    const result = await webSearchFallback('purple monkey dishwasher unicorn', harness.ctx);
    expect(result.cards[0]).toMatchObject({ kind: 'search' });
    const url = harness.ui.openExternal.mock.calls[0]?.[0];
    expect(url).toBeDefined();
    expect(NETWORK).toContain(named(new URL(String(url))));
  });

  it('says that Google and YouTube are searched only when they are named, and Bing otherwise', () => {
    // The row that names them says when: a person who never says the name is never sent to them.
    expect(NETWORK).toMatch(/google.*youtube|youtube.*google/s);
    expect(NETWORK).toMatch(/\bnamed?\b|\bsay\b/);
  });

  it('hands an address that is asked for to the browser as it is, and says so', async () => {
    const harness = createHarness();
    const found = match(openWebsiteCommand, 'open github.com');
    if (found === null) throw new Error('"open github.com" is not understood');
    await runCommand(openWebsiteCommand, found.slots, harness);
    const url = new URL(String(harness.ui.openExternal.mock.calls[0]?.[0]));
    expect(url.hostname).toBe('github.com');
    expect(url.search).toBe('');
    expect(NETWORK).toContain('opening a website');
  });

  it('keeps the well-known sites that are opened by name free of anything to search for', () => {
    for (const site of KNOWN_SITES) expect(new URL(site.url).search, site.title).toBe('');
  });
});

describe('the files of a task, whose folder may be on a file server that Windows keeps them on', () => {
  const SERVER_ROOT = '\\\\fileserver\\home\\me\\Documents';

  /** A disk that remembers every path that it was asked about, where the document folder is a share. */
  function searchedOnAShare() {
    const asked: string[] = [];
    const fs: FileSystemPort = {
      readdir: (path) => {
        asked.push(path);
        return Promise.resolve([{ name: 'report.docx', kind: 'file' as const }]);
      },
      stat: (path) => {
        asked.push(path);
        return Promise.resolve({ isFile: true, sizeBytes: 10, modifiedAt: 0 });
      },
      realpath: (path) => {
        asked.push(path);
        return Promise.resolve(path);
      },
      isHidden: () => Promise.resolve(false),
    };
    const port = createFilePort({
      fs,
      roots: () => [SERVER_ROOT],
      protectedPaths: () => [],
      openPath: () => Promise.resolve(true),
    });
    return { port, asked };
  }

  it('asks the server, which is Windows talking to it, when the folder of documents is a share', async () => {
    const { port, asked } = searchedOnAShare();
    const found = await port.find('report', 5, new AbortController().signal);
    expect(found.map((file) => file.name)).toEqual(['report.docx']);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((path) => path.startsWith('\\\\fileserver\\'))).toBe(true);
  });

  it('is disclosed: the server, what it is asked, what triggers it, and that a model on this PC does not keep it away', () => {
    const said = NETWORK.replace(/\s+/g, ' ');
    expect(said).toContain('file server');
    expect(said).toContain('\\\\server\\share');
    // The traffic is the file system's: the names and the file that was allowed, and what Windows sends for a share.
    expect(said).toMatch(/names in the folder/);
    expect(said).toMatch(/sign-in/);
    // It follows the permission for the files of a task, and is no business of a language model.
    expect(said).toMatch(/allowed (?:files|your files)/);
    expect(said).toMatch(/keep questions on this pc" does not keep it away from the server/);
  });
});
