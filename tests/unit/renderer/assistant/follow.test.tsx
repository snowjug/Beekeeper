import { act, render, screen, waitFor } from '@testing-library/react';
import { MotionConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfirmCard, StatusCard, TaskCard } from '@shared/cards';
import { App } from '@renderer/assistant/App';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice } from './support';

/** The cards of the bar need to measure themselves, which jsdom cannot do. */
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  },
);

const scrolls = vi.fn<(options: ScrollToOptions) => void>();

const store = () => useAssistantStore.getState();

const note = (index: number): StatusCard => ({
  kind: 'status',
  id: `note-${index}`,
  createdAt: index,
  tone: 'neutral',
  icon: 'info',
  title: `Note ${index}`,
});

/** The bar, shown, with `count` cards on it that were there before it was drawn. */
async function openBar(count: number): Promise<() => void> {
  const fake = createBridge(baseHandlers());
  const controller = new AssistantController(fake.bridge, voice());
  const off = await controller.start();
  act(() => {
    store().noteShown({ listen: false, source: 'hotkey' });
    store().addCards(Array.from({ length: count }, (_, index) => note(index + 1)));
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
  return off;
}

beforeEach(() => {
  scrolls.mockReset();
  // jsdom has no scrolling of an element: what the bar asks of one is what a test sees.
  Object.defineProperty(Element.prototype, 'scrollTo', {
    configurable: true,
    writable: true,
    value: scrolls,
  });
  act(() => store().reset());
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollTo');
});

// c-ui 105205 F1: the bar followed the count of its cards, and the count stops at the cap of twelve, where a new card takes the place
// of the oldest: the longer replies that came after were left below the fold.
describe('the bar that follows its newest card', () => {
  it('goes to a card that is added to a list that is not full', async () => {
    const off = await openBar(3);
    expect(scrolls).not.toHaveBeenCalled();

    act(() => store().addCards([note(4)]));

    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    off();
  });

  it('goes to a card that is added to a list that is full, which takes the place of the oldest and leaves the count where it was', async () => {
    const off = await openBar(12);
    expect(scrolls).not.toHaveBeenCalled();

    act(() => store().addCards([note(13)]));

    expect(store().cards).toHaveLength(12);
    expect(store().cards.at(-1)?.id).toBe('note-13');
    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    off();
  });

  it('does not move for a card that changes where it is: the newest is the same one', async () => {
    const off = await openBar(12);

    act(() =>
      store().replaceCard((card) => card.id === 'note-12', { ...note(12), title: 'Changed' }),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));

    expect(scrolls).not.toHaveBeenCalled();
    off();
  });
});

// c-ui 181848 F1: a card that is taller than the bar was followed to its top, and the control that the card had just taken the focus for
// (the answer field of a question of a task, the Cancel of a permission) was left below the fold: the user typed where nothing could be seen.
// jsdom has no layout, so each test says where the cards and the control are. The same cases were run in installed Chrome, on the real layout.
describe('the bar that follows its newest card keeps the control that has the focus in view', () => {
  const VIEW = 400;
  const PADDING = 12;

  interface Box {
    top: number;
    height: number;
    /** What the box is measured from: the bar's own scroller, or a card in it (the offset parent). */
    parent: Element | null;
  }
  const boxes = new Map<Element, Box>();
  const original = new Map<string, PropertyDescriptor | undefined>();
  const PROTOTYPES: ReadonlyArray<readonly [string, object]> = [
    ['offsetTop', HTMLElement.prototype],
    ['offsetHeight', HTMLElement.prototype],
    ['offsetParent', HTMLElement.prototype],
    ['clientHeight', Element.prototype],
  ];

  beforeEach(() => {
    boxes.clear();
    for (const [name, prototype] of PROTOTYPES) {
      original.set(name, Object.getOwnPropertyDescriptor(prototype, name));
    }
    const read = <K extends keyof Box>(element: Element, key: K, fallback: Box[K]): Box[K] =>
      boxes.get(element)?.[key] ?? fallback;
    Object.defineProperties(HTMLElement.prototype, {
      offsetTop: {
        configurable: true,
        get(this: HTMLElement) {
          return read(this, 'top', 0);
        },
      },
      offsetHeight: {
        configurable: true,
        get(this: HTMLElement) {
          return read(this, 'height', 0);
        },
      },
      offsetParent: {
        configurable: true,
        get(this: HTMLElement) {
          return read(this, 'parent', null);
        },
      },
    });
    Object.defineProperty(Element.prototype, 'clientHeight', {
      configurable: true,
      get(this: Element) {
        return this.classList.contains('overflow-y-auto') ? VIEW : 0;
      },
    });
  });

  afterEach(() => {
    for (const [name, prototype] of PROTOTYPES) {
      const descriptor = original.get(name);
      if (descriptor) Object.defineProperty(prototype, name, descriptor);
      else Reflect.deleteProperty(prototype, name);
    }
  });

  const scroller = (): HTMLElement => {
    const element = document.querySelector<HTMLElement>('.overflow-y-auto');
    if (!element) throw new Error('the bar has no scroller');
    return element;
  };
  const cardsOnShow = (): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-card-kind]'));
  /** Where `element` is, measured from `parent` (the scroller unless a card is named). */
  const place = (element: Element, top: number, height: number, parent: Element = scroller()) =>
    boxes.set(element, { top, height, parent });
  const tops = (): Array<number | undefined> => scrolls.mock.calls.map(([options]) => options.top);

  const question = (id: string): TaskCard => ({
    kind: 'task',
    id: `task-${id}`,
    createdAt: 1,
    task: {
      id,
      state: 'running',
      instruction: 'Prepare the final report and ask me which address to use.',
      startedAt: 1,
      steps: [],
      questionId: 1,
      question: 'Which address should I use?',
    },
  });
  const permission = (id: string): ConfirmCard => ({
    kind: 'confirm',
    id,
    createdAt: 1,
    confirmId: id,
    action: 'agent-action',
    title: 'Type the text',
    detail: 'In an application that is not the window in front.',
    confirmLabel: 'Allow this step',
    danger: false,
  });
  const answerField = (id: string): HTMLElement => {
    const field = document.getElementById(`answer-${id}`);
    if (!field) throw new Error('the question has no field');
    return field;
  };
  /** Lets the follow that comes when the card has settled (the spring that resizes the bar) come, as well as the first. */
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)));

  it('puts the answer field of a question that is taller than the bar in view, and not the top of the card, every time that it follows', async () => {
    const off = await openBar(0);

    act(() => store().addCards([question('qa')]));
    const [card] = cardsOnShow();
    const field = answerField('qa');
    expect(field).toHaveFocus();
    // The field is in the form, in the card: its place is the card's and its own, one on the other.
    place(card as HTMLElement, 100, 1500);
    place(field, 600, 36, card);

    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();

    expect(new Set(tops())).toEqual(new Set([100 + 600 + 36 + PADDING - VIEW]));
    off();
  });

  it('measures a control by where it is drawn when the layout of the cards does not lead to the bar', async () => {
    const off = await openBar(0);

    act(() => store().addCards([question('qa')]));
    const [card] = cardsOnShow();
    const field = answerField('qa');
    place(card as HTMLElement, 100, 1500);
    // No offset parent leads from the field to the bar: it is where it is drawn. The bar is scrolled 40 px, so that the field, which is drawn
    // 700 below the top of the bar, is 740 down its content.
    boxes.set(field, { top: 0, height: 36, parent: null });
    const bar = scroller();
    Object.defineProperty(bar, 'scrollTop', { configurable: true, value: 40 });
    const drawn = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const top = this === field ? 1000 : this === bar ? 300 : 0;
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top } as DOMRect;
    });

    try {
      await waitFor(() => expect(scrolls).toHaveBeenCalled());
      await settle();
    } finally {
      drawn.mockRestore();
    }

    expect(new Set(tops())).toEqual(new Set([740 + 36 + PADDING - VIEW]));
    off();
  });

  it('puts the Cancel of a permission that is taller than the bar in view', async () => {
    const off = await openBar(0);

    act(() => store().addCards([permission('allow')]));
    const [card] = cardsOnShow();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    place(card as HTMLElement, 0, 1500);
    place(cancel, 900, 40);

    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();

    expect(new Set(tops())).toEqual(new Set([900 + 40 + PADDING - VIEW]));
    off();
  });

  it('puts the top of a control that is taller than the bar in view, which is as much as can be shown', async () => {
    const off = await openBar(0);

    act(() => store().addCards([question('qa')]));
    const [card] = cardsOnShow();
    place(card as HTMLElement, 0, 1500);
    place(answerField('qa'), 700, VIEW + 100);

    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();

    expect(new Set(tops())).toEqual(new Set([700 - PADDING]));
    off();
  });

  it('leaves the card where it goes when the control is in view there', async () => {
    const off = await openBar(0);

    act(() => store().addCards([question('qa')]));
    const [card] = cardsOnShow();
    // A card that fits: the follow puts its bottom edge at the bottom of the bar, and the field, in the card, is in view there.
    place(card as HTMLElement, 600, 300);
    place(answerField('qa'), 200, 36, card);

    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();

    expect(new Set(tops())).toEqual(new Set([600 + 300 + PADDING - VIEW]));
    off();
  });

  it('still goes to the top of a card that is taller than the bar when nothing in the bar has the focus', async () => {
    const off = await openBar(1);
    const [first] = cardsOnShow();
    place(first as HTMLElement, 0, 400);

    act(() => store().addCards([note(2)]));
    const [, second] = cardsOnShow();
    place(second as HTMLElement, 500, 1500);

    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();

    // The field of the bar has the focus, which is not in the part that scrolls.
    expect(scroller().contains(document.activeElement)).toBe(false);
    expect(new Set(tops())).toEqual(new Set([500 - PADDING]));
    off();
  });

  it('does not stay with a button of an older card when a card comes after it: the bar goes to the new card', async () => {
    const off = await openBar(0);
    act(() => store().addCards([permission('allow')]));
    const [older] = cardsOnShow();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    place(older as HTMLElement, 0, 300);
    place(cancel, 200, 32);
    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();
    scrolls.mockClear();

    act(() => store().addCards([note(2)]));
    const [, newer] = cardsOnShow();
    place(newer as HTMLElement, 500, 1500);
    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();

    expect(cancel).toHaveFocus();
    expect(new Set(tops())).toEqual(new Set([500 - PADDING]));
    off();
  });

  it('does not take the answer field of an older card out of view when a card comes after it', async () => {
    const off = await openBar(0);
    act(() => store().addCards([question('qa')]));
    const [older] = cardsOnShow();
    const field = answerField('qa');
    expect(field).toHaveFocus();
    place(older as HTMLElement, 0, 500);
    place(field, 300, 36, older);
    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();
    scrolls.mockClear();

    act(() => store().addCards([note(2)]));
    const [, newer] = cardsOnShow();
    place(newer as HTMLElement, 500, 1500);
    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();

    expect(field).toHaveFocus();
    // The card that came is followed as far as the field, which is where the user is typing, allows: the field is the first thing in view.
    expect(new Set(tops())).toEqual(new Set([300 - PADDING]));
    off();
  });

  it('goes to a new card when the field that has the focus in an older card is the one of a question that was answered, which is read-only', async () => {
    const off = await openBar(0);
    act(() => store().addCards([question('qa')]));
    const [older] = cardsOnShow();
    const field = answerField('qa');
    expect(field).toHaveFocus();
    place(older as HTMLElement, 0, 500);
    place(field, 300, 36, older);
    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();
    // The answer was sent: the field is read-only, and keeps the focus.
    act(() => field.setAttribute('readonly', ''));
    scrolls.mockClear();

    act(() => store().addCards([note(2)]));
    const [, newer] = cardsOnShow();
    place(newer as HTMLElement, 500, 1500);
    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    await settle();

    expect(field).toHaveFocus();
    expect(new Set(tops())).toEqual(new Set([500 - PADDING]));
    off();
  });

  // c-ui 110010 F1, 145934 F2, c-cor 134014 F2: a notice is under the cards, outside what scrolls, so what a press of the microphone said is not below the fold of a long answer, is there in History too, and stays when
  // the user comes back.
  it('shows a notice outside the list that scrolls, under a long answer, in History and on the way back', async () => {
    const off = await openBar(12);
    act(() => store().setNotice({ text: 'The microphone is off.', tone: 'warning' }));
    const notice = () => screen.getByText('The microphone is off.').closest('[role="status"]');
    const inTheList = () => notice()?.closest('.overflow-y-auto') ?? null;

    expect(notice()).toBeInTheDocument();
    expect(inTheList()).toBeNull();
    act(() => store().setView('history'));
    expect(notice()).toBeInTheDocument();
    act(() => store().setView('home'));
    expect(notice()).toBeInTheDocument();
    expect(inTheList()).toBeNull();
    off();
  });
});
