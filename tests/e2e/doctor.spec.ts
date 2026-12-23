/**
 * The PC doctor in the real app: Settings > Doctor is off at a fresh install, and once on it shows the figures of this PC and checks it on request (UX-14, DO-01, DO-06), with the helpers
 * of the PC, and its switches for remembering (DO-16) and for the notices (DO-17) are kept in the settings. A complaint becomes a task of the Queen that asks before it looks and gives the
 * model the evidence of this PC (the doctor's done-when), with a model of the test on this machine. Asked to save a report, it writes one into Documents after a yes, and none without one,
 * in read-only mode or in a private session (DO-15).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, launchApp, openAssistant, pageFor, test } from './fixtures';

const ANSWER = 'E2E: the check of the PC was made.';

/**
 * A model on this PC that speaks the OpenAI-compatible streaming protocol: it asks for the tools in `calls` one at a time, the next once it has been told what the one before
 * found, and then answers. `answered` keeps, for each answer, what the tools of its task found.
 */
async function startPlanner(
  calls: readonly string[] = ['check_pc'],
): Promise<{ url: string; told: string[]; answered: string[][]; close: () => void }> {
  const told: string[] = [];
  const answered: string[][] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (part: string) => (body += part));
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(404).end();
        return;
      }
      const { messages } = JSON.parse(body) as {
        messages: Array<{ role: string; content: unknown }>;
      };
      const results = messages.filter((message) => message.role === 'tool');
      told.push(...results.map((message) => String(message.content)));
      const name = calls[results.length];
      if (name === undefined) answered.push(results.map((message) => String(message.content)));
      const choices =
        name !== undefined
          ? [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_${(results.length + 1).toString()}`,
                      type: 'function',
                      function: { name, arguments: '{}' },
                    },
                  ],
                },
                finish_reason: null,
              },
              { index: 0, delta: {}, finish_reason: 'tool_calls' },
            ]
          : [
              { index: 0, delta: { content: ANSWER }, finish_reason: null },
              { index: 0, delta: {}, finish_reason: 'stop' },
            ];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const choice of choices)
        response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port.toString()}/v1`,
    told,
    answered,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

interface Hooks {
  __beekeeper: {
    ctx: {
      openers: { openSettings: (section?: string) => void };
      settings: {
        get: () => {
          doctor: { enabled: boolean; remember: boolean; monitor: boolean; notify: boolean };
        };
        update: (patch: { guardian: Record<string, unknown> }) => void;
      };
    };
  };
}

async function openDoctor(app: ElectronApplication) {
  await app.evaluate(() => {
    (globalThis as unknown as Hooks).__beekeeper.ctx.openers.openSettings('doctor');
  });
  return pageFor(app, 'settings');
}

const doctorSettings = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as Hooks).__beekeeper.ctx.settings.get().doctor);

const setGuardian = (app: ElectronApplication, guardian: Record<string, unknown>) =>
  app.evaluate((_electron, values) => {
    (globalThis as unknown as Hooks).__beekeeper.ctx.settings.update({ guardian: values });
  }, guardian);

/** How many entries Guardian's audit log has, as the Settings window is told. */
const auditEntries = (page: Page) =>
  page.evaluate(async () => {
    const { beekeeper } = window as unknown as {
      beekeeper: { invoke: (channel: string, input: object) => Promise<{ entries: unknown[] }> };
    };
    return (await beekeeper.invoke('guardian:audit', {})).entries.length;
  });

/** The names of the reports that are in a Documents folder. */
const reportsIn = (documents: string): string[] => {
  const folder = join(documents, 'Beekeeper', 'Reports');
  return existsSync(folder) ? readdirSync(folder) : [];
};

/** A button of the question that says `words`: a card that was answered stays for a moment while it animates away. */
const buttonFor = (page: Page, words: string | RegExp, name = 'Allow') =>
  page
    .locator('[data-card-kind="confirm"]')
    .filter({ hasText: words })
    .getByRole('button', { name, exact: true });

const LOOK = /tell the AI model that plans it what it finds/;
const SAVE = 'Save a diagnostic report in your Documents folder';

