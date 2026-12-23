import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionConfig } from 'framer-motion';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SUGGESTION_WORDS } from '@shared/hive/extras/suggestWords';
import type { LearnedRefusal } from '@shared/hive/extras/learned';
import { App } from '@renderer/assistant/App';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { useToastStore } from '@renderer/components/Toast';
import { baseHandlers, createBridge, VIEW, voice, type Handler } from './support';

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  },
);

beforeEach(() => {
  act(() => useAssistantStore.getState().reset());
});

const OFFER = { id: 'offer-1', kind: 'preferences' } as const;
const CHIP = "What's the weather?";

/** The whole bar, open and idle, with the three channels of the pointing out answered as `handlers` say. */
async function openBar(handlers: Record<string, Handler> = {}) {
  const fake = createBridge(
    baseHandlers({
      'suggestions:next': () => null,
      'suggestions:shown': () => ({ ok: true }),
      'suggestions:answer': () => ({ ok: true }),
      ...handlers,
    }),
  );
  const controller = new AssistantController(fake.bridge, voice());
  const off = await controller.start();
  act(() => useAssistantStore.getState().noteShown({ listen: false, source: 'hotkey' }));
  render(
    <MotionConfig reducedMotion="always">
      <ControllerContext.Provider value={controller}>
        <App
          levelRef={{ current: 0 }}
          onToggleListening={() => undefined}
          onToggleConversation={() => undefined}
        />
      </ControllerContext.Provider>
    </MotionConfig>,
  );
  return { fake, off };
}

// A ceiling only: on a busy machine the two round trips can take longer than the second that is waited by default.
const card = () =>
  screen.findByRole('region', { name: SUGGESTION_WORDS.region }, { timeout: 10_000 });

