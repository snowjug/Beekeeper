import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LlmProvider } from '@shared/ai/settings';
import { AiSection } from '@renderer/settings/sections/AiSection';
import { hasSeeingToolModel } from '@renderer/settings/lib/agent';
import { describeEngine } from '@renderer/settings/lib/describe';
import {
  clearToasts,
  makeEngine,
  makeView,
  renderWithController,
  startController,
  type StartOptions,
} from './support';

afterEach(clearToasts);

const SEEING: LlmProvider = {
  id: 'ollama',
  label: 'Ollama',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llava',
  tier: 'fast',
  tools: true,
  vision: true,
  price: null,
  enabled: true,
};

type View = Parameters<NonNullable<Parameters<typeof makeView>[0]>>[0];

const withAi =
  (patch: Partial<View['ai']>) =>
  (view: View): void => {
    Object.assign(view.ai, patch);
  };

async function mount(
  configure: (view: View) => void = withAi({ llmProviders: [SEEING] }),
  extra: Omit<StartOptions, 'view'> = {},
) {
  const h = await startController({ view: makeView(configure), ...extra });
  const ui = renderWithController(<AiSection />, h.controller);
  return { h, ...ui };
}

const card = (): HTMLElement => screen.getByRole('group', { name: 'Using the screen' });

