import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildBoxApps, type BoxApps } from '../windows/tools2/boxApp';
import { expect, launchApp, openAssistant, test, type Launched } from './fixtures';
import { startModel } from './model';

/**
 * Has the program `bkverifyfrom` copy the words of `source`, again and again until the clipboard history keeps them. The history begins where the clipboard stands at its first look, which can come late on a
 * busy machine (the module of the clipboard loads then, while the program starts): a copy made before it is taken for what was there.
 */
async function copiedIntoHistory(launched: Launched, apps: BoxApps, source: string, words: string) {
  const keptFrom = () =>
    launched.app.evaluate(() => {
      const hooks = (
        globalThis as unknown as {
          __beekeeper: {
            services: {
              tools?: {
                clipboard?: {
                  metadata(): { ok: boolean; value?: Array<{ app: string | null }> };
                };
              };
            };
          };
        }
      ).__beekeeper;
      const kept = hooks.services.tools?.clipboard?.metadata();
      return kept?.ok === true ? (kept.value ?? []).map((item) => item.app ?? '') : [];
    });
  await expect(async () => {
    await apps.stopAll();
    rmSync(`${source}.shown`, { force: true });
    apps.start('bkverifyfrom', 'beekeeper e2e copy', 'copy', source);
    await expect.poll(() => existsSync(`${source}.shown`), { timeout: 15_000 }).toBe(true);
    await expect
      .poll(() => launched.app.evaluate(({ clipboard }) => clipboard.readText()), {
        timeout: 10_000,
      })
      .toBe(words);
    // It looks every 750 milliseconds, and keeps a copy only while its program is there to be told.
    await sleep(2500);
    await apps.stopAll();
    expect(await keptFrom()).toContainEqual(expect.stringContaining('bkverifyfrom'));
  }).toPass({ timeout: 45_000 });
}

/** How the window of a box app stands, as the app last wrote it down. */
function standing(file: string) {
  const [state = '', left, top, width, height] = existsSync(`${file}.window`)
    ? readFileSync(`${file}.window`, 'utf8').split(' ')
    : [];
  return {
    state,
    left: Number(left),
    top: Number(top),
    width: Number(width),
    height: Number(height),
  };
}

