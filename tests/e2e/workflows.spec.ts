/**
 * The workflows of Settings, on the built application: a workflow comes from a file and goes to one (LE-12), runs with a value (LE-13), is kept in the history of the runs (LE-14), is put back (LE-15)
 * and deleted (UX-13); it can be asked for by a voice command of the user's own (LE-06) and is offered at its time (LE-07) or when a new file is in the folder of its trigger (LE-08); a task that went well is kept as
 * one (LE-03) and one is worked out again by the model (LE-04), and a step that keeps not working is pointed out (LE-16) and removed (LE-11). The windows of Windows that the application opens (the confirmation,
 * Save as and Open) are answered from the main process, for a test cannot press them, and the notice of an offer is taken there as well. The model is a server of the test on this PC. The steps write notes, which
 * change nothing of the PC, and the notes are read from the user-data folder of the test; the app that one step opens is not installed.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ElectronApplication } from '@playwright/test';
import { startThrowawayWindow, type ThrowawayWindow } from '../windows/support/throwawayWindow';
import { expect, launchApp, openAssistant, pageFor, test, type Launched } from './fixtures';
import { startModel } from './model';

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

/**
 * Guardian asks about each step that changes something (its default level): the question is a card in the bar, which a run brings up. An answered card leaves
 * the bar with an animation, so the answer is given to the one question that is there, and the next is looked for once that card is gone.
 */
async function allowStep(app: ElectronApplication, timeout = 15_000): Promise<void> {
  const bar = await pageFor(app, 'assistant');
  const allow = bar.getByRole('button', { name: 'Allow', exact: true });
  await expect(allow).toHaveCount(1, { timeout });
  const asked = await allow.elementHandle();
  await asked?.click();
  await asked?.waitForElementState('hidden');
}

/** Before an app that no list has is asked about, the list of packaged apps is waited for to its end: up to 30 s on a PC that has just started. */
const APP_LOOKUP_MS = 45_000;

/** A user-data folder in which the workflow is kept already, as one that the user wrote, and not as one that came from a file (which is never offered). */
function keptAlready(workflow: object = WORKFLOW, settings: object = {}): string {
  const userData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-workflows-'));
  mkdirSync(join(userData, 'workflows'), { recursive: true });
  const record = {
    id: 'wf-000001',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    workflow: { ...workflow, source: 'written' },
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
      ...settings,
    }),
  );
  return userData;
}

/** The settings of a model on this PC that plans and takes tasks. */
const tasks = (url: string) => ({
  ai: {
    agentEnabled: true,
    llmProviders: [{ id: 'e2e', label: 'E2E model', baseUrl: url, model: 'e2e-model' }],
  },
});

/** The notices of Windows are taken by the test instead of being shown: a test cannot press one. */
async function takeNotices(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = [];
    (globalThis as unknown as { __notices: Electron.Notification[] }).__notices = shown;
    Notification.isSupported = () => true;
    Notification.prototype.show = function show(this: Electron.Notification) {
      shown.push(this);
    };
  });
}

const noticesTaken = (app: ElectronApplication): Promise<number> =>
  app.evaluate(() => (globalThis as unknown as { __notices: unknown[] }).__notices.length);

/** A click on the first notice that was taken. */
async function clickNotice(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    (globalThis as unknown as { __notices: Electron.Notification[] }).__notices[0]?.emit('click');
  });
}