describe('Using the screen: when the card is there', () => {
  it('is not shown while there is no model to plan with', async () => {
    const { h } = await mount(withAi({}));
    expect(screen.queryByRole('group', { name: 'Using the screen' })).toBeNull();
    h.stop();
  });

  it('stays, with "Unavailable" and "Try again", while there is no model and its state cannot be read: the engine may be downloaded', async () => {
    const user = userEvent.setup();
    let reads = 0;
    const { h } = await mount(withAi({}), {
      handlers: {
        'drive:status': () => {
          reads += 1;
          if (reads === 1) throw new Error('not there');
          return makeEngine({ state: 'ready', receivedBytes: 5_742_948 });
        },
      },
    });
    // Without its card the failure cannot be read, and an engine that is on the PC cannot be removed.
    const group = within(await screen.findByRole('group', { name: 'Using the screen' }));
    expect(await group.findByText('Unavailable')).toBeInTheDocument();

    await user.click(group.getByRole('button', { name: 'Try again' }));
    expect(await group.findByRole('button', { name: 'Remove' })).toBeInTheDocument();
    expect(group.queryByText('Unavailable')).toBeNull();
    h.stop();
  });

  it.each([
    ['the older one answers first', true],
    ['the later one answers first', false],
  ])(
    'stays with "Unavailable" and "Try again" when two reads of its state are under way and the later one fails: an answer that is older than the last read is not taken (%s)',
    async (_order, olderFirst) => {
      let reads = 0;
      let completeMissing: (status: ReturnType<typeof makeEngine>) => void = () => undefined;
      let failLater: (error: Error) => void = () => undefined;
      const missing = new Promise<ReturnType<typeof makeEngine>>((resolve) => {
        completeMissing = resolve;
      });
      const failed = new Promise<ReturnType<typeof makeEngine>>((_resolve, reject) => {
        failLater = reject;
      });
      const { h } = await mount(withAi({}), {
        handlers: {
          'drive:status': () => {
            reads += 1;
            if (reads === 1) throw new Error('Initial status is unavailable');
            return reads === 2 ? missing : failed;
          },
        },
      });
      const group = within(await screen.findByRole('group', { name: 'Using the screen' }));
      // A double click: the second read is asked before the first has answered.
      const retry = await group.findByRole('button', { name: 'Try again' });
      fireEvent.click(retry);
      fireEvent.click(retry);
      await waitFor(() => expect(reads).toBe(3));

      // The older read answers that nothing is downloaded, and the later one fails.
      const answerOlder = async (): Promise<void> => {
        completeMissing(makeEngine({ state: 'missing' }));
        await missing;
      };
      const failLaterRead = async (): Promise<void> => {
        failLater(new Error('The later status is unavailable'));
        await failed.catch(() => undefined);
      };
      await act(olderFirst ? answerOlder : failLaterRead);
      await act(olderFirst ? failLaterRead : answerOlder);

      expect(await group.findByText('Unavailable')).toBeInTheDocument();
      expect(group.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      h.stop();
    },
  );

  it('does not let a read that failed after a later one answered take back what the later one found', async () => {
    let reads = 0;
    let failEarlier: (error: Error) => void = () => undefined;
    const failed = new Promise<ReturnType<typeof makeEngine>>((_resolve, reject) => {
      failEarlier = reject;
    });
    const { h } = await mount(withAi({}), {
      handlers: {
        'drive:status': () => {
          reads += 1;
          if (reads === 1) throw new Error('Initial status is unavailable');
          return reads === 2 ? failed : makeEngine({ state: 'ready', receivedBytes: 5_742_948 });
        },
      },
    });
    const group = within(await screen.findByRole('group', { name: 'Using the screen' }));
    const retry = await group.findByRole('button', { name: 'Try again' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(reads).toBe(3));
    // The later read found the engine, and then the older one fails: that is no news about the engine.
    expect(await group.findByRole('button', { name: 'Remove' })).toBeInTheDocument();
    await act(async () => {
      failEarlier(new Error('The earlier status is unavailable'));
      await failed.catch(() => undefined);
    });
    expect(group.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
    expect(group.queryByText('Unavailable')).toBeNull();
    h.stop();
  });

  it('keeps the card of an engine that was read when a later read fails: it says that it cannot be read, and offers to try again', async () => {
    let reads = 0;
    const { h } = await mount(withAi({}), {
      handlers: {
        'drive:status': () => {
          reads += 1;
          if (reads === 1) return makeEngine({ state: 'missing' });
          throw new Error('not now');
        },
      },
    });
    // Nothing is downloaded and there is no model: no card, until a read fails.
    await waitFor(() => expect(reads).toBe(1));
    expect(screen.queryByRole('group', { name: 'Using the screen' })).toBeNull();
    await act(async () => {
      await h.controller.refreshDrive();
    });
    const group = within(await screen.findByRole('group', { name: 'Using the screen' }));
    expect(await group.findByText('Unavailable')).toBeInTheDocument();
    h.stop();
  });

  it('is shown once a model was added, off, and says Guardian still decides and where pictures go', async () => {
    const { h } = await mount();
    const group = within(card());
    expect(group.getByRole('switch', { name: 'Let tasks use the screen' })).not.toBeChecked();
    expect(group.getByText(/goes through Guardian/)).toBeInTheDocument();
    expect(group.getByText(/Esc stops everything/)).toBeInTheDocument();
    expect(group.getByText(/Pictures of your screen go to the language model/)).toBeInTheDocument();
    h.stop();
  });

  it('tells which question is asked once and which before each step: the screen once for a task, a click, key press or scroll each time', async () => {
    const { h } = await mount();
    const footer = within(card()).getByText(/goes through Guardian/);
    expect(footer).toHaveTextContent(
      /a task asks you once for the screen and then looks at it for as long as it runs/,
    );
    expect(footer).toHaveTextContent(/asks you before each click, key press or scroll/);
    // A look is not asked about each time: that is what the older words said.
    expect(footer).not.toHaveTextContent(/asks you before each one/);
    h.stop();
  });

  it('names the group where "Keep questions on this PC" is, which is Choosing a model', async () => {
    const { h } = await mount();
    const footer = within(card()).getByText(/Pictures of your screen go to the language model/);
    expect(footer).toHaveTextContent(/“Keep questions on this PC” under Choosing a model/);
    expect(footer).not.toHaveTextContent(/under Language models/);
    h.stop();
  });
});

describe('Let tasks use the screen', () => {
  it('is saved as that setting alone when it is switched on, and again when it is switched off', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    const toggle = within(card()).getByRole('switch', { name: 'Let tasks use the screen' });

    await user.click(toggle);
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { driveEnabled: true } }]),
    );
    expect(toggle).toBeChecked();

    await user.click(toggle);
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')[1]).toEqual({ ai: { driveEnabled: false } });
    h.stop();
  });

  it('says what is missing, one thing at a time, when it is on', async () => {
    const everything = await mount(
      withAi({ llmProviders: [{ ...SEEING, vision: false }], driveEnabled: true }),
    );
    const group = within(card());
    expect(group.getByText(/Tasks are off, so this does nothing yet/)).toBeInTheDocument();
    expect(group.getByText(/The screen engine is not downloaded yet/)).toBeInTheDocument();
    expect(group.getByText(/No model that can use tools and see pictures/)).toBeInTheDocument();
    everything.h.stop();
  });

  it('tells a user whose model can use tools but cannot see pictures what tasks can still do, and does not say that they cannot use the screen (c-docs 100304 F3)', async () => {
    const { h } = await mount(
      withAi({ llmProviders: [{ ...SEEING, vision: false }], driveEnabled: true }),
    );
    const notice = within(card()).getByText(/No model that can use tools and see pictures/);
    expect(notice).toHaveTextContent(/read what a window says and wait for it to change/);
    expect(notice).toHaveTextContent(/cannot look at the screen, or click, type and scroll/);
    expect(notice).toHaveTextContent(/Turn on “Can see pictures” for a model that can use tools/);
    expect(notice).not.toHaveTextContent(/cannot use the screen/);
    h.stop();
  });

  it('says that tasks cannot use the screen when no model can use tools at all, as nothing of it can be done without one', async () => {
    const { h } = await mount(
      withAi({ llmProviders: [{ ...SEEING, tools: false }], driveEnabled: true }),
    );
    const notice = within(card()).getByText(/No model that can use tools and see pictures/);
    expect(notice).toHaveTextContent(/so tasks cannot use the screen/);
    expect(notice).toHaveTextContent(/Turn on “Can use tools” and “Can see pictures”/);
    expect(notice).not.toHaveTextContent(/read what a window says/);
    h.stop();
  });

  it('says nothing is missing when the engine is there, tasks are on and a model can see', async () => {
    const { h } = await mount(
      withAi({ llmProviders: [SEEING], driveEnabled: true, agentEnabled: true }),
      { drive: makeEngine({ state: 'ready', receivedBytes: 5_742_948 }) },
    );
    const group = within(card());
    expect(group.queryByText(/Tasks are off/)).toBeNull();
    expect(group.queryByText(/not downloaded yet/)).toBeNull();
    expect(group.queryByText(/No model that can use tools and see pictures/)).toBeNull();
    h.stop();
  });

  it('says nothing while it is off, whatever is missing', async () => {
    const { h } = await mount(withAi({ llmProviders: [{ ...SEEING, vision: false }] }));
    const group = within(card());
    expect(group.queryByText(/does nothing yet/)).toBeNull();
    expect(group.queryByText(/not downloaded yet/)).toBeNull();
    expect(group.queryByText(/see pictures/)).toBeNull();
    h.stop();
  });
});

