/**
 * The workflows of Settings, on the built application: a workflow comes from a file and goes to one (LE-12), runs with a value (LE-13), is kept in the history of the runs (LE-14), is put back (LE-15)
 * and deleted (UX-13); it can be asked for by a voice command of the user's own (LE-06) and is offered at its time (LE-07). The windows of Windows that the application opens (the confirmation, Save as
 * and Open) are answered from the main process, for a test cannot press them, and the notice of an offer is taken there as well. The only step of the workflow writes a note, which changes nothing of the
 * PC, and the note is read from the user-data folder of the test.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { expect, launchApp, openAssistant, pageFor, test, type Launched } from './fixtures';

const SETTINGS = { workflows: { enabled: true, history: true, offers: true } };

const WORKFLOW = {
  format: 'beekeeper-workflow',
  version: 1,
  name: 'E2E note',
  params: [{ type: 'text', name: 'who', label: 'Who', default: 'Maya' }],
  steps: [{ id: 'note', tool: 'add_note', args: { text: { param: 'who' } }, maxRisk: 'low' }],
};

/** The window that asks is answered with its second button, which is the yes; what it said is kept. The windows that name a file are answered with the paths given. */
async function answerWindows(
  app: ElectronApplication,
  files: { open?: string; save?: string } = {},
): Promise<void> {
  await app.evaluate(({ dialog }, given) => {
    const asked: string[] = [];
    (globalThis as unknown as { __asked: string[] }).__asked = asked;
    dialog.showMessageBox = (...args: unknown[]) => {
      const options = args[args.length - 1] as { message: string; detail?: string };
      asked.push(`${options.message}\n${options.detail ?? ''}`);
      return Promise.resolve({ response: 1, checkboxChecked: false });
    };
    dialog.showOpenDialog = () =>
      Promise.resolve({
        canceled: given.open === undefined,
        filePaths: given.open === undefined ? [] : [given.open],
      });
    dialog.showSaveDialog = () =>
      Promise.resolve({
        canceled: given.save === undefined,
        filePath: given.save ?? '',
      });
  }, files);
}

async function openWorkflows(app: ElectronApplication) {
  await app.evaluate(() => {
    const hooks = (
      globalThis as unknown as {
        __beekeeper: { ctx: { openers: { openSettings: (section?: string) => void } } };
      }
    ).__beekeeper;
    hooks.ctx.openers.openSettings('workflows');
  });
  return pageFor(app, 'settings');
}

/** The text of the file of the notes, or nothing while there is none. */
const notes = (launched: Launched): string => {
  const file = join(launched.userData, 'notes.json');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};

/** Guardian asks about each step that changes something (its default level): the question is a card in the bar, which a run brings up. */
async function allowStep(app: ElectronApplication): Promise<void> {
  const bar = await pageFor(app, 'assistant');
  await bar.getByRole('button', { name: 'Allow', exact: true }).click();
}

/** A user-data folder in which the workflow is kept already, as one that the user wrote, and not as one that came from a file (which is never offered). */
function keptAlready(): string {
  const userData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-workflows-'));
  mkdirSync(join(userData, 'workflows'), { recursive: true });
  const record = {
    id: 'wf-000001',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    workflow: { ...WORKFLOW, source: 'written' },
  };
  writeFileSync(
    join(userData, 'workflows', 'workflows.json'),
    JSON.stringify({ version: 1, records: [record] }),
  );
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({
      onboarding: { completed: true },
      voice: { ttsEnabled: false, earcons: false },
      ...SETTINGS,
    }),
  );
  return userData;
}