/** How often the words stand in the notes. */
const noted = (launched: Launched, words: string): number =>
  notes(launched).split(words).length - 1;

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
      await takeNotices(launched.app);
      const page = await openWorkflows(launched.app);
      // At least half a minute ahead, so that the time is not past when it is saved.
      const due = new Date(Date.now() + 90_000);
      const at = `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`;
      await page.getByRole('button', { name: 'Time: E2E note' }).click();
      await page.getByLabel('Time for E2E note').fill(at);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText(/^Offered every day at/)).toBeVisible();

      await expect.poll(() => noticesTaken(launched.app), { timeout: 150_000 }).toBeGreaterThan(0);
      expect(notes(launched)).toBe('');
      await clickNotice(launched.app);
      await allowStep(launched.app);
      await expect.poll(() => notes(launched)).toContain('Maya');
    } finally {
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('a new file in the folder of a trigger brings the notice of its workflow, and a click on it runs it (LE-08)', async () => {
    const inbox = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-trigger-'));
    const userData = keptAlready();
    writeFileSync(
      join(userData, 'workflow-triggers.json'),
      JSON.stringify({ version: 1, triggers: { 'wf-000001': { kind: 'folder', folder: inbox } } }),
    );
    const launched = await launchApp({ userData });
    try {
      await answerWindows(launched.app);
      await takeNotices(launched.app);
      // The folder is watched a moment after the start, and what its first look finds is no news: a file is put in until the notice comes, each after the folder has been quiet.
      let files = 0;
      await expect
        .poll(
          () => {
            writeFileSync(join(inbox, `report-${(files += 1)}.pdf`), 'x');
            return noticesTaken(launched.app);
          },
          { timeout: 60_000, intervals: [5_000] },
        )
        .toBeGreaterThan(0);
      expect(notes(launched)).toBe('');
      await clickNotice(launched.app);
      await allowStep(launched.app);
      await expect.poll(() => notes(launched)).toContain('Maya');
    } finally {
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
      rmSync(inbox, { recursive: true, force: true });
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

  test('a task that went well is kept as a workflow from its card, and runs (LE-03)', async () => {
    const model = await startModel(({ messages }) =>
      messages.some((message) => message.role === 'tool')
        ? 'Kept.'
        : { tool: 'add_note', args: { text: 'water the plants' } },
    );
    const launched = await launchApp({ settings: { ...SETTINGS, ...tasks(model.url) } });
    try {
      await answerWindows(launched.app);
      const bar = await openAssistant(launched.app);
      const input = bar.getByRole('textbox', { name: 'Ask Beekeeper' });
      // A request that starts with something to do is a task, which the model takes.
      await input.fill('check on the plants and then tell me how it went');
      await input.press('Enter');
      await allowStep(launched.app);
      await bar.getByRole('button', { name: 'Keep as a workflow' }).click();
      const page = await openWorkflows(launched.app);
      const run = page.getByRole('button', { name: /^Run: / });
      await expect(run).toHaveCount(1);
      await run.click();
      await allowStep(launched.app);
      await expect.poll(() => noted(launched, 'water the plants')).toBe(2);
    } finally {
      await launched.close();
      model.close();
    }
  });

  test('Work it out hands a kept workflow to the model as a task, which works out its steps again (LE-04)', async () => {
    const model = await startModel(({ messages }) =>
      messages.some((message) => message.role === 'tool')
        ? 'Done again.'
        : { tool: 'add_note', args: { text: 'worked out for Maya' } },
    );
    const userData = keptAlready(WORKFLOW, tasks(model.url));
    const launched = await launchApp({ userData });
    try {
      await answerWindows(launched.app);
      const page = await openWorkflows(launched.app);
      await page.getByRole('button', { name: 'Work it out: E2E note' }).click();
      await allowStep(launched.app);
      await expect.poll(() => notes(launched)).toContain('worked out for Maya');
      expect(model.asked[0]).toContain('E2E note');
    } finally {
      await launched.close();
      model.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('a step that keeps not working is pointed out on the row of its workflow and when it is edited, and removed there (LE-16, LE-11)', async () => {
    const userData = keptAlready({
      ...WORKFLOW,
      params: [],
      steps: [
        { id: 'note', tool: 'add_note', args: { text: 'before the app' }, maxRisk: 'low' },
        { id: 'open', tool: 'open_app', args: { name: 'zzqxvmissing' }, maxRisk: 'low' },
      ],
    });
    const launched = await launchApp({ userData });
    // Its second step opens an app that is nowhere, which may take the list of apps each time.
    test.setTimeout(180_000);
    try {
      await answerWindows(launched.app);
      const page = await openWorkflows(launched.app);
      const runs = page.getByRole('list', { name: 'Runs of your workflows' });
      for (const round of [1, 2]) {
        await page.getByRole('button', { name: 'Run: E2E note' }).click();
        await allowStep(launched.app);
        await expect.poll(() => noted(launched, 'before the app')).toBe(round);
        await allowStep(launched.app, APP_LOOKUP_MS);
        await expect(runs.getByText(/1 of 2 steps done/)).toHaveCount(round);
      }
      await expect(page.getByText('Step 2 did not work in its last 2 runs.')).toBeVisible();
      // Its second step is removed (LE-11), and what was said of it goes with it.
      await page.getByRole('button', { name: 'Edit: E2E note' }).click();
      await expect(
        page.getByText('Step 2 did not work in its last 2 runs. Change it, or remove it.'),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Remove step 2' }).click();
      await page.getByRole('button', { name: 'Save changes…' }).click();
      await expect(page.getByRole('button', { name: 'Edit: E2E note' })).toBeVisible();
      await expect(page.getByText(/did not work in its last/)).toHaveCount(0);
      await page.getByRole('button', { name: 'Run: E2E note' }).click();
      await allowStep(launched.app);
      await expect.poll(() => noted(launched, 'before the app')).toBe(3);
      await expect(runs.getByText(/1 of 1 steps? done/)).toHaveCount(1);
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

  test('a recording of a program that is opened is kept on a yes in the window of its steps (LE-01)', async () => {
    test.skip(process.platform !== 'win32', 'the windows of programs are told only on Windows');
    test.setTimeout(240_000);
    const launched = await launchApp({ settings: SETTINGS });
    let notepad: ReturnType<typeof spawn> | null = null;
    try {
      await answerWindows(launched.app);
      const page = await openWorkflows(launched.app);
      await page.getByRole('button', { name: 'Record what you do…' }).click();
      await expect(page.getByText(/^Recording what you do\./)).toBeVisible();
      notepad = spawn('notepad.exe');
      await expect(page.getByText(/1 program noticed so far\./)).toBeVisible({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Stop and review…' }).click();
      const kept = page.getByRole('button', { name: /^Run: / });
      const unfound = page.getByText(/^No installed app was found/);
      await expect(kept.or(unfound)).toBeVisible({ timeout: 60_000 });
      test.skip(await unfound.isVisible(), 'no installed app of this PC starts notepad.exe');
      const asked = await launched.app.evaluate(
        () => (globalThis as unknown as { __asked: string[] }).__asked,
      );
      expect(asked.at(-1)).toMatch(/^Save what you did as a workflow\?[\s\S]*Notepad/);
    } finally {
      notepad?.kill();
      await launched.close();
    }
  });

  test('a window of the program of a trigger brings the notice of its workflow, and a click on it runs it (LE-08)', async () => {
    test.skip(process.platform !== 'win32', 'the windows of programs are told only on Windows');
    test.setTimeout(240_000);
    const userData = keptAlready();
    writeFileSync(
      join(userData, 'workflow-triggers.json'),
      JSON.stringify({
        version: 1,
        triggers: { 'wf-000001': { kind: 'program', program: 'powershell.exe' } },
      }),
    );
    const launched = await launchApp({ userData });
    let window: ThrowawayWindow | null = null;
    try {
      await answerWindows(launched.app);
      await takeNotices(launched.app);
      // What the first look at the windows finds is no news: a window is opened again, and again, until one that opened after it brings the notice.
      await expect
        .poll(
          async () => {
            await window?.stop();
            window = await startThrowawayWindow();
            await sleep(8_000);
            return noticesTaken(launched.app);
          },
          { timeout: 180_000, intervals: [1_000] },
        )
        .toBeGreaterThan(0);
      expect(notes(launched)).toBe('');
      await clickNotice(launched.app);
      await allowStep(launched.app);
      await expect.poll(() => notes(launched)).toContain('Maya');
    } finally {
      await (window as ThrowawayWindow | null)?.stop();
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });
});