describe('Using the screen: when Guardian leaves every step to the user', () => {
  const on =
    (patch: Partial<View['guardian']>, screenOn = true) =>
    (view: View): void => {
      Object.assign(view.ai, { llmProviders: [SEEING], driveEnabled: screenOn });
      Object.assign(view.guardian, patch);
    };

  it('says that tasks will show where to click and what to type, and not do it, at Suggest only', async () => {
    const { h } = await mount(on({ autonomy: 'suggest' }));
    expect(within(card()).getByText(/“Suggest only” is on in Guardian/)).toBeInTheDocument();
    expect(
      within(card()).getByText(/show you where to click and what to type/),
    ).toBeInTheDocument();
    expect(within(card()).getByText(/not click, type or scroll for you/)).toBeInTheDocument();
    h.stop();
  });

  it('says the same, and why, in read-only mode', async () => {
    const { h } = await mount(on({ readOnly: true }));
    expect(within(card()).getByText(/Read-only mode is on in Guardian/)).toBeInTheDocument();
    expect(
      within(card()).getByText(/show you where to click and what to type/),
    ).toBeInTheDocument();
    h.stop();
  });

  it('says nothing of it at the levels where Beekeeper does the steps, nor while the screen is off', async () => {
    for (const autonomy of ['ask', 'ask-risky', 'allow-list'] as const) {
      const { h, unmount } = await mount(on({ autonomy }));
      expect(within(card()).queryByText(/show you where to click/)).toBeNull();
      h.stop();
      unmount();
    }
    const off = await mount(on({ autonomy: 'suggest' }, false));
    expect(within(card()).queryByText(/show you where to click/)).toBeNull();
    off.h.stop();
  });
});