test.describe('the PC doctor page', () => {
  test('is off at a fresh install, and once on shows the figures of this PC and checks it on request', async () => {
    test.setTimeout(240_000);
    const launched = await launchApp();
    try {
      const page = await openDoctor(launched.app);
      const tasks = page.getByRole('switch', { name: 'Let tasks check this PC' });
      await expect(tasks).not.toBeChecked();
      const health = page.getByRole('heading', { name: 'Health now' });
      await expect(health).toHaveCount(0);

      await tasks.click();
      await expect(health).toBeVisible();
      await expect(page.getByText(/^\d{1,3}% \(.+ of .+\)$/)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/ free of /)).toBeVisible();

      // The check starts Windows PowerShell three times, which takes a while the first time: each helper may take 45 seconds.
      const recorded = await auditEntries(page);
      await page.getByRole('button', { name: 'Check now' }).click();
      await expect(page.getByText(/Checked at /)).toBeVisible({ timeout: 180_000 });
      await expect(page.getByText('Memory in use', { exact: true })).toBeVisible();
      // A virtual PC has no counters of a graphics processor, which is said (DO-02); nothing else may be unread.
      const unread = await page.getByText(/^Could not read: /).allTextContents();
      expect(
        unread.filter(
          (said) =>
            said !== 'Could not read: the graphics processor (it is not available on this PC).',
        ),
      ).toEqual([]);
      // Looking from the page is the user's own doing: nothing is asked and nothing is recorded.
      expect(await auditEntries(page)).toBe(recorded);

      // Never for what runs on this PC: nothing is read, and what was found is gone for good.
      await setGuardian(launched.app, { diagnosticsAccess: 'deny' });
      await expect(page.getByText(/so nothing is read/)).toBeVisible();
      await expect(page.getByText(/Checked at /)).toHaveCount(0);
      await setGuardian(launched.app, { diagnosticsAccess: 'ask' });
      await expect(page.getByText('Processor', { exact: true })).toBeVisible();
      await expect(page.getByText(/Checked at /)).toHaveCount(0);

      await tasks.click();
      await expect(health).toHaveCount(0);
    } finally {
      await launched.close();
    }
  });

  test('keeps the switches for remembering and for the notices, which are off until turned on', async () => {
    const launched = await launchApp({ settings: { doctor: { enabled: true } } });
    try {
      const page = await openDoctor(launched.app);
      const remember = page.getByRole('switch', { name: 'Remember what the doctor finds' });
      const notices = page.getByRole('switch', { name: 'Tell me when something needs attention' });
      await expect(remember).not.toBeChecked();
      await expect(notices).not.toBeChecked();

      await remember.click();
      await notices.click();
      await expect
        .poll(() => doctorSettings(launched.app))
        .toMatchObject({ remember: true, monitor: true, notify: true });
      await expect(page.getByRole('heading', { name: 'What the doctor remembers' })).toBeVisible();
      await expect(page.getByText('Nothing yet', { exact: true })).toBeVisible();
    } finally {
      await launched.close();
    }
  });

  test('takes a complaint about a slow PC as a task, asks before it looks, and gives the model the evidence of this PC', async () => {
    test.setTimeout(240_000);
    const model = await startPlanner();
    const launched = await launchApp({
      settings: {
        doctor: { enabled: true },
        ai: {
          agentEnabled: true,
          llmProviders: [
            { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-planner' },
          ],
        },
      },
    });
    try {
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill('why is my pc slow');
      await input.press('Enter');

      // Guardian asks before the PC is looked at, and says that the model is told what is found.
      const look = buttonFor(page, LOOK);
      await expect(look).toBeVisible({ timeout: 30_000 });
      await look.click();

      await expect(page.getByText(ANSWER).first()).toBeVisible({ timeout: 150_000 });
      const told = model.told.join('\n');
      expect(told).toContain('PC check:');
      expect(told).toContain('Memory in use');

      // Never for what runs on this PC: nothing is asked, and nothing of the PC is read or given to the model.
      await setGuardian(launched.app, { diagnosticsAccess: 'deny' });
      await input.fill('why is my pc slow');
      await input.press('Enter');
      await expect.poll(() => model.answered.length, { timeout: 150_000 }).toBe(2);
      expect(model.answered[1]).toEqual([expect.stringContaining('Not allowed')]);
      await expect(buttonFor(page, LOOK)).toHaveCount(0);
    } finally {
      await launched.close();
      model.close();
    }
  });

  test('saves a diagnostic report of the check in Documents, after a yes to each step (DO-15)', async () => {
    test.setTimeout(300_000);
    const model = await startPlanner(['check_pc', 'save_report']);
    // Where no Documents folder is set up (Linux), the home folder is given for it: the report must not land in that of the PC's user.
    const home = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-home-'));
    const launched = await launchApp({
      env: { HOME: home },
      settings: {
        doctor: { enabled: true },
        ai: {
          agentEnabled: true,
          llmProviders: [
            { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-planner' },
          ],
        },
      },
    });
    let written: string | undefined;
    try {
      const documents = await launched.app.evaluate(({ app }) => app.getPath('documents'));
      const before = reportsIn(documents);
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill('why is my pc slow, and save a report of what you found');
      await input.press('Enter');

      const look = buttonFor(page, LOOK);
      await expect(look).toBeVisible({ timeout: 30_000 });
      await look.click();
      const save = buttonFor(page, SAVE);
      await expect(save).toBeVisible({ timeout: 150_000 });
      await save.click();
      await expect(page.getByText(ANSWER).first()).toBeVisible({ timeout: 60_000 });

      const name = /Saved the report "(Beekeeper report [0-9 -]+(?: \(\d+\))?\.md)"/.exec(
        model.told.join('\n'),
      )?.[1];
      expect(name).toBeDefined();
      // A file that was there before is not this test's: it is neither read as its report nor removed.
      expect(before).not.toContain(name);
      written = join(documents, 'Beekeeper', 'Reports', name ?? '');
      const report = readFileSync(written, 'utf8');
      expect(report).toContain('# Beekeeper diagnostic report');
      expect(report).toContain('Memory in use');
    } finally {
      await launched.close();
      model.close();
      // The report is the test's own: nothing else in the folder is touched. Antivirus may hold a new file for a moment,
      // and Node retries only with `recursive`.
      if (written !== undefined)
        rmSync(written, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('writes no report on a No, in read-only mode or in a private session (DO-15)', async () => {
    // Three checks, each of up to three helpers of 45 seconds on a slow PC.
    test.setTimeout(600_000);
    const model = await startPlanner(['check_pc', 'save_report']);
    const home = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-home-'));
    const launched = await launchApp({
      env: { HOME: home },
      settings: {
        doctor: { enabled: true },
        ai: {
          agentEnabled: true,
          llmProviders: [
            { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-planner' },
          ],
        },
      },
    });
    try {
      // The folder may be the real one of the user (Windows): no report should be made in it, and nothing in it is removed.
      const documents = await launched.app.evaluate(({ app }) => app.getPath('documents'));
      const before = reportsIn(documents);
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      /** Asks for a check and a report and allows the look; `answer` answers the question about the report. Gives what the task was told of the report. */
      const ask = async (answer?: () => Promise<void>) => {
        const done = model.answered.length;
        await input.fill('why is my pc slow, and save a report of what you found');
        await input.press('Enter');
        const look = buttonFor(page, LOOK);
        await expect(look).toBeVisible({ timeout: 30_000 });
        await look.click();
        await answer?.();
        await expect.poll(() => model.answered.length, { timeout: 150_000 }).toBe(done + 1);
        return model.answered[done]?.[1];
      };

      const refused = await ask(async () => {
        const no = buttonFor(page, SAVE, 'Cancel');
        await expect(no).toBeVisible({ timeout: 150_000 });
        await no.click();
      });
      expect(refused).toContain('The user said no');

      await setGuardian(launched.app, { readOnly: true });
      expect(await ask()).toContain('Read-only mode is on');
      await setGuardian(launched.app, { readOnly: false });

      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('button', { name: 'Start a private session' }).click();
      await expect(page.getByRole('button', { name: 'End the private session' })).toBeVisible();
      expect(await ask()).toContain('In a private session nothing is saved');

      expect(reportsIn(documents)).toEqual(before);
    } finally {
      await launched.close();
      model.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