describe('the card in the bar that points out that something was noticed about apps (ME-14)', () => {
  it('shows the chips as always, and asks once, when there is nothing to point out', async () => {
    const { fake, off } = await openBar();
    expect(await screen.findByRole('button', { name: CHIP })).toBeInTheDocument();
    await waitFor(() => expect(fake.inputsOf('suggestions:next')).toHaveLength(1));
    expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
    expect(fake.inputsOf('suggestions:shown')).toEqual([]);
    expect(fake.inputsOf('suggestions:answer')).toEqual([]);
    off();
  });

  it('draws the card in place of the chips, with fixed words and no name, once the main process has kept that it was drawn', async () => {
    const { fake, off } = await openBar({ 'suggestions:next': () => OFFER });
    const shown = await card();
    expect(within(shown).getByText(SUGGESTION_WORDS.title)).toBeInTheDocument();
    expect(within(shown).getByText(SUGGESTION_WORDS.detail)).toBeInTheDocument();
    expect(
      within(shown)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['Look at it', 'Not now', 'Not again']);
    expect(screen.queryByRole('button', { name: CHIP })).toBeNull();
    // It was asked for, then said to be drawn, in that order, and the answer to the second is what lets it stay.
    expect(fake.sent().map((call) => call.channel)).toContain('suggestions:next');
    const order = fake
      .sent()
      .map((call) => call.channel)
      .filter((name) => name.startsWith('suggestions:'));
    expect(order).toEqual(['suggestions:next', 'suggestions:shown']);
    expect(fake.inputsOf('suggestions:shown')).toEqual([{ id: 'offer-1' }]);
    off();
  });

  it('is heard by a screen reader in a polite region of its own, takes no focus, and comes before the input in the order of the page', async () => {
    const { off } = await openBar({ 'suggestions:next': () => OFFER });
    const shown = await card();
    await waitFor(() =>
      expect(
        screen.getByText(SUGGESTION_WORDS.announce, { selector: '[aria-live="polite"]' }),
      ).toBeInTheDocument(),
    );
    expect(shown.contains(document.activeElement)).toBe(false);
    const input = screen.getByRole('textbox');
    // The card is before the input: Shift+Tab from the input reaches it.
    expect(shown.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    off();
  });

  it('draws nothing, and leaves the chips, when the main process says that it did not keep that the card was drawn', async () => {
    const { fake, off } = await openBar({
      'suggestions:next': () => OFFER,
      'suggestions:shown': () => ({ ok: false, reason: 'stale' }),
    });
    expect(await screen.findByRole('button', { name: CHIP })).toBeInTheDocument();
    await waitFor(() => expect(fake.inputsOf('suggestions:shown')).toHaveLength(1));
    expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
    off();
  });

  it('shows the chips as always when the main process cannot be asked, or cannot be told', async () => {
    const asked = await openBar({
      'suggestions:next': () => {
        throw new Error('not ready');
      },
    });
    expect(await screen.findByRole('button', { name: CHIP })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
    asked.off();
  });

  it.each([
    ['nothing', undefined, null],
    ['null', null, null],
    ['an object with no id', { kind: 'preferences' }, null],
    ['an id that is no text', { id: 7, kind: 'preferences' }, null],
    ['an offer', OFFER, OFFER],
  ])('reads %s from the main process as what it is', async (_what, answer, expected) => {
    const fake = createBridge(baseHandlers({ 'suggestions:next': () => answer }));
    const controller = new AssistantController(fake.bridge, voice());
    expect(await controller.suggestionOffer()).toEqual(expected);
  });

  it('shows the chips as always when what is answered is no offer', async () => {
    const { fake, off } = await openBar({ 'suggestions:next': () => undefined });
    expect(await screen.findByRole('button', { name: CHIP })).toBeInTheDocument();
    await waitFor(() => expect(fake.inputsOf('suggestions:next')).toHaveLength(1));
    expect(fake.inputsOf('suggestions:shown')).toEqual([]);
    off();
  });

  it.each([
    ['Look at it', 'accept'],
    ['Not now', 'later'],
    ['Not again', 'never'],
  ] as const)(
    'says what %s was, takes the card away and puts the chips back',
    async (label, answer) => {
      const user = userEvent.setup();
      const { fake, off } = await openBar({ 'suggestions:next': () => OFFER });
      const shown = await card();
      await user.click(within(shown).getByRole('button', { name: label }));
      await waitFor(() =>
        expect(fake.inputsOf('suggestions:answer')).toEqual([{ id: 'offer-1', answer }]),
      );
      expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
      expect(await screen.findByRole('button', { name: CHIP })).toBeInTheDocument();
      off();
    },
  );

  it('does not draw the card for a bar that has left the idle view while it was asked: nothing is said to have been drawn', async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, off } = await openBar({
      'suggestions:next': async () => {
        await waiting;
        return OFFER;
      },
    });
    // The user types before the main process has answered: the chips go, and so does the idle view.
    await user.type(screen.getByRole('textbox'), 'hello');
    expect(screen.queryByRole('button', { name: CHIP })).toBeNull();
    release();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fake.inputsOf('suggestions:shown')).toEqual([]);
    expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
    off();
  });

  it('asks nothing when the bar is not idle on its home view: the history is not the place for it', async () => {
    const fake = createBridge(
      baseHandlers({
        'suggestions:next': () => OFFER,
        'suggestions:shown': () => ({ ok: true }),
        'assistant:history': () => ({ entries: [], total: 0 }),
      }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const off = await controller.start();
    act(() => {
      useAssistantStore.getState().noteShown({ listen: false, source: 'hotkey' });
      useAssistantStore.getState().setView('history');
    });
    render(
      <MotionConfig reducedMotion="always">
        <ControllerContext.Provider value={controller}>
          <App
            levelRef={{ current: 0 }}
            onToggleListening={() => undefined}
            onToggleConversation={() => undefined}
          />
        </ControllerContext.Provider>
      </MotionConfig>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(fake.inputsOf('suggestions:next')).toEqual([]);
    off();
  });

  it('takes the card away when a private session begins, leaves the chips, and answers nothing: a card that was drawn before the session is not the user’s to answer in it (c-sec 010246 F2)', async () => {
    const { fake, off } = await openBar({ 'suggestions:next': () => OFFER });
    await card();

    act(() => useAssistantStore.getState().setPrivateSession(true));

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull(),
    );
    expect(await screen.findByRole('button', { name: CHIP })).toBeInTheDocument();
    expect(fake.inputsOf('suggestions:answer')).toEqual([]);
    off();
  });

  it.each(['drawn', 'being kept'] as const)(
    'takes a card that is %s when a private session begins and ends before the screen is drawn (c-cor 170142 F1)',
    async (when) => {
      let release: () => void = () => undefined;
      const kept = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { fake, off } = await openBar({
        'suggestions:next': () => OFFER,
        'suggestions:shown': async () => {
          if (when === 'being kept') await kept;
          return { ok: true };
        },
      });
      if (when === 'drawn') await card();
      else await waitFor(() => expect(fake.inputsOf('suggestions:shown')).toHaveLength(1));

      act(() => {
        fake.emit('guardian:state', { privateSession: true });
        fake.emit('guardian:state', { privateSession: false });
      });
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
      expect(screen.getByRole('button', { name: CHIP })).toBeInTheDocument();
      expect(fake.inputsOf('suggestions:answer')).toEqual([]);
      off();
    },
  );

  it.each(['learn', 'suggestions'] as const)(
    'takes the card away when "%s" is switched off, and answers nothing: the card that was offered is void (c-cor 002123 F1)',
    async (name) => {
      const on = { ...VIEW, memory: { ...VIEW.memory, learn: true, suggestions: true } };
      const { fake, off } = await openBar({
        'settings:get': () => on,
        'suggestions:next': () => OFFER,
      });
      await card();

      fake.emit('settings:changed', { ...on, memory: { ...on.memory, [name]: false } });

      await waitFor(() =>
        expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull(),
      );
      expect(await screen.findByRole('button', { name: CHIP })).toBeInTheDocument();
      expect(fake.inputsOf('suggestions:answer')).toEqual([]);
      off();
    },
  );

  it('takes the card away when Guardian becomes read-only, and answers nothing (c-wire 232821 F1)', async () => {
    const on = { ...VIEW, memory: { ...VIEW.memory, learn: true, suggestions: true } };
    const { fake, off } = await openBar({
      'settings:get': () => on,
      'suggestions:next': () => OFFER,
    });
    await card();

    fake.emit('suggestions:withdrawn', null);

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull(),
    );
    expect(await screen.findByRole('button', { name: CHIP })).toBeInTheDocument();
    expect(fake.inputsOf('suggestions:answer')).toEqual([]);
    off();
  });

  it.each(['learn', 'suggestions'] as const)(
    'takes the card away when "%s" is switched off and on again before the screen is drawn (c-adv 152855 F2, c-ui 152948 F1)',
    async (name) => {
      const on = { ...VIEW, memory: { ...VIEW.memory, learn: true, suggestions: true } };
      const { fake, off } = await openBar({
        'settings:get': () => on,
        'suggestions:next': () => OFFER,
      });
      await card();

      // Both reach the bar before React draws again: the switch is seen to be on, before and after.
      act(() => {
        fake.emit('settings:changed', { ...on, memory: { ...on.memory, [name]: false } });
        fake.emit('settings:changed', on);
      });

      expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
      expect(screen.getByRole('button', { name: CHIP })).toBeInTheDocument();
      expect(fake.inputsOf('suggestions:answer')).toEqual([]);
      off();
    },
  );

  it.each(
    (['learn', 'suggestions'] as const).flatMap(
      (name) =>
        [
          [name, 'drawn between them'],
          [name, 'before the screen is drawn again'],
        ] as const,
    ),
  )(
    'does not draw the card when "%s" is switched off and on again, %s, while the main process keeps that it was drawn (c-adv 123038 F3, c-cor 111938 F2, c-adv 152855 F2)',
    async (name, when) => {
      const on = { ...VIEW, memory: { ...VIEW.memory, learn: true, suggestions: true } };
      let release: () => void = () => undefined;
      const kept = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { fake, off } = await openBar({
        'settings:get': () => on,
        'suggestions:next': () => OFFER,
        'suggestions:shown': async () => {
          await kept;
          return { ok: true };
        },
      });
      await waitFor(() => expect(fake.inputsOf('suggestions:shown')).toHaveLength(1));

      const switchOff = () =>
        fake.emit('settings:changed', { ...on, memory: { ...on.memory, [name]: false } });
      const switchOn = () => fake.emit('settings:changed', on);
      if (when === 'drawn between them') {
        act(switchOff);
        act(switchOn);
      } else {
        act(() => {
          switchOff();
          switchOn();
        });
      }
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
      expect(screen.getByRole('button', { name: CHIP })).toBeInTheDocument();
      off();
    },
  );

  it.each([
    ['Look at it', '{Enter}'],
    ['Not again', ' '],
  ] as const)(
    'gives the input the focus back when the card is answered with "%s" from the keyboard (c-ui 024444 F3)',
    async (label, key) => {
      const user = userEvent.setup();
      const { off } = await openBar({ 'suggestions:next': () => OFFER });
      within(await card())
        .getByRole('button', { name: label })
        .focus();

      await user.keyboard(key);

      await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus());
      expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
      off();
    },
  );

  it('gives the input the focus back when the offer is withdrawn while a button of the card holds it (c-adv 001929 F3)', async () => {
    const { fake, off } = await openBar({ 'suggestions:next': () => OFFER });
    within(await card())
      .getByRole('button', { name: 'Not again' })
      .focus();

    fake.emit('suggestions:withdrawn', null);

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus());
    expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull();
    expect(fake.inputsOf('suggestions:answer')).toEqual([]);
    off();
  });

  it('leaves the focus to an approval card that takes the place of a focused card (c-adv 020049 F2)', async () => {
    // jsdom has no scrolling of an element, which the bar asks of its list of cards.
    Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, value: () => {} });
    const { fake, off } = await openBar({ 'suggestions:next': () => OFFER });
    within(await card())
      .getByRole('button', { name: 'Not again' })
      .focus();

    act(() =>
      fake.emit('guardian:approval', {
        card: {
          id: 'approval',
          kind: 'confirm',
          createdAt: 1,
          confirmId: 'approval-1',
          action: 'agent-action',
          title: 'Send a message',
          confirmLabel: 'Allow',
          danger: false,
        },
      }),
    );

    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: SUGGESTION_WORDS.region })).toBeNull(),
    );
    expect(cancel).toHaveFocus();
    off();
    Reflect.deleteProperty(Element.prototype, 'scrollTo');
  });

  it('asks for nothing while a private session is on, and asks again, once, when it ends', async () => {
    const { fake, off } = await openBar({ 'suggestions:next': () => null });
    await waitFor(() => expect(fake.inputsOf('suggestions:next')).toHaveLength(1));

    act(() => useAssistantStore.getState().setPrivateSession(true));
    await act(async () => {
      await Promise.resolve();
    });
    expect(fake.inputsOf('suggestions:next')).toHaveLength(1);

    act(() => useAssistantStore.getState().setPrivateSession(false));
    await waitFor(() => expect(fake.inputsOf('suggestions:next')).toHaveLength(2));
    off();
  });
});