test.describe('workflows', () => {
  test('a workflow comes from a file and goes to one, runs with a value, is kept in the history, is put back and is deleted', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-files-'));
    const source = join(folder, 'in.workflow.json');
    const exported = join(folder, 'out.workflow.json');
    writeFileSync(source, JSON.stringify(WORKFLOW));
    const launched = await launchApp({ settings: SETTINGS });
    try {
      await answerWindows(launched.app, { open: source, save: exported });
      const page = await openWorkflows(launched.app);

      await page.getByRole('button', { name: 'Import a workflow…' }).click();
      const row = page.getByRole('button', { name: 'Run: E2E note' });
      await expect(row).toBeVisible();

      await page.getByRole('button', { name: 'Export: E2E note' }).click();
      await expect.poll(() => existsSync(exported)).toBe(true);
      expect(JSON.parse(readFileSync(exported, 'utf8'))).toMatchObject({
        format: 'beekeeper-workflow',
        name: 'E2E note',
      });

      await row.click();
      await page.getByRole('textbox', { name: 'Who' }).fill('Priya');
      await row.click();
      await allowStep(launched.app);
      await expect.poll(() => notes(launched)).toContain('Priya');
      await expect(page.getByRole('list', { name: 'Runs of your workflows' })).toContainText(
        'E2E note',
      );

      // At the smallest size of the window the words of the row keep their room beside its four actions.
      await launched.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find((win) => win.webContents.getURL().includes('/settings/index.html'))
          ?.setSize(780, 560);
      });
      const words = page
        .getByRole('listitem')
        .filter({ has: row })
        .getByText(/^1 step · /);
      await expect.poll(async () => (await words.boundingBox())?.width ?? 0).toBeGreaterThan(240);

      await page.getByRole('button', { name: 'Undo: E2E note' }).click();
      await expect(page.getByText('Put back 1 change.')).toBeVisible();
      await expect.poll(() => notes(launched)).not.toContain('Priya');

      await page.getByRole('button', { name: 'Delete: E2E note' }).click();
      await expect(page.getByRole('button', { name: 'Run: E2E note' })).toHaveCount(0);
    } finally {
      await launched.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('a workflow is drafted from words by a model, kept on a yes in the window of its steps, and runs', async () => {
    // A model on this PC that answers every request with one call: a note of what was asked. It speaks the streaming form of the OpenAI API.
    const call = {
      index: 0,
      id: 'call-1',
      type: 'function',
      function: { name: 'add_note', arguments: '{"text":"Call Maya"}' },
    };
    const model = createServer((request, response) => {
      request.on('data', () => undefined);
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const frame = (choice: object) =>
          response.write(`data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`);
        frame({ delta: { role: 'assistant', tool_calls: [call] }, finish_reason: null });
        frame({ delta: {}, finish_reason: 'tool_calls' });
        response.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((listening) => model.listen(0, '127.0.0.1', listening));
    const { port } = model.address() as AddressInfo;
    const provider = {
      id: 'e2e',
      label: 'E2E model',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'e2e-model',
    };
    const launched = await launchApp({
      settings: { ...SETTINGS, ai: { llmProviders: [provider] } },
    });
    try {
      await answerWindows(launched.app);
      const page = await openWorkflows(launched.app);
      await page
        .getByRole('textbox', { name: 'A new workflow from your words' })
        .fill('note that I should call Maya');
      await page.getByRole('button', { name: 'Draft it…' }).click();
      const run = page.getByRole('button', { name: /^Run: / });
      await expect(run).toHaveCount(1);
      await run.click();
      await allowStep(launched.app);
      await expect.poll(() => notes(launched)).toContain('Call Maya');
    } finally {
      await launched.close();
      model.close();
    }
  });

  test('a voice command of the user asks for its workflow, whose window of steps still starts it', async () => {
    const userData = keptAlready();
    const launched = await launchApp({ userData });
    try {
      await answerWindows(launched.app);
      const page = await openWorkflows(launched.app);
      await page.getByRole('button', { name: 'Voice command: E2E note' }).click();
      const words = page.getByRole('textbox', { name: 'Voice command for E2E note' });
      await words.fill('make my test note');
      await words.press('Enter');
      await expect(page.getByText('Say “make my test note” to ask for it.')).toBeVisible();

      const bar = await openAssistant(launched.app);
      const input = bar.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill('make my test note');
      await input.press('Enter');
      await allowStep(launched.app);
      await expect.poll(() => notes(launched)).toContain('Maya');
    } finally {
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('a workflow with a time is offered by a notice, and a click on it opens the window that starts it', async () => {
    test.setTimeout(240_000);
    const userData = keptAlready();
    const launched = await launchApp({ userData });
    try {
      await answerWindows(launched.app);
      await launched.app.evaluate(({ Notification }) => {
        const shown: Electron.Notification[] = [];
        (globalThis as unknown as { __notices: Electron.Notification[] }).__notices = shown;
        Notification.isSupported = () => true;
        Notification.prototype.show = function show(this: Electron.Notification) {
          shown.push(this);
        };
      });
      const page = await openWorkflows(launched.app);
      // At least half a minute ahead, so that the time is not past when it is saved.
      const due = new Date(Date.now() + 90_000);
      const at = `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`;
      await page.getByRole('button', { name: 'Time: E2E note' }).click();
      await page.getByLabel('Time for E2E note').fill(at);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText(/^Offered every day at/)).toBeVisible();

      await expect
        .poll(
          () =>
            launched.app.evaluate(
              () => (globalThis as unknown as { __notices: unknown[] }).__notices.length,
            ),
          { timeout: 150_000 },
        )
        .toBeGreaterThan(0);
      expect(notes(launched)).toBe('');
      await launched.app.evaluate(() => {
        (globalThis as unknown as { __notices: Electron.Notification[] }).__notices[0]?.emit(
          'click',
        );
      });
      await allowStep(launched.app);
      await expect.poll(() => notes(launched)).toContain('Maya');
    } finally {
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('a workflow is edited, and the change is kept on a yes in the window of its steps (LE-11)', async () => {
    const userData = keptAlready();
    const launched = await launchApp({ userData });
    try {
      await answerWindows(launched.app);
      const page = await openWorkflows(launched.app);
      await page.getByRole('button', { name: 'Edit: E2E note' }).click();
      await page.getByRole('textbox', { name: 'Name' }).fill('E2E edited');
      await page.getByRole('button', { name: 'Save changes…' }).click();
      await expect(page.getByRole('button', { name: 'Run: E2E edited' })).toBeVisible();
      expect(readFileSync(join(userData, 'workflows', 'workflows.json'), 'utf8')).toContain(
        'E2E edited',
      );
    } finally {
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('a long program of a trigger is chosen within its card at the smallest size of the window (c-ui 185127 F3)', async () => {
    const userData = keptAlready();
    const program = `${'quarterly-report-viewer-'.repeat(3)}x64.exe`;
    writeFileSync(
      join(userData, 'workflow-triggers.json'),
      JSON.stringify({ version: 1, triggers: { 'wf-000001': { kind: 'program', program } } }),
    );
    const launched = await launchApp({ userData });
    try {
      const page = await openWorkflows(launched.app);
      await launched.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find((win) => win.webContents.getURL().includes('/settings/index.html'))
          ?.setSize(780, 560);
      });
      await page.getByRole('button', { name: 'Trigger: E2E note' }).click();
      const choice = page.getByRole('combobox', { name: 'Program for E2E note' });
      await expect(choice).toHaveValue(program);
      const card = page.getByRole('listitem').filter({ has: choice });
      await expect
        .poll(async () => {
          const inner = await choice.boundingBox();
          const outer = await card.boundingBox();
          return inner && outer ? inner.x + inner.width - (outer.x + outer.width) : 1;
        })
        .toBeLessThanOrEqual(0);
    } finally {
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('a recording notices a program that is opened, on the real windows of this PC (LE-02)', async () => {
    test.skip(process.platform !== 'win32', 'the windows of programs are told only on Windows');
    const launched = await launchApp({ settings: SETTINGS });
    let notepad: ReturnType<typeof spawn> | null = null;
    try {
      await answerWindows(launched.app);
      const page = await openWorkflows(launched.app);
      await page.getByRole('button', { name: 'Record what you do…' }).click();
      await expect(page.getByText(/^Recording what you do\./)).toBeVisible();
      notepad = spawn('notepad.exe');
      await expect(page.getByText(/1 program noticed so far\./)).toBeVisible({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Discard' }).click();
      await expect(page.getByRole('button', { name: 'Record what you do…' })).toBeVisible();
    } finally {
      notepad?.kill();
      await launched.close();
    }
  });
});
