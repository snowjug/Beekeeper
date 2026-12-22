/**
 * The Hive and Guardian in the built app, with a model of this test: the Queen hands a part to the Scout Bee and passes its
 * answer to the Worker Bee by its name, and Settings > Hive shows who did what (AG-01, AG-09, AG-10, AG-12, AG-15, AG-16,
 * UX-11); a card number in a note never reaches the model (GU-07); and no page is given the microphone once it is switched
 * off (GU-01).
 */
import { expect, launchApp, openAssistant, pageFor, test } from './fixtures';
import { startModel, type Asked, type Said } from './model';

const SCOUT_SAID = 'The scout saw that it is time for tea.';
const CARD = '4111 1111 1111 1111';

const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : JSON.stringify(content ?? '');

/** What the Queen and her bees each answer, by who is asked and by how many results came back to them. */
function hive({ messages }: Asked): Said {
  const system = textOf(messages[0]?.content);
  const results = messages.filter((message) => message.role === 'tool').length;
  if (system.includes('You are the Scout Bee')) {
    return results === 0 ? { tool: 'get_time' } : SCOUT_SAID;
  }
  if (system.includes('You are the Worker Bee')) {
    return messages.some((message) => textOf(message.content).includes(SCOUT_SAID))
      ? 'The worker was told what the scout saw.'
      : 'The worker was told nothing.';
  }
  if (results === 0) {
    return { tool: 'delegate', args: { bee: 'scout', note: 'Tell what time it is.' } };
  }
  if (results === 1) {
    const note = 'Say what you were told.';
    return { tool: 'delegate', args: { bee: 'worker', note, inputs: ['scout-1'] } };
  }
  return 'Both bees are done.';
}

const tasks = (url: string) => ({
  agentEnabled: true,
  llmProviders: [{ id: 'test', label: 'Test model', baseUrl: url, model: 'test-planner' }],
});

test.describe('The Hive', () => {
  test.setTimeout(120_000);

  test('[AG-01] [AG-09] [AG-10] [AG-12] [AG-15] [AG-16] [UX-11] the Queen hands parts to bees, passes on what one found, and Settings > Hive shows who did what', async () => {
    const model = await startModel(hive);
    const launched = await launchApp({
      settings: { ai: { ...tasks(model.url), agentTeamEnabled: true } },
    });
    try {
      const page = await openAssistant(launched.app);
      const box = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await box.fill('find out what time it is and then tell me what the bees saw');
      await box.press('Enter');
      await expect(page.getByText('Both bees are done.').first()).toBeVisible({ timeout: 60_000 });
      const worker = model.asked.find((body) => body.includes('You are the Worker Bee'));
      expect(worker).toContain(SCOUT_SAID);

      await launched.app.evaluate(() => {
        const hooks = globalThis as unknown as {
          __beekeeper: { ctx: { openers: { openSettings: (section?: string) => void } } };
        };
        hooks.__beekeeper.ctx.openers.openSettings('hive');
      });
      const settings = await pageFor(launched.app, 'settings');
      const cells = settings.getByRole('list', { name: 'Agents of this task' });
      await expect(cells.getByRole('button', { name: /Worker Bee/ })).toBeVisible({
        timeout: 30_000,
      });
      await cells.getByRole('button', { name: /Scout Bee/ }).click();
      await expect(settings.getByRole('list', { name: 'Steps' })).toContainText(/time/i);
      await expect(settings.getByRole('rowheader', { name: 'Scout Bee' })).toBeVisible();
      await expect(settings.getByRole('list', { name: 'Recent tasks' })).toContainText('2 bees');
    } finally {
      await launched.close();
      model.close();
    }
  });
});

test.describe('Thinking', () => {
  test.setTimeout(120_000);

  for (const [agentMode, planner] of [
    ['fast', 'quick-model'],
    ['deliberate', 'careful-model'],
  ] as const) {
    test(`[AI-05] with Thinking set to ${agentMode}, a task is planned by the ${planner}`, async () => {
      const model = await startModel(() => 'All done.');
      const provider = (id: string, tier: string, name: string) => ({
        id,
        label: id,
        baseUrl: model.url,
        model: name,
        tier,
      });
      const launched = await launchApp({
        settings: {
          ai: {
            agentEnabled: true,
            agentMode,
            llmProviders: [
              provider('quick', 'fast', 'quick-model'),
              provider('careful', 'deliberate', 'careful-model'),
            ],
          },
        },
      });
      try {
        const page = await openAssistant(launched.app);
        const box = page.getByRole('textbox', { name: 'Ask Beekeeper' });
        await box.fill('check my battery level and then tell me the time');
        await box.press('Enter');
        await expect(page.getByText('All done.').first()).toBeVisible({ timeout: 60_000 });
        const asked = model.asked.map((body) => (JSON.parse(body) as { model: string }).model);
        expect(asked).toEqual([planner]);
      } finally {
        await launched.close();
        model.close();
      }
    });
  }
});

test.describe('What Guardian keeps from a task and from a page', () => {
  test.setTimeout(120_000);

  test('[GU-07] a card number in a note does not reach the model that reads the notes', async () => {
    const model = await startModel(({ messages }) =>
      messages.some((message) => message.role === 'tool')
        ? 'You have one note.'
        : { tool: 'list_notes' },
    );
    const launched = await launchApp({
      settings: { guardian: { hideSecrets: true }, ai: tasks(model.url) },
    });
    try {
      await launched.app.evaluate((_electron, text) => {
        const hooks = globalThis as unknown as {
          __beekeeper: { services: { notes: { add: (note: string) => void } } };
        };
        hooks.__beekeeper.services.notes.add(text);
      }, `pay the plumber with ${CARD}`);
      const page = await openAssistant(launched.app);
      const box = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      // Not "my notes": what asks about the user's own things is answered on this PC and never given to a model.
      await box.fill('go over the notes that were saved and then tell me how many there are');
      await box.press('Enter');
      await expect(page.getByText('You have one note.').first()).toBeVisible({ timeout: 60_000 });
      const read = model.asked.at(-1) ?? '';
      expect(read).toContain('pay the plumber with');
      expect(model.asked.join('\n')).not.toContain(CARD);
    } finally {
      await launched.close();
      model.close();
    }
  });

  test('[GU-01] no page is given the microphone once it is switched off', async () => {
    const launched = await launchApp({ args: ['--use-fake-device-for-media-stream'] });
    try {
      const asked = async () => {
        const page = await openAssistant(launched.app);
        return page.evaluate(() =>
          navigator.mediaDevices.getUserMedia({ audio: true }).then(
            (stream) => {
              stream.getTracks().forEach((track) => track.stop());
              return 'given';
            },
            (error: Error) => error.name,
          ),
        );
      };
      expect(await asked()).toBe('given');

      await launched.app.evaluate(() => {
        const hooks = globalThis as unknown as {
          __beekeeper: { ctx: { openers: { openSettings: (section?: string) => void } } };
        };
        hooks.__beekeeper.ctx.openers.openSettings('guardian');
      });
      const settings = await pageFor(launched.app, 'settings');
      const allow = settings.getByRole('switch', { name: 'Allow the microphone' });
      await allow.click();
      await expect(allow).not.toBeChecked();
      // A window that was given the microphone is closed and made again: the page that was asked may be gone meanwhile.
      await expect(async () => expect(await asked()).toBe('NotAllowedError')).toPass({
        timeout: 30_000,
      });
    } finally {
      await launched.close();
    }
  });
});
