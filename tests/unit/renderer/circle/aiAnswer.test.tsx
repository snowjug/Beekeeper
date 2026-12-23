import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Bridge } from '@shared/ipc/bridge';
import { SettingsSchema } from '@shared/settings';
import { ControllerContext } from '@renderer/circle/context';
import { CircleController } from '@renderer/circle/controller';
import { AiAnswer } from '@renderer/circle/ResultsSheet';
import { IDLE_AI, useCircleStore } from '@renderer/circle/store';

type Listener = (payload: unknown) => void;

/** A stand-in for the bridge of the overlay: it answers what the start of the controller asks, and lets a test send events. */
function fakeBridge() {
  const listeners = new Map<string, Listener>();
  const bridge = {
    role: 'circle',
    invoke: (channel: string): Promise<unknown> => {
      if (channel === 'settings:get') return Promise.resolve(SettingsSchema.parse({}));
      if (channel === 'app:info') return Promise.resolve({ theme: 'light' });
      return Promise.resolve(null);
    },
    on: (channel: string, listener: Listener) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
  } as unknown as Bridge<'circle'>;
  return {
    bridge,
    send: (event: Record<string, unknown>) => listeners.get('circle:aiChunk')?.(event),
  };
}

afterEach(() => {
  useCircleStore.getState().setAi({ ...IDLE_AI, notice: undefined });
});

const speaker = { speak: () => Promise.resolve(), cancel: () => undefined };

async function started() {
  const made = fakeBridge();
  const controller = new CircleController(made.bridge, speaker, useCircleStore);
  const stop = await controller.start();
  useCircleStore
    .getState()
    .setAi({ status: 'streaming', text: '', streamId: 's1', question: '', notice: '' });
  return { ...made, controller, stop };
}

describe('an answer about the circled region', () => {
  it('keeps what there is of an answer that was cut off, with the word that it was, when it is over', async () => {
    const { send, stop } = await started();
    send({ streamId: 's1', delta: 'The first half of' });
    send({ streamId: 's1', notice: 'The answer was cut off: the model ran out of room.' });
    send({ streamId: 's1', done: true });
    expect(useCircleStore.getState().ai).toMatchObject({
      status: 'done',
      text: 'The first half of',
      notice: 'The answer was cut off: the model ran out of room.',
    });
    stop();
  });

  it('says nothing of a cut off for an answer that is whole, and ignores a word that was meant for another question', async () => {
    const { send, stop } = await started();
    send({ streamId: 's1', delta: 'A cat.' });
    send({ streamId: 'older', notice: 'The answer was cut off: the model ran out of room.' });
    send({ streamId: 's1', done: true });
    expect(useCircleStore.getState().ai).toMatchObject({ status: 'done', text: 'A cat.' });
    expect(useCircleStore.getState().ai.notice).toBe('');
    stop();
  });

  it('does not carry the word of the last answer over to the next question', async () => {
    const { controller, stop } = await started();
    const store = useCircleStore.getState();
    store.setAi({ status: 'done', text: 'The first half of', notice: 'The answer was cut off.' });
    store.setSession({
      id: 'session-1',
      display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
    } as unknown as Parameters<typeof store.setSession>[0]);
    store.setSelection({ x: 10, y: 10, width: 20, height: 20 });
    await controller.askAi('what is this?');
    expect(useCircleStore.getState().ai).toMatchObject({
      status: 'streaming',
      text: '',
      question: 'what is this?',
      notice: '',
    });
    stop();
  });

  it('shows the word beside the answer that it is about', async () => {
    const { controller, stop } = await started();
    render(
      <ControllerContext.Provider value={controller}>
        <AiAnswer
          ai={{
            status: 'done',
            text: 'The first half of',
            streamId: 's1',
            question: '',
            notice: 'The answer was cut off: the model ran out of room.',
          }}
        />
      </ControllerContext.Provider>,
    );
    expect(screen.getByText('The first half of')).toBeInTheDocument();
    // A provider's name in it can be long with nothing to break at, and the sheet is narrow (c-ui 012015 F1).
    expect(screen.getByText(/The answer was cut off/)).toHaveClass('[overflow-wrap:anywhere]');
    stop();
  });

  it('shows no word for an answer that is whole', async () => {
    const { controller, stop } = await started();
    render(
      <ControllerContext.Provider value={controller}>
        <AiAnswer
          ai={{ status: 'done', text: 'A cat.', streamId: 's1', question: '', notice: '' }}
        />
      </ControllerContext.Provider>,
    );
    expect(screen.getByText('A cat.')).toBeInTheDocument();
    expect(screen.queryByText(/cut off/)).toBeNull();
    stop();
  });
});
