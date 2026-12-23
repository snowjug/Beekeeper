/**
 * Summarizing a document (`createSummaries` over the disk that the app reads project files through, with the attributes of a file as Windows says them, and the search of the files of the
 * app) on the real file system of Windows, which the unit tests can only make a fake say: a Word file and a text file as Notepad saves them are found and read, and a file that Windows
 * keeps out of sight, one reached through a junction and one with a second name are not read. No model is asked: the one that is given the words is a stand-in that keeps them. Every check
 * works in a folder of its own in the temporary folder of the PC, which it removes. Switched on by `npm run verify:windows`.
 */
import { execFileSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { ChatRequest } from '@main/ai/chat';
import type { RunEvent } from '@main/ai/fallback';
import { createNodeProjectDisk } from '@main/hive/developer/disk';
import { createDiskFileSystem } from '@main/hive/files/disk';
import { createFilePort } from '@main/hive/files/port';
import { createDiskFileOps } from '@main/hive/tools/files/changes/disk';
import { createSummaries } from '@main/hive/tools/files/summaries/engine';
import { createLazyAttributesPort } from '@main/system/attributes';
import { createLazyDrivePort } from '@main/system/drives';
import { createLazyFileFlagsPort } from '@main/system/fileFlags';
import { createLazyNoReplaceMove } from '@main/system/noReplaceMove';
import { paragraph, wordXml, zipOf } from '../../unit/main/hive/tools/support/zipFixtures';
import { manualCheck } from '../support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

const MODEL: ProviderInfo = {
  id: 'stand-in',
  label: 'Stand-in',
  kind: 'openai-compatible',
  model: 'stand-in',
  local: true,
  tier: 'fast',
  capabilities: [],
  price: null,
};

describe.skipIf(!enabled)('summarizing a document, on the real file system of Windows', () => {
  const roots: string[] = [];
  const signal = new AbortController().signal;

  /** A folder of its own in the temporary folder of the PC, by its full name, removed after the check whatever came of it. */
  function scratch(): string {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'beekeeper-verify-summary-')));
    roots.push(root);
    return root;
  }

  /** The engine as the app puts it together over this folder, with a model that keeps what it is given. */
  function summariesOver(root: string, protectedPaths: readonly string[] = []) {
    const given: string[] = [];
    const drives = createLazyDrivePort();
    const diskFs = createDiskFileSystem(createLazyAttributesPort(), undefined, undefined, drives);
    const fileOps = createDiskFileOps({
      fs: diskFs,
      flags: createLazyFileFlagsPort(),
      move: createLazyNoReplaceMove(),
      drives,
    });
    const summaries = createSummaries({
      disk: createNodeProjectDisk(createLazyFileFlagsPort()),
      roots: () => [root],
      protectedPaths: () => protectedPaths,
      isLocal: (path) => fileOps.isLocal(path),
      resolve: (path) => fileOps.realpath(path),
      search: createFilePort({
        fs: diskFs,
        roots: () => [root],
        protectedPaths: () => [],
        openPath: () => Promise.resolve(true),
        revealPath: () => undefined,
      }),
      models: {
        choose: () => MODEL,
        // eslint-disable-next-line @typescript-eslint/require-await -- a generator of the events of a run
        async *run(request: ChatRequest): AsyncIterable<RunEvent> {
          const words = request.messages.at(-1)?.content;
          given.push(typeof words === 'string' ? words : '');
          yield { type: 'text', delta: 'A summary.' };
          yield { type: 'done', reason: 'stop' };
        },
      },
      hold: () => null,
      cloudAllowed: () => false,
      readOnly: () => false,
      isPrivate: () => false,
      nonce: () => 'abcdef123456',
      audit: () => true,
    });
    const summarize = async (path: string) => {
      const prepared = await summaries.prepare(path, signal);
      if (!prepared.ok) return prepared.reason;
      const summary = await summaries.summarize(prepared.prepared, signal);
      return summary.ok ? summary.text : summary.reason;
    };
    return { summaries, summarize, given };
  }

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  it('[TO-13] finds a Word file by its name and reads it, and a text file as Notepad saves it', async () => {
    const root = scratch();
    mkdirSync(join(root, 'Money'));
    writeFileSync(
      join(root, 'Money', 'Budget 2026.docx'),
      zipOf([{ name: 'word/document.xml', content: wordXml(paragraph('Rent is 900 a month.')) }]),
    );
    writeFileSync(join(root, 'notes \u65E5\u672C.txt'), '\uFEFFBuy milk and caf\u00E9.', 'utf16le');
    const { summaries, summarize, given } = summariesOver(root);
    const found = await summaries.find({ name: 'budget 2026' }, signal);
    expect(found).toMatchObject({ ok: true, documents: [{ name: 'Budget 2026.docx' }] });
    if (!found.ok) return;
    expect(await summarize(found.documents[0]?.path ?? '')).toBe('A summary.');
    expect(await summarize(join(root, 'notes \u65E5\u672C.txt'))).toBe('A summary.');
    expect(given[0]).toContain('Rent is 900 a month.');
    expect(given[1]).toContain('Buy milk and caf\u00E9.');
  });

  it('[TO-13] reads no file that Windows keeps out of sight, none through a junction and none with a second name', async () => {
    const root = scratch();
    const hidden = join(root, 'hidden plans.txt');
    writeFileSync(hidden, 'not to be read');
    execFileSync('attrib', ['+h', hidden], { windowsHide: true });
    mkdirSync(join(root, 'Real'));
    writeFileSync(join(root, 'Real', 'plans.txt'), 'not to be read through a junction');
    symlinkSync(join(root, 'Real'), join(root, 'Shortcut'), 'junction');
    writeFileSync(join(root, 'first name.txt'), 'two names');
    linkSync(join(root, 'first name.txt'), join(root, 'second name.txt'));
    const { summarize, given } = summariesOver(root);
    expect(await summarize(hidden)).toBe('hidden');
    expect(await summarize(join(root, 'Shortcut', 'plans.txt'))).toBe('linked');
    expect(await summarize(join(root, 'second name.txt'))).toBe('linked');
    expect(given).toEqual([]);
  });

  it('[TO-13] reads a folder of the user that was moved to another place of this PC, and none that is a junction into a protected place', async () => {
    const top = scratch();
    mkdirSync(join(top, 'Moved'));
    writeFileSync(join(top, 'Moved', 'notes.txt'), 'moved notes');
    mkdirSync(join(top, 'Kept'));
    writeFileSync(join(top, 'Kept', 'notes.txt'), 'kept notes');
    symlinkSync(join(top, 'Moved'), join(top, 'Documents'), 'junction');
    symlinkSync(join(top, 'Kept'), join(top, 'Downloads'), 'junction');
    const moved = summariesOver(join(top, 'Documents'), [join(top, 'Kept')]);
    expect(await moved.summarize(join(top, 'Documents', 'notes.txt'))).toBe('A summary.');
    const kept = summariesOver(join(top, 'Downloads'), [join(top, 'Kept')]);
    expect(await kept.summarize(join(top, 'Downloads', 'notes.txt'))).toBe('outside');
    expect(kept.given).toEqual([]);
  });

  manualCheck('[TO-13] a model on this PC and one in the cloud summarize a real document', {
    steps: [
      'Settings > Tools: switch on "Summarize documents"; Settings > AI: a model on this PC (Ollama). In Downloads put a Word document called `budget.docx`.',
      'In the bar type `summarize budget.docx`.',
      'With a cloud model preferred and "Let a cloud model read what you ask about" on, type it again, look at the question, and press "Send and summarize".',
    ],
    expected:
      'A summary of the document with "on this PC" under it; then a question that names the file, the model and the number of characters, nothing sent before the press, and a summary with "in the cloud" under it.',
  });
});