test.describe('assistant bar', () => {
  test('opens, answers "what time is it" and "calculate 15% of 2400"', async ({ launched }) => {
    const page = await openAssistant(launched.app);
    const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
    await expect(input).toBeFocused();

    await input.fill('what time is it');
    await input.press('Enter');
    await expect(page.locator('[data-card-kind="time"]')).toBeVisible();

    await input.fill('calculate 15% of 2400');
    await input.press('Enter');
    const calc = page.locator('[data-card-kind="calc"]');
    await expect(calc).toBeVisible();
    await expect(calc).toContainText('360');
  });

  test('[TO-05] translates what was copied with a model on this PC, and changes the clipboard only on Copy', async () => {
    const copied = 'The meeting is moved to Friday. Please tell the team.';
    const answer = 'बैठक शुक्रवार को होगी। कृपया टीम को बताएँ।';
    // A language-model server on this PC, as Ollama is one: it keeps what it was asked and answers with one translation.
    const asked: Array<{ messages: Array<{ role: string; content: string }>; tools?: unknown }> =
      [];
    const server = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (part: string) => (body += part));
      request.on('end', () => {
        asked.push(JSON.parse(body) as (typeof asked)[number]);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const choice of [
          { index: 0, delta: { content: answer } },
          { index: 0, delta: {}, finish_reason: 'stop' },
        ]) {
          response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
        }
        response.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const provider = { id: 'e2e', label: 'E2E model', model: 'e2e-model' };
    const launched = await launchApp({
      settings: {
        tools: { clipboardAi: true },
        ai: { llmProviders: [{ ...provider, baseUrl: `http://127.0.0.1:${port}/v1` }] },
      },
    });
    const clipboardText = () => launched.app.evaluate(({ clipboard }) => clipboard.readText());
    try {
      await launched.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), copied);
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill('translate my clipboard into Hindi');
      await input.press('Enter');
      const card = page.getByRole('region', { name: 'Translated into Hindi' });
      await expect(card).toContainText(answer);
      await expect(card).toContainText('on this PC');
      expect(await clipboardText()).toBe(copied);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.tools).toBeUndefined();
      expect(asked[0]?.messages.at(-1)).toEqual({
        role: 'user',
        content: JSON.stringify({ text: copied }),
      });
      await card.getByRole('button', { name: 'Copy' }).click();
      await expect.poll(clipboardText).toBe(answer);
    } finally {
      await launched.close();
      server.close();
    }
  });

  // Wiring on Windows: what another program copies is kept by the history and put back from the bar, over the adapters that the app makes.
  test('[TO-04] keeps what another program copies, and puts it back from the bar', async () => {
    test.skip(process.platform !== 'win32', 'The program that copies is compiled by Windows.');
    test.setTimeout(150_000);
    const words = 'beekeeper e2e words that another program copied';
    const apps = buildBoxApps(['bkverifyfrom']);
    const source = apps.file('copy.txt');
    writeFileSync(source, words, 'utf8');
    const launched = await launchApp({ settings: { tools: { clipboardHistory: true } } });
    const clipboardText = () => launched.app.evaluate(({ clipboard }) => clipboard.readText());
    try {
      // The history begins where the clipboard stands when it is first looked at, a moment after the start.
      await sleep(3000);
      await copiedIntoHistory(launched, apps, source, words);
      await launched.app.evaluate(({ clipboard }) => clipboard.writeText('beekeeper e2e own copy'));
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill('show my clipboard history');
      await input.press('Enter');
      const list = page.locator('[data-card-kind="text"]').filter({ hasText: words });
      await expect(list).toContainText('bkverifyfrom');
      await expect(list).not.toContainText('beekeeper e2e own copy');
      await input.fill('copy number 1 again');
      await input.press('Enter');
      await expect.poll(clipboardText).toBe(words);
    } finally {
      await launched.close();
      await apps.dispose();
    }
  });

  test('[TO-18] pastes what was copied into a program that is named, after the yes in the bar', async () => {
    test.skip(
      process.platform !== 'win32',
      'The program that is pasted into is compiled by Windows.',
    );
    const words = 'beekeeper e2e words to paste';
    const apps = buildBoxApps(['bkverifyto']);
    const pasted = apps.file('pasted.txt');
    const launched = await launchApp({ settings: { tools: { transfer: true } } });
    try {
      await launched.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), words);
      apps.start('bkverifyto', 'beekeeper e2e paste', 'paste', pasted);
      await expect.poll(() => existsSync(`${pasted}.shown`), { timeout: 30_000 }).toBe(true);
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill('paste what I copied into bkverifyto');
      await input.press('Enter');
      const question = page.locator('[data-card-kind="confirm"]');
      await expect(question).toContainText('Paste into bkverifyto?');
      await question.getByRole('button', { name: 'Paste' }).click();
      // The card, not the line that is read aloud, which says the same words.
      const card = page.locator('[data-card-kind="status"]');
      const refused = card.getByText('I could not bring bkverifyto to the front', { exact: true });
      await expect(card.getByText('Sent to bkverifyto', { exact: true }).or(refused)).toBeVisible();
      // Windows may not let the bar bring a window forward when a test, not a person, pressed the button.
      test.skip(await refused.isVisible(), 'Windows did not bring the window forward.');
      // What did not arrive is told with what the window noted, so that a failure says why.
      await expect
        .poll(() => {
          const got = existsSync(pasted) ? readFileSync(pasted, 'utf8') : '';
          return got === words ? got : `${JSON.stringify(got)}\n${apps.said(pasted)}`;
        })
        .toBe(words);
    } finally {
      await launched.close();
      await apps.dispose();
    }
  });

  // Wiring of the tools of the Queen for what was copied: a task lists, rewrites with a model on this PC and pastes, each step through the real gate, and the model that plans is never told a word of it.
  test('[TO-04] [TO-05] [TO-18] a task rewrites what another program copied and pastes it, without being told a word of it', async () => {
    test.skip(
      process.platform !== 'win32',
      'The programs that copy and are pasted into are compiled by Windows.',
    );
    test.setTimeout(150_000);
    const words = 'beekeeper e2e words that a task must not be told';
    const rewritten = 'Beekeeper e2e words, rewritten for a task.';
    const apps = buildBoxApps(['bkverifyfrom', 'bkverifyto']);
    const source = apps.file('copy.txt');
    const pasted = apps.file('pasted.txt');
    writeFileSync(source, words, 'utf8');
    const model = await startModel((asked) => {
      // The rewrite is asked of the same model, with no tools: it must have been given the other program's words.
      if (!('tools' in asked)) {
        return JSON.stringify(asked.messages).includes(words) ? rewritten : 'the wrong source';
      }
      const results = asked.messages.filter((message) => message.role === 'tool').length;
      if (results === 0) return { tool: 'list_clipboard_history' };
      if (results === 1) {
        return { tool: 'rewrite_clipboard', args: { action: 'proofread', item: 1 } };
      }
      if (results === 2) return { tool: 'paste_clipboard', args: { app: 'bkverifyto' } };
      return 'All done.';
    });
    const launched = await launchApp({
      settings: {
        tools: { clipboardHistory: true, clipboardAi: true, transfer: true },
        guardian: { clipboardAccess: 'allow' },
        ai: {
          agentEnabled: true,
          llmProviders: [{ id: 'e2e', label: 'E2E model', baseUrl: model.url, model: 'e2e-model' }],
        },
      },
    });
    const clipboardText = () => launched.app.evaluate(({ clipboard }) => clipboard.readText());
    try {
      await sleep(3000);
      await copiedIntoHistory(launched, apps, source, words);
      await launched.app.evaluate(({ clipboard }) => clipboard.writeText('beekeeper e2e own copy'));
      apps.start('bkverifyto', 'beekeeper e2e paste', 'paste', pasted);
      await expect.poll(() => existsSync(`${pasted}.shown`), { timeout: 30_000 }).toBe(true);
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill('take my last copy, fix its grammar and hand it to the box program');
      await input.press('Enter');
      const allow = async (question: RegExp): Promise<void> => {
        await expect(page.getByText(question).first()).toBeVisible({ timeout: 30_000 });
        const button = page.getByRole('button', { name: 'Allow', exact: true });
        await expect(button).toHaveCount(1);
        const asked = await button.elementHandle();
        await asked?.click();
        await asked?.waitForElementState('hidden');
      };
      await allow(/with a model on this PC and put the result on your clipboard/);
      await expect(
        page.getByText(/Paste what is on your clipboard into bkverifyto/).first(),
      ).toBeVisible({
        timeout: 30_000,
      });
      await expect.poll(clipboardText).toBe(rewritten);
      await allow(/Paste what is on your clipboard into bkverifyto/);
      await expect(page.getByText('All done.').first()).toBeVisible({ timeout: 60_000 });
      for (const body of model.asked.filter((asked) => asked.includes('"tools"'))) {
        expect(body).not.toContain('must not be told');
      }
      // Windows may not let the bar bring a window forward when a test, not a person, pressed the button.
      test.skip(
        model.asked.some((body) => body.includes('I could not bring bkverifyto to the front')),
        'Windows did not bring the window forward.',
      );
      await expect
        .poll(() => {
          const got = existsSync(pasted) ? readFileSync(pasted, 'utf8') : '';
          return got === rewritten ? got : `${JSON.stringify(got)}\n${apps.said(pasted)}`;
        })
        .toBe(rewritten);
    } finally {
      await launched.close();
      model.close();
      await apps.dispose();
    }
  });

  test('[TO-10] [TO-16] puts the window of a named program on the left half and back, and keeps it away while focus is on', async () => {
    test.skip(process.platform !== 'win32', 'The program that is arranged is compiled by Windows.');
    const apps = buildBoxApps(['bkverifyfrom']);
    const box = apps.file('window.txt');
    const second = apps.file('second.txt');
    writeFileSync(box, '', 'utf8');
    writeFileSync(second, '', 'utf8');
    const launched = await launchApp({
      settings: { tools: { windows: true, focus: true, focusApps: ['bkverifyfrom'] } },
    });
    const where = (file = box) => standing(file);
    const ask = async (text: string) => {
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill(text);
      await input.press('Enter');
      return page;
    };
    try {
      apps.start('bkverifyfrom', 'beekeeper e2e window', 'paste', box);
      await expect.poll(() => existsSync(`${box}.shown`), { timeout: 30_000 }).toBe(true);
      const before = where();
      // The monitor that the window is on, which is not the primary one everywhere.
      const area = await launched.app.evaluate(
        ({ screen }, at) => screen.getDisplayNearestPoint(at).workArea,
        {
          x: Math.round(before.left + before.width / 2),
          y: Math.round(before.top + before.height / 2),
        },
      );
      await ask('snap bkverifyfrom to the left');
      // The frame that is seen lands on the half: around it a window of Windows has a border that is not seen.
      await expect
        .poll(() => {
          const { left, width } = where();
          return Math.abs(left - area.x) <= 16 && Math.abs(width - area.width / 2) <= 24;
        })
        .toBe(true);
      await ask('put my windows back');
      await expect
        .poll(() => {
          const { state, left, width } = where();
          return (
            state === 'Normal' &&
            Math.abs(left - before.left) <= 2 &&
            Math.abs(width - before.width) <= 2
          );
        })
        .toBe(true);
      await ask('start focus mode');
      await expect.poll(() => where().state).toBe('Minimized');
      const page = await ask('end focus');
      await expect(
        page.locator('[data-card-kind="status"]').getByText(/^Focus ended/),
      ).toBeVisible();
      // Beekeeper does not bring windows back: it stays where focus put it, and a window of the program that opens now is left alone.
      expect(where().state).toBe('Minimized');
      apps.start('bkverifyfrom', 'beekeeper e2e second window', 'paste', second);
      await expect.poll(() => existsSync(`${second}.shown`), { timeout: 30_000 }).toBe(true);
      // While it was on, focus looked every two seconds.
      await sleep(5000);
      expect(where(second).state).toBe('Normal');
    } finally {
      await launched.close();
      await apps.dispose();
    }
  });

  // Wiring on Windows: a workspace opens a program by its shortcut in the Start menu and puts its window in its place, and saving names a window as the Start menu does.
  test('[TO-11] starts a workspace from the Start menu, puts its window in its place, and saves it by that name', async () => {
    test.skip(
      process.platform !== 'win32',
      'The program that the workspace opens is compiled by Windows.',
    );
    const apps = buildBoxApps(['bkverifyws']);
    const box = apps.file('workspace.txt');
    writeFileSync(box, '', 'utf8');
    // A Start menu of our own, so that the real one is not touched: the app reads the one of the user from %APPDATA%.
    const appData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-appdata-'));
    const programs = join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    mkdirSync(programs, { recursive: true });
    const link = join(programs, 'Beekeeper Verify.lnk');
    apps.shortcut(link, 'bkverifyws', 'beekeeper e2e workspace', 'paste', box);
    const userData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-'));
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({
        onboarding: { completed: true },
        voice: { ttsEnabled: false, earcons: false },
        tools: { workspaces: true, windows: true },
      }),
    );
    writeFileSync(
      join(userData, 'workspaces.json'),
      JSON.stringify({
        version: 1,
        workspaces: [
          {
            id: '5a1e7a3c-2f4b-4c1d-8e9a-6b7c8d9e0f1a',
            name: 'verify',
            items: [{ kind: 'app', app: 'Beekeeper Verify', slot: 'left' }],
          },
        ],
      }),
    );
    const launched = await launchApp({ userData, env: { APPDATA: appData } });
    const ask = async (text: string) => {
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await input.fill(text);
      await input.press('Enter');
      return page;
    };
    try {
      const page = await ask('start my verify workspace');
      const question = page.locator('[data-card-kind="confirm"]');
      await expect(question).toContainText('Start the verify workspace?');
      await question.getByRole('button', { name: 'Start it' }).click();
      const card = page.locator('[data-card-kind="status"]');
      await expect(card.getByText('Opened the verify workspace', { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect.poll(() => existsSync(`${box}.shown`), { timeout: 30_000 }).toBe(true);
      const at = standing(box);
      const area = await launched.app.evaluate(
        ({ screen }, point) => screen.getDisplayNearestPoint(point).workArea,
        { x: Math.round(at.left + at.width / 2), y: Math.round(at.top + at.height / 2) },
      );
      await expect
        .poll(() => {
          const { left, width } = standing(box);
          return Math.abs(left - area.x) <= 16 && Math.abs(width - area.width / 2) <= 24;
        })
        .toBe(true);
      // Back to where it opened, with the width that the box app gives its window.
      await ask('put my windows back');
      await expect
        .poll(() => {
          const { state, width } = standing(box);
          return state === 'Normal' && Math.abs(width - 480) <= 2;
        })
        .toBe(true);
      const saved = await ask('save my windows as captured');
      await expect(
        saved
          .locator('[data-card-kind="status"]')
          .filter({ hasText: 'Saved the captured workspace' }),
      ).toContainText('Beekeeper Verify');
    } finally {
      await launched.close();
      apps.stopOpened(box);
      await apps.dispose();
      rmSync(appData, { recursive: true, force: true });
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('[UX-15] the History says how the task of a saved request went, and can show the tasks alone', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-'));
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({
        onboarding: { completed: true },
        voice: { ttsEnabled: false, earcons: false },
      }),
    );
    const at = Date.now() - 60_000;
    const asked = 'first check the battery, then set the volume to 30';
    writeFileSync(
      join(userData, 'history.json'),
      JSON.stringify({
        version: 1,
        entries: [
          {
            id: 'task',
            at,
            text: asked,
            source: 'text',
            commandId: null,
            summary: 'Started a task',
            task: { state: 'done', steps: 2 },
          },
          {
            id: 'time',
            at: at - 1,
            text: 'what time is it',
            source: 'text',
            commandId: 'time',
            summary: 'It is nine',
          },
        ],
      }),
    );
    const launched = await launchApp({ userData });
    try {
      const page = await openAssistant(launched.app);
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('button', { name: 'History', exact: true }).click();
      const history = page.getByRole('region', { name: 'History' });
      await expect(history.getByText('Task done in 2 steps')).toBeVisible();
      await expect(history.getByText('what time is it')).toBeVisible();
      await history.getByRole('button', { name: 'Tasks', exact: true }).click();
      await expect(history.getByText('what time is it')).toBeHidden();
      await expect(history.getByText(asked)).toBeVisible();
    } finally {
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });
});
