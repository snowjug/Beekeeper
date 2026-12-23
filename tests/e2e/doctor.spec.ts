/**
 * The PC doctor in the real app: Settings > Doctor is off at a fresh install, and once on it shows the figures of this PC and checks it on request (UX-14, DO-01, DO-06), with the helpers
 * of the PC, and its switches for remembering (DO-16) and for the notices (DO-17) are kept in the settings. A complaint becomes a task of the Queen that asks before it looks and gives the
 * model the evidence of this PC (the doctor's done-when), with a model of the test on this machine. Asked to save a report, it writes one into Documents after a yes (DO-15).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, launchApp, openAssistant, pageFor, test } from './fixtures';

const ANSWER = 'E2E: the check of the PC was made.';

/**
 * A model on this PC that speaks the OpenAI-compatible streaming protocol: it asks for the tools in `calls` one at a time, the next once it has been told what the one before
 * found, and then answers.
 */
async function startPlanner(
  calls: readonly string[] = ['check_pc'],
): Promise<{ url: string; told: string[]; close: () => void }> {
  const told: string[] = [];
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

/** The Allow button of the question that says `words`: a card that was answered stays for a moment while it animates away. */
const allowFor = (page: Page, words: string | RegExp) =>
  page
    .locator('[data-card-kind="confirm"]')
    .filter({ hasText: words })
    .getByRole('button', { name: 'Allow', exact: true });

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

      // The check starts Windows PowerShell three times, which takes a while the first time.
      await page.getByRole('button', { name: 'Check now' }).click();
      await expect(page.getByText(/Checked at /)).toBeVisible({ timeout: 120_000 });
      await expect(page.getByText('Memory in use', { exact: true })).toBeVisible();
      // A virtual PC has no counters of a graphics processor, which is said (DO-02); nothing else may be unread.
      const unread = await page.getByText(/^Could not read: /).allTextContents();
      expect(
        unread.filter(
          (said) =>
            said !== 'Could not read: the graphics processor (it is not available on this PC).',
        ),
      ).toEqual([]);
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
      const look = allowFor(page, /tell the AI model that plans it what it finds/);
      await expect(look).toBeVisible({ timeout: 30_000 });
      await look.click();

      await expect(page.getByText(ANSWER).first()).toBeVisible({ timeout: 150_000 });
      const told = model.told.join('\n');
      expect(told).toContain('PC check:');
      expect(told).toContain('Memory in use');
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
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill('why is my pc slow, and save a report of what you found');
      await input.press('Enter');

      const look = allowFor(page, /tell the AI model that plans it what it finds/);
      await expect(look).toBeVisible({ timeout: 30_000 });
      await look.click();
      const save = allowFor(page, 'Save a diagnostic report in your Documents folder');
      await expect(save).toBeVisible({ timeout: 150_000 });
      await save.click();
      await expect(page.getByText(ANSWER).first()).toBeVisible({ timeout: 60_000 });

      const name = /Saved the report "(Beekeeper report [0-9 -]+(?: \(\d+\))?\.md)"/.exec(
        model.told.join('\n'),
      )?.[1];
      expect(name).toBeDefined();
      written = join(documents, 'Beekeeper', 'Reports', name ?? '');
      const report = readFileSync(written, 'utf8');
      expect(report).toContain('# Beekeeper diagnostic report');
      expect(report).toContain('Memory in use');
    } finally {
      await launched.close();
      model.close();
      // The report is the test's own: nothing else in the folder is touched.
      if (written !== undefined) rmSync(written, { force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