describe('an answer to the card that could not be kept (c-adv 005826 F3)', () => {
  const toasts = () => useToastStore.getState().toasts;

  beforeEach(() => {
    act(() => useToastStore.getState().clear());
  });

  /** The answer that the main process gives to what the user pressed, which `cause` says how. */
  const failing = (cause: LearnedRefusal | 'rejected'): Handler => {
    return () => {
      if (cause === 'rejected') throw new Error('Main unavailable');
      return { ok: false, reason: cause };
    };
  };

  it.each([
    ['write-failed', SUGGESTION_WORDS.notKept.unsaved],
    ['locked', SUGGESTION_WORDS.notKept.unsaved],
    ['damaged', SUGGESTION_WORDS.notKept.unsaved],
    ['unavailable', SUGGESTION_WORDS.notKept.unsaved],
    ['unknown-outcome', SUGGESTION_WORDS.notKept.unknown],
    ['rejected', SUGGESTION_WORDS.notKept.unknown],
  ] as const)(
    'says so when Not again was not kept (%s): the card may come back, and where it is stopped for good',
    async (cause, words) => {
      const user = userEvent.setup();
      const { off } = await openBar({
        'suggestions:next': () => OFFER,
        'suggestions:answer': failing(cause),
      });
      await user.click(
        within(await card()).getByRole('button', { name: SUGGESTION_WORDS.buttons.never }),
      );
      await waitFor(() => expect(toasts()).toHaveLength(1));
      expect(toasts()[0]).toMatchObject({
        title: SUGGESTION_WORDS.notKept.title,
        message: words,
        tone: 'warning',
        // It stays until it is closed: the user may not be looking when it comes.
        durationMs: 0,
        action: { label: SUGGESTION_WORDS.notKept.action },
      });
      expect(words).toContain('Settings > Memory');
      off();
    },
  );

  it('says so for Not now as well, and it is not said of Look at it, which opens Settings whatever came of the bookkeeping', async () => {
    const user = userEvent.setup();
    const later = await openBar({
      'suggestions:next': () => OFFER,
      'suggestions:answer': failing('write-failed'),
    });
    await user.click(
      within(await card()).getByRole('button', { name: SUGGESTION_WORDS.buttons.later }),
    );
    await waitFor(() => expect(toasts()).toHaveLength(1));
    later.off();

    act(() => useToastStore.getState().clear());
    act(() => useAssistantStore.getState().reset());
    const accept = await openBar({
      'suggestions:next': () => OFFER,
      'suggestions:answer': failing('write-failed'),
    });
    await user.click(
      within(await card()).getByRole('button', { name: SUGGESTION_WORDS.buttons.accept }),
    );
    await waitFor(() => expect(accept.fake.inputsOf('suggestions:answer')).toHaveLength(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(toasts()).toHaveLength(0);
    accept.off();
  });

  it.each(['off', 'stale', 'private', 'read-only', 'not-found'] as const)(
    'says nothing when the answer was refused because %s: the choice has nothing to keep or is not wanted any more',
    async (cause) => {
      const user = userEvent.setup();
      const { fake, off } = await openBar({
        'suggestions:next': () => OFFER,
        'suggestions:answer': failing(cause),
      });
      await user.click(
        within(await card()).getByRole('button', { name: SUGGESTION_WORDS.buttons.never }),
      );
      await waitFor(() => expect(fake.inputsOf('suggestions:answer')).toHaveLength(1));
      await act(async () => {
        await Promise.resolve();
      });
      expect(toasts()).toHaveLength(0);
      off();
    },
  );

  it('says nothing when the answer was kept', async () => {
    const user = userEvent.setup();
    const { fake, off } = await openBar({ 'suggestions:next': () => OFFER });
    await user.click(
      within(await card()).getByRole('button', { name: SUGGESTION_WORDS.buttons.never }),
    );
    await waitFor(() => expect(fake.inputsOf('suggestions:answer')).toHaveLength(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(toasts()).toHaveLength(0);
    off();
  });

  it('opens Settings from the notice, where the suggestions are switched off', async () => {
    const user = userEvent.setup();
    const { fake, off } = await openBar({
      'suggestions:next': () => OFFER,
      'suggestions:answer': failing('write-failed'),
      'window:openSettings': () => undefined,
    });
    await user.click(
      within(await card()).getByRole('button', { name: SUGGESTION_WORDS.buttons.never }),
    );
    await waitFor(() => expect(toasts()).toHaveLength(1));
    act(() => toasts()[0]?.action?.onClick());
    await waitFor(() => expect(fake.inputsOf('window:openSettings')).toHaveLength(1));
    off();
  });
});