describe('The screen engine', () => {
  it('is offered for download, with what it is, where it comes from and how big it is', async () => {
    const { h } = await mount();
    const group = within(card());
    expect(group.getByText('Not downloaded')).toBeInTheDocument();
    expect(group.getByText(/DeskDive, an open-source program/)).toBeInTheDocument();
    expect(group.getByText(/downloaded once from github.com/)).toBeInTheDocument();
    expect(group.getByText(/About 5\.48 MB/)).toBeInTheDocument();
    expect(group.getByRole('button', { name: 'Download' })).toBeEnabled();
    h.stop();
  });

  it('is downloaded by one request, and the answer to it is shown at once', async () => {
    const user = userEvent.setup();
    const { h } = await mount(undefined, {
      handlers: {
        'drive:install': () => makeEngine({ state: 'downloading', receivedBytes: 1_000_000 }),
      },
    });
    await user.click(within(card()).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(h.inputsOf('drive:install')).toHaveLength(1));
    expect(await within(card()).findByText('Downloading')).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    h.stop();
  });

  it('follows the progress the main process sends, up to ready, and then offers to remove it', async () => {
    const { h } = await mount();
    h.emit(
      'drive:status',
      makeEngine({ state: 'downloading', receivedBytes: 2_871_474, bytesPerSecond: 1_000_000 }),
    );
    expect(await within(card()).findByText('50%')).toBeInTheDocument();
    h.emit('drive:status', makeEngine({ state: 'extracting', receivedBytes: 5_742_948 }));
    expect(await within(card()).findByText('Checking')).toBeInTheDocument();
    h.emit('drive:status', makeEngine({ state: 'ready', receivedBytes: 5_742_948 }));
    expect(await within(card()).findByText('Ready')).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
    expect(within(card()).queryByRole('button', { name: 'Download' })).toBeNull();
    h.stop();
  });

  it('is cancelled by one request while it downloads', async () => {
    const user = userEvent.setup();
    const { h } = await mount(undefined, {
      drive: makeEngine({ state: 'downloading', receivedBytes: 100_000 }),
      handlers: { 'drive:cancel': () => makeEngine() },
    });
    await user.click(await within(card()).findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(h.inputsOf('drive:cancel')).toHaveLength(1));
    expect(await within(card()).findByText('Not downloaded')).toBeInTheDocument();
    h.stop();
  });

  it('is removed after the user says yes, and not before', async () => {
    const user = userEvent.setup();
    const { h } = await mount(undefined, {
      drive: makeEngine({ state: 'ready', receivedBytes: 5_742_948 }),
      handlers: { 'drive:remove': () => makeEngine() },
    });
    await user.click(await within(card()).findByRole('button', { name: 'Remove' }));
    expect(h.inputsOf('drive:remove')).toHaveLength(0);
    await user.click(within(card()).getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(h.inputsOf('drive:remove')).toHaveLength(1));
    expect(await within(card()).findByText('Not downloaded')).toBeInTheDocument();
    h.stop();
  });

  it('says in the words of the main process why it could not be installed, and offers to try again', async () => {
    const { h } = await mount(undefined, {
      drive: makeEngine({
        state: 'error',
        message: 'The program in the download did not match its checksum, so it was discarded.',
      }),
    });
    const group = within(card());
    expect(await group.findByText('Not ready')).toBeInTheDocument();
    expect(group.getByText(/did not match its checksum/)).toBeInTheDocument();
    expect(group.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    h.stop();
  });

  it('says so when a request is refused: the sentence of the main process, or its own when there is none', async () => {
    const user = userEvent.setup();
    const answers = [
      "Error invoking remote method 'drive:install': Error: Beekeeper cannot reach the download server.",
      '',
    ];
    const { h } = await mount(undefined, {
      handlers: {
        'drive:install': () => {
          throw new Error(answers.shift());
        },
      },
    });
    const group = within(card());
    await user.click(group.getByRole('button', { name: 'Download' }));
    expect(
      await group.findByText('Beekeeper cannot reach the download server.'),
    ).toBeInTheDocument();
    await user.click(group.getByRole('button', { name: 'Download' }));
    expect(
      await group.findByText('The download could not be started. Try again in a moment.'),
    ).toBeInTheDocument();
    expect(group.queryByText(/cannot reach the download server/)).toBeNull();
    h.stop();
  });

  it('offers to try again when its state cannot be read', async () => {
    const { h } = await mount(undefined, {
      handlers: {
        'drive:status': () => {
          throw new Error('not there');
        },
      },
    });
    const group = within(card());
    expect(await group.findByText('Unavailable')).toBeInTheDocument();
    expect(group.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    h.stop();
  });

  it('is replaced by a notice on a PC it is not pinned for', async () => {
    const { h } = await mount(undefined, {
      drive: makeEngine({ supported: false, totalBytes: 0 }),
    });
    const group = within(card());
    expect(await group.findByText(/not available for this PC/)).toBeInTheDocument();
    expect(group.queryByRole('button', { name: 'Download' })).toBeNull();
    expect(group.queryByText(/not downloaded yet/)).toBeNull();
    h.stop();
  });
});

describe('what the card says of the engine, and of the models', () => {
  it('describes every state with the actions that fit it', () => {
    expect(describeEngine(makeEngine())).toMatchObject({
      phase: 'missing',
      primary: 'download',
      canCancel: false,
      canRemove: false,
    });
    expect(describeEngine(makeEngine({ state: 'downloading', receivedBytes: 1000 }))).toMatchObject(
      { phase: 'downloading', downloading: true, canCancel: true, primary: null },
    );
    expect(describeEngine(makeEngine({ state: 'extracting' }))).toMatchObject({
      phase: 'finishing',
      fraction: 1,
      canCancel: false,
    });
    expect(describeEngine(makeEngine({ state: 'ready' }))).toMatchObject({
      phase: 'ready',
      canRemove: true,
      primary: null,
    });
    expect(describeEngine(makeEngine({ state: 'error', message: 'No.' }))).toMatchObject({
      phase: 'error',
      error: 'No.',
      primary: 'retry',
      canRemove: true,
    });
  });

  it('needs one model that can use tools and see pictures: not two models that each can do one', () => {
    const ai = (patch: Partial<Parameters<typeof hasSeeingToolModel>[0]>) => ({
      useAzureOpenAi: false,
      azureVision: false,
      llmProviders: [] as LlmProvider[],
      ...patch,
    });
    expect(hasSeeingToolModel(ai({ llmProviders: [SEEING] }))).toBe(true);
    expect(hasSeeingToolModel(ai({ llmProviders: [{ ...SEEING, enabled: false }] }))).toBe(false);
    expect(
      hasSeeingToolModel(
        ai({
          llmProviders: [
            { ...SEEING, vision: false },
            { ...SEEING, id: 'b', tools: false },
          ],
        }),
      ),
    ).toBe(false);
    expect(hasSeeingToolModel(ai({ useAzureOpenAi: true, azureVision: true }))).toBe(true);
    expect(hasSeeingToolModel(ai({ useAzureOpenAi: true }))).toBe(false);
    expect(hasSeeingToolModel(ai({ azureVision: true }))).toBe(false);
  });
});
