import { createHash } from 'node:crypto';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MEMORY_REFUSALS,
  type MemoryItem,
  type MemoryRefusal,
  type MemoryView,
} from '@shared/memory/types';
import { App } from '@renderer/settings/App';
import { applyPatch } from '@renderer/settings/lib/patch';
import { MemorySection } from '@renderer/settings/sections/MemorySection';
import {
  asPatch,
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  toastTitles,
  type Handlers,
} from './support';

afterEach(() => {
  clearToasts();
  vi.restoreAllMocks();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A moment `span` ago, a few seconds inside the bucket of its words ("2 hours ago" holds for the whole of the test run). */
const ago = (span: number): number => Date.now() - span - 5_000;

function item(id: string, text: string, overrides: Partial<MemoryItem> = {}): MemoryItem {
  const at = ago(2 * HOUR);
  return { id, version: 1, kind: 'note', text, createdAt: at, updatedAt: at, ...overrides };
}

/** What the main process says the list is, as a digest of the ids and versions in it: another list, another snapshot. */
const snapshotOf = (items: readonly MemoryItem[]): string =>
  createHash('sha256')
    .update(JSON.stringify(items.map((one) => [one.id, one.version])))
    .digest('hex')
    .slice(0, 32);

const view = (overrides: Partial<MemoryView> = {}): MemoryView => {
  const shown: Omit<MemoryView, 'snapshot'> = {
    state: 'ready',
    enabled: true,
    private: false,
    items: [],
    ...overrides,
  };
  return { ...shown, snapshot: overrides.snapshot ?? snapshotOf(shown.items) };
};

const CAT = item('mem-cat-0001', 'my cat is Mo', { version: 7, updatedAt: ago(2 * HOUR) });
const TEA = item('mem-tea-0002', 'I take tea without sugar', { updatedAt: ago(5 * MINUTE) });
const BUS = item('mem-bus-0003', 'my bus is the 42', { updatedAt: ago(26 * HOUR) });
/** A memory that is kept under a key that the code reads: it sets the browser that Beekeeper opens for "my browser". */
const BROWSER = item('mem-web-0004', 'my browser is Edge', {
  version: 2,
  kind: 'preference',
  key: 'default_browser',
  value: 'Edge',
  updatedAt: ago(10 * MINUTE),
});
/** A memory of a later version of Beekeeper, under a key that this page has no words for. */
const COLOUR = item('mem-hue-0005', 'blue is my colour', {
  kind: 'preference',
  key: 'a_key_of_a_later_version',
  value: 'blue',
  updatedAt: ago(30 * MINUTE),
});

const SWITCH = 'Remember what I ask Beekeeper to remember';
const CLOUD = 'Use my memories when a task is planned in the cloud';
const NOT_SAVED =
  'Beekeeper could not save that setting to your disk. It is changed for now, and it may go back when Beekeeper is started again. Try again in a moment.';
/** What is said after "Forgotten, but" when the answer says that an older copy of the memory file could not be removed yet. */
const OLDER_COPY =
  'an older copy is still on this PC. Another program has an older version of the memory file open, so Beekeeper could not remove it yet. It is encrypted, and Beekeeper tries again at every change and when it starts.';

/**
 * A main process that holds the memory and forgets on request, so that the page and the main process agree as they do for real. A memory that has a key keeps
 * it through an edit while `keeps` says that its new words still state it, which the memory reads for itself, and loses it when they do not.
 */
function holding(
  items: MemoryItem[],
  overrides: Partial<MemoryView> = {},
  keeps: (text: string) => boolean = () => true,
) {
  const main = { view: view({ items, ...overrides }), leftover: false };
  // What a request that took something out of the memory answers: that an older copy of the file could not be removed yet, when a test says so.
  const done = (): { ok: true; leftover?: true } =>
    main.leftover ? { ok: true, leftover: true } : { ok: true };
  const handlers: Handlers = {
    // The snapshot is of what is held now: a test that changes the list changes it.
    'memory:view': () => ({ ...main.view, snapshot: snapshotOf(main.view.items) }),
    'memory:forget': ({ id }) => {
      main.view = { ...main.view, items: main.view.items.filter((one) => one.id !== id) };
      return done();
    },
    // As the main process does: the words are changed only while the memory holds the version that the page saw, and what was edited is the newest.
    'memory:edit': ({ id, version, text }) => {
      const found = main.view.items.find((one) => one.id === id);
      if (found === undefined) return { ok: false, reason: 'not-found' };
      if (found.version !== version) return { ok: false, reason: 'stale' };
      const { key, value, ...plain } = found;
      const edited: MemoryItem = {
        ...plain,
        version: version + 1,
        text,
        updatedAt: Date.now(),
        ...(key !== undefined && value !== undefined && keeps(text) ? { key, value } : {}),
      };
      main.view = {
        ...main.view,
        items: main.view.items.map((one) => (one.id === id ? edited : one)),
      };
      return main.leftover
        ? { ok: true, item: edited, leftover: true }
        : { ok: true, item: edited };
    },
    // As the main process does: it forgets all of the list that the page confirmed, and of no other.
    'memory:forgetAll': ({ snapshot }) => {
      if (snapshot !== snapshotOf(main.view.items)) return { ok: false, reason: 'stale' };
      main.view = { ...main.view, items: [] };
      return done();
    },
    'memory:startFresh': () => {
      main.view = view({ state: 'absent' });
      return { ok: true };
    },
  };
  return { main, handlers };
}

interface MountOptions {
  /** The switch of the memory in the settings: on unless the test is about it. */
  on?: boolean;
  cloud?: boolean;
  readOnly?: boolean;
  handlers?: Handlers;
}

async function mount(options: MountOptions = {}) {
  const h = await startController({
    view: makeView((draft) => {
      draft.memory.enabled = options.on ?? true;
      draft.memory.useWithCloud = options.cloud ?? false;
      draft.guardian.readOnly = options.readOnly ?? false;
    }),
    handlers: options.handlers ?? holding([]).handlers,
  });
  renderWithController(<MemorySection />, h.controller);
  return h;
}

/**
 * A main process that holds the settings, applies each change and then fails to write it for the calls that `fails` names (the first
 * call is 1), as it does for the memory, Guardian and the privacy settings when the disk does not take the change. `holds` can keep a
 * call waiting before the change is applied.
 */
function writing(
  fails: (call: number) => boolean = () => true,
  holds: (call: number) => Promise<void> | undefined = () => undefined,
) {
  const main = { view: makeView(), calls: 0 };
  const handlers: Handlers = {
    ...holding([]).handlers,
    'settings:get': () => main.view,
    'settings:update': async (patch) => {
      main.calls += 1;
      const call = main.calls;
      await holds(call);
      main.view = applyPatch(main.view, asPatch(patch));
      if (fails(call)) {
        throw new Error(`Error invoking remote method 'settings:update': Error: ${NOT_SAVED}`);
      }
      return main.view;
    },
  };
  return { main, handlers };
}

async function mountOver(held: ReturnType<typeof writing>) {
  const h = await startController({ view: held.main.view, handlers: held.handlers });
  renderWithController(<MemorySection />, h.controller);
  return h;
}

const heading = () => screen.getByRole('heading', { level: 2, name: 'What Beekeeper remembers' });
const rowOf = (text: string): HTMLElement => {
  const row = screen.getByText(text).closest('li');
  if (!row) throw new Error(`no row holds "${text}"`);
  return row;
};
const forgetButton = (text: string) => screen.getByRole('button', { name: `Forget: ${text}` });
const editButton = (text: string) => screen.getByRole('button', { name: `Edit: ${text}` });
const FIELD = 'Edit what Beekeeper remembers';
const field = () => screen.getByRole('textbox', { name: FIELD });
const saveButton = () => screen.getByRole('button', { name: /^Save/ });
const cancelButton = () => screen.getByRole('button', { name: 'Cancel' });
const switchNamed = (name: string) => screen.getByRole('switch', { name });
/** The switches and alerts of the page in the order of the page, to tell what is next to what. */
const switchesAndAlerts = (): Array<string | null> =>
  Array.from(document.querySelectorAll('[role="switch"], [role="alert"]')).map((element) =>
    element.getAttribute('role'),
  );

describe('Memory page: the switch that turns the memory on', () => {
  it('is off by default, and sends one minimal patch each time that it is turned on or off', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false });
    const toggle = switchNamed(SWITCH);
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);
    expect(h.inputsOf('settings:update')).toEqual([{ memory: { enabled: true } }]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(h.main.view.memory.enabled).toBe(true);

    await user.click(toggle);
    expect(h.inputsOf('settings:update')).toEqual([
      { memory: { enabled: true } },
      { memory: { enabled: false } },
    ]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    h.stop();
  });

  it('says that the memory is off, shows nothing of what is kept and asks for nothing, while the switch is off', async () => {
    const h = await mount({ on: false, handlers: holding([CAT]).handlers });

    expect(
      screen.getByText(
        'Memory is off. The assistant neither reads nor writes it, and this page does not read it either.',
      ),
    ).toBeInTheDocument();
    expect(heading()).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByText('my cat is Mo')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Forget all' })).toBeNull();
    expect(h.inputsOf('memory:view')).toEqual([]);

    h.emit('memory:changed', view({ items: [CAT, TEA] }));

    expect(screen.queryByText('my cat is Mo')).toBeNull();
    expect(h.inputsOf('memory:view')).toEqual([]);
    h.stop();
  });

  it('asks for the list when it is turned on, and takes it away when it is turned off, with the main process told nothing more', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([CAT]).handlers });

    await user.click(switchNamed(SWITCH));

    expect(await screen.findByText('my cat is Mo')).toBeInTheDocument();
    expect(screen.queryByText(/Memory is off/)).toBeNull();
    expect(h.inputsOf('memory:view')).toHaveLength(1);

    await user.click(switchNamed(SWITCH));

    await waitFor(() => expect(screen.queryByText('my cat is Mo')).toBeNull());
    expect(
      screen.getByText(/Memory is off\. The assistant neither reads nor writes it, and/),
    ).toBeInTheDocument();
    h.emit('memory:changed', view({ items: [CAT, TEA] }));
    expect(screen.queryByText('I take tea without sugar')).toBeNull();
    expect(h.inputsOf('memory:view')).toHaveLength(1);
    h.stop();
  });

  it('shows what is kept when asked to, while it is off, and lets it be forgotten, and the switch stays off', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([CAT, TEA]).handlers });

    await user.click(screen.getByRole('button', { name: 'Show what is kept' }));

    expect(await screen.findByText('my cat is Mo')).toBeInTheDocument();
    expect(h.inputsOf('memory:view')).toHaveLength(1);
    expect(
      screen.getByText(
        'Memory is off. The assistant neither reads nor writes it. This is what it kept before, and you can still change or forget it here.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show what is kept' })).toBeNull();
    expect(switchNamed(SWITCH)).toHaveAttribute('aria-checked', 'false');

    await user.click(forgetButton('my cat is Mo'));

    expect(h.inputsOf('memory:forget')).toEqual([{ id: 'mem-cat-0001', version: 7 }]);
    await waitFor(() => expect(screen.queryByText('my cat is Mo')).toBeNull());
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('lets what is kept be changed while it is off, as the page says, and the switch stays off (c-wire 080029 F1)', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([CAT, TEA]).handlers });
    await user.click(screen.getByRole('button', { name: 'Show what is kept' }));
    expect(await screen.findByText('my cat is Mo')).toBeInTheDocument();

    await user.click(editButton('my cat is Mo'));
    await user.clear(field());
    await user.type(field(), 'my cat is Mo, the old one');
    await user.click(saveButton());

    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(h.inputsOf('memory:edit')).toEqual([
      { id: 'mem-cat-0001', version: 7, text: 'my cat is Mo, the old one' },
    ]);
    expect(switchNamed(SWITCH)).toHaveAttribute('aria-checked', 'false');
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('moves the focus to where the list begins when "Show what is kept" is pressed, since that button is gone', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([CAT]).handlers });

    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Show what is kept' })).toHaveFocus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(heading()).toHaveFocus());
    expect(await screen.findByText('my cat is Mo')).toBeInTheDocument();
    h.stop();
  });

  it('leaves the focus on the switch when the switch is turned on, and does not take it', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([CAT]).handlers });
    const toggle = switchNamed(SWITCH);

    await user.click(toggle);
    await screen.findByText('my cat is Mo');

    expect(toggle).toHaveFocus();
    h.stop();
  });

  it('says that nothing is kept, and not that something can be remembered now, when the list that is shown while it is off is empty', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([]).handlers });

    await user.click(screen.getByRole('button', { name: 'Show what is kept' }));

    expect(await screen.findByText('Nothing is kept.')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing yet\./)).toBeNull();
    h.stop();
  });

  it('begins afresh when the switch is turned on after the list was looked at while it was off', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([CAT]).handlers });
    await user.click(screen.getByRole('button', { name: 'Show what is kept' }));
    await screen.findByText('my cat is Mo');

    await user.click(switchNamed(SWITCH));

    await waitFor(() => expect(h.inputsOf('memory:view')).toHaveLength(2));
    expect(screen.queryByText(/Memory is off/)).toBeNull();
    expect(await screen.findByText('my cat is Mo')).toBeInTheDocument();

    await user.click(switchNamed(SWITCH));

    expect(await screen.findByRole('button', { name: 'Show what is kept' })).toBeInTheDocument();
    expect(screen.queryByText('my cat is Mo')).toBeNull();
    h.stop();
  });
});

describe('Memory page: the switch that lets a cloud model use the memories', () => {
  it('is off by default, sends only its own key, and leaves the other switch as it is', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false });
    const toggle = switchNamed(CLOUD);
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);

    expect(h.inputsOf('settings:update')).toEqual([{ memory: { useWithCloud: true } }]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(switchNamed(SWITCH)).toHaveAttribute('aria-checked', 'false');
    expect(h.main.view.memory).toEqual({
      enabled: false,
      useWithCloud: true,
      learn: false,
      suggestions: false,
    });

    await user.click(toggle);

    expect(h.inputsOf('settings:update')).toEqual([
      { memory: { useWithCloud: true } },
      { memory: { useWithCloud: false } },
    ]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    h.stop();
  });

  it('shows what it is in the settings when the page opens', async () => {
    const h = await mount({ on: true, cloud: true });
    expect(switchNamed(CLOUD)).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('says what leaves this PC when it is on, and what does not when it is off', async () => {
    const h = await mount();
    expect(
      screen.getByText(
        'When this is on, the memories that fit what you ask are sent with the request to the cloud provider you chose under AI. When it is off, none of them leaves this PC; a model that runs on this PC still gets them.',
      ),
    ).toBeInTheDocument();
    h.stop();
  });
});

describe('Memory page: a switch that could not be saved to the disk', () => {
  it('keeps the switch as the app has it, says why next to it, and never says that it was saved', async () => {
    const user = userEvent.setup();
    const held = writing();
    const h = await mountOver(held);
    const toggle = switchNamed(SWITCH);

    await user.click(toggle);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(NOT_SAVED);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(held.main.view.memory.enabled).toBe(true);
    expect(h.inputsOf('settings:get')).toHaveLength(2);
    expect(toastTitles()).toEqual([]);
    expect(screen.queryByText(/\bsaved\b/i)).toBeNull();
    // The switch of what Beekeeper learns (Settings > Memory, below the list) is the last of the page.
    // The switch of the suggestions in the bar comes after the one of what is learned.
    expect(switchesAndAlerts()).toEqual(['switch', 'alert', 'switch', 'switch', 'switch']);
    h.stop();
  });

  it('shows what the app has, and the words that it gave, when the change was not applied at all', async () => {
    const user = userEvent.setup();
    const h = await startController({
      handlers: {
        ...holding([]).handlers,
        'settings:update': () => {
          throw new Error("Error invoking remote method 'settings:update': Error: Forbidden");
        },
      },
    });
    renderWithController(<MemorySection />, h.controller);
    const toggle = switchNamed(SWITCH);

    await user.click(toggle);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Beekeeper could not save that setting. Look at the switch for what it is now, and try again in a moment.',
    );
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toastTitles()).toEqual([]);
    h.stop();
  });

  it('says it next to the switch that it was about, and not next to the other', async () => {
    const user = userEvent.setup();
    const h = await mountOver(writing());

    await user.click(switchNamed(CLOUD));

    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_SAVED);
    expect(switchNamed(CLOUD)).toHaveAttribute('aria-checked', 'true');
    expect(switchesAndAlerts()).toEqual(['switch', 'switch', 'alert', 'switch', 'switch']);
    h.stop();
  });

  it('takes the words away at the next change, and says them again when that one is not saved either', async () => {
    const user = userEvent.setup();
    const release = gate();
    const h = await mountOver(
      writing(
        (call) => call !== 2,
        (call) => (call === 2 ? release.promise : undefined),
      ),
    );
    const toggle = switchNamed(SWITCH);

    await user.click(toggle);
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await user.click(toggle);
    expect(screen.queryByRole('alert')).toBeNull();
    release.open();
    await h.controller.flush();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_SAVED);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('does not say the words of a change that a later one overtook', async () => {
    const user = userEvent.setup();
    const release = gate();
    const held = writing((call) => call === 1);
    let reads = 0;
    const h = await startController({
      view: held.main.view,
      handlers: {
        ...held.handlers,
        'settings:get': async () => {
          reads += 1;
          if (reads === 2) await release.promise;
          return held.main.view;
        },
      },
    });
    renderWithController(<MemorySection />, h.controller);
    const toggle = switchNamed(SWITCH);

    await user.click(toggle);
    await waitFor(() => expect(reads).toBe(2));
    await user.click(toggle);
    await waitFor(() => expect(held.main.view.memory.enabled).toBe(false));
    release.open();
    await h.controller.flush();

    expect(screen.queryByRole('alert')).toBeNull();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    h.stop();
  });
});

describe('Memory page: a switch that could not be saved while the user was on another page', () => {
  /** The whole settings window, opened on the Memory page. */
  async function openWindow(held: ReturnType<typeof writing>) {
    const h = await startController({
      view: held.main.view,
      handlers: held.handlers,
      section: 'memory',
    });
    renderWithController(<App />, h.controller);
    await screen.findByRole('heading', { level: 1, name: 'Memory' });
    return h;
  }

  const goTo = async (user: ReturnType<typeof userEvent.setup>, page: string) => {
    await user.click(screen.getByRole('tab', { name: page }));
    await screen.findByRole('heading', { level: 1, name: page });
  };
  const onThePage = () => within(screen.getByRole('tabpanel'));
  const notifications = () => within(screen.getByRole('region', { name: 'Notifications' }));
  const inThePage = (): Array<string | null> =>
    Array.from(
      screen.getByRole('tabpanel').querySelectorAll('[role="switch"], [role="alert"]'),
    ).map((element) => element.getAttribute('role'));

  it('says it in a notification that stays while another page is open, and next to the switch when the user is back, which shows what the app has', async () => {
    const user = userEvent.setup();
    const release = gate();
    const h = await openWindow(
      writing(
        () => true,
        () => release.promise,
      ),
    );

    await user.click(switchNamed(SWITCH));
    await goTo(user, 'Privacy');
    release.open();
    await h.controller.flush();

    const notice = await notifications().findByRole('alert');
    expect(notice).toHaveTextContent('Could not save a change on the Memory page');
    expect(notice).toHaveTextContent(NOT_SAVED);

    await goTo(user, 'Memory');
    expect(await onThePage().findByRole('alert')).toHaveTextContent(NOT_SAVED);
    expect(switchNamed(SWITCH)).toHaveAttribute('aria-checked', 'true');
    expect(notifications().getAllByRole('alert')).toHaveLength(1);
    h.stop();
  });

  it('says it next to the switch, and not in a notification, when the user left the page and is back on it at the moment that the change fails', async () => {
    const user = userEvent.setup();
    const release = gate();
    const h = await openWindow(
      writing(
        () => true,
        () => release.promise,
      ),
    );

    await user.click(switchNamed(SWITCH));
    await goTo(user, 'Privacy');
    await goTo(user, 'Memory');
    expect(onThePage().queryByRole('alert')).toBeNull();
    release.open();
    await h.controller.flush();

    expect(await onThePage().findByRole('alert')).toHaveTextContent(NOT_SAVED);
    expect(switchNamed(SWITCH)).toHaveAttribute('aria-checked', 'true');
    expect(toastTitles()).toEqual([]);
    h.stop();
  });

  it('says it next to the switch that it was about, and not next to the other, when the user comes back', async () => {
    const user = userEvent.setup();
    const release = gate();
    const h = await openWindow(
      writing(
        () => true,
        () => release.promise,
      ),
    );

    await user.click(switchNamed(CLOUD));
    await goTo(user, 'Privacy');
    release.open();
    await h.controller.flush();
    await goTo(user, 'Memory');

    expect(await onThePage().findByRole('alert')).toHaveTextContent(NOT_SAVED);
    expect(inThePage()).toEqual(['switch', 'switch', 'alert', 'switch', 'switch']);
    expect(switchNamed(CLOUD)).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('takes the words away at the next change of the switch, and they do not come back when the user leaves the page and returns', async () => {
    const user = userEvent.setup();
    const release = gate();
    const h = await openWindow(
      writing(
        (call) => call === 1,
        (call) => (call === 1 ? release.promise : undefined),
      ),
    );

    await user.click(switchNamed(SWITCH));
    await goTo(user, 'Privacy');
    release.open();
    await h.controller.flush();
    await goTo(user, 'Memory');
    expect(await onThePage().findByRole('alert')).toHaveTextContent(NOT_SAVED);

    await user.click(switchNamed(SWITCH));
    expect(onThePage().queryByRole('alert')).toBeNull();
    await h.controller.flush();
    await goTo(user, 'Privacy');
    await goTo(user, 'Memory');

    expect(onThePage().queryByRole('alert')).toBeNull();
    expect(switchNamed(SWITCH)).toHaveAttribute('aria-checked', 'false');
    expect(toastTitles()).toHaveLength(1);
    h.stop();
  });
});

describe('Memory page: read-only mode', () => {
  const NOTE =
    'Read-only mode is on (Settings > Guardian): Beekeeper will not remember anything new until you turn it off. You can still look at what is kept and forget it here.';

  it('says that nothing new is remembered, and that forgetting is still possible, which it is', async () => {
    const user = userEvent.setup();
    const h = await mount({ readOnly: true, handlers: holding([CAT]).handlers });

    expect(screen.getByText(NOTE)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Forget: my cat is Mo' }));
    expect(h.inputsOf('memory:forget')).toEqual([{ id: 'mem-cat-0001', version: 7 }]);
    h.stop();
  });

  it('says nothing of it when read-only mode is off', async () => {
    const off = await mount({ readOnly: false });
    expect(screen.queryByText(/Read-only mode/)).toBeNull();
    off.stop();
  });

  it('says nothing of it while the memory is off, and says it as soon as the memory is on', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, readOnly: true });
    expect(screen.queryByText(/Read-only mode/)).toBeNull();

    await user.click(switchNamed(SWITCH));

    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    h.stop();
  });
});

describe('Memory page: the list', () => {
  it('lists what Beekeeper remembers, newest first, each with its age and an Edit and a Forget button that name it', async () => {
    const h = await mount({ handlers: holding([CAT, BUS, TEA]).handlers });

    const list = await screen.findByRole('list', { name: 'What Beekeeper remembers' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(
      within(list)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Edit: I take tea without sugar',
      'Forget: I take tea without sugar',
      'Edit: my cat is Mo',
      'Forget: my cat is Mo',
      'Edit: my bus is the 42',
      'Forget: my bus is the 42',
    ]);
    expect(within(rows[0] as HTMLElement).getByText('5 minutes ago')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('2 hours ago')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('yesterday')).toBeInTheDocument();
    expect(heading()).toBeInTheDocument();
    h.stop();
  });

  it('says that there is nothing yet when no memory was kept, and when the list is empty', async () => {
    const NOTHING =
      /Nothing yet\. Say “remember that” and then what to remember, to the assistant\./;
    const h = await mount({ handlers: { 'memory:view': () => view({ state: 'absent' }) } });
    expect(await screen.findByText(NOTHING)).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
    h.stop();
  });

  it('shows what the main process says when the memory changes, without asking again', async () => {
    const h = await mount({ handlers: holding([CAT]).handlers });
    await screen.findByText('my cat is Mo');
    expect(h.inputsOf('memory:view')).toHaveLength(1);

    h.emit('memory:changed', view({ items: [CAT, TEA] }));

    expect(await screen.findByText('I take tea without sugar')).toBeInTheDocument();
    h.emit('memory:changed', view({ items: [TEA] }));
    await waitFor(() => expect(screen.queryByText('my cat is Mo')).toBeNull());
    expect(h.inputsOf('memory:view')).toHaveLength(1);
    h.stop();
  });

  // The text is the user's own, and whatever it holds is shown as it is: all of it, as text, never as markup, a link or a style.
  const HOSTILE = [
    '<b>bold</b> <img src=x onerror=alert(1)> <script>alert(1)</script> **stars** [a link](https://example.com/x)',
    // eslint-disable-next-line no-script-url -- the text of a memory that is a script URL, which the page must show as text and never follow
    'javascript:alert(document.cookie)',
    `a line of ${'x'.repeat(5000)}`,
    'שלום \u200F mixed \u202E reversed \u202C and \u200E marks',
    'line one\nline two\r\n\tline three',
  ];

  it('shows a text that holds markup, a script, a link, an unbroken line of 5,000 characters, direction marks or line breaks exactly as it is, as text', async () => {
    const items = HOSTILE.map((text, index) =>
      item(`mem-hostile-000${index}`, text, { updatedAt: ago((index + 1) * 10 * MINUTE) }),
    );
    const h = await mount({ handlers: holding(items).handlers });
    const rows = await within(
      await screen.findByRole('list', { name: 'What Beekeeper remembers' }),
    ).findAllByRole('listitem');

    expect(rows).toHaveLength(HOSTILE.length);
    rows.forEach((row, index) => {
      const text = HOSTILE[index] as string;
      const shown = row.querySelector('p');
      expect(shown?.textContent).toBe(text);
      expect(shown?.childNodes).toHaveLength(1);
      expect(shown?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
      expect(shown).toHaveClass('[overflow-wrap:anywhere]', 'whitespace-pre-wrap');
      expect(shown).toHaveAttribute('dir', 'auto');
      expect(row.querySelector('b, strong, em, a, img, script')).toBeNull();
      expect(
        within(row)
          .getAllByRole('button')
          .map((button) => button.getAttribute('aria-label')),
      ).toEqual([`Edit: ${text}`, `Forget: ${text}`]);
    });
    expect(screen.queryByRole('link')).toBeNull();
    h.stop();
  });
});

describe('Memory page: forgetting one memory', () => {
  it('sends the id and the version that the row was shown with, moves the focus to the row that takes its place, and says "Forgotten." without the text', async () => {
    const user = userEvent.setup();
    const held = holding([TEA, CAT, BUS]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');

    await user.click(forgetButton('my cat is Mo'));

    expect(h.inputsOf('memory:forget')).toEqual([{ id: 'mem-cat-0001', version: 7 }]);
    await waitFor(() => expect(screen.queryByText('my cat is Mo')).toBeNull());
    await waitFor(() => expect(rowOf('my bus is the 42')).toHaveFocus());
    const said = screen.getByText('Forgotten.');
    expect(said.closest('[role="status"]')).not.toBeNull();
    for (const region of screen.getAllByRole('status')) {
      expect(region).not.toHaveTextContent('my cat is Mo');
    }
    h.stop();
  });

  it('sends one request when Forget is pressed twice before the first is answered', async () => {
    const user = userEvent.setup();
    const release = gate();
    const held = holding([TEA, CAT]);
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forget': async ({ id }) => {
          await release.promise;
          held.main.view = {
            ...held.main.view,
            items: held.main.view.items.filter((one) => one.id !== id),
          };
          return { ok: true };
        },
      },
    });
    await screen.findByText('my cat is Mo');

    await user.dblClick(forgetButton('my cat is Mo'));
    release.open();

    await waitFor(() => expect(screen.queryByText('my cat is Mo')).toBeNull());
    expect(h.inputsOf('memory:forget')).toEqual([{ id: 'mem-cat-0001', version: 7 }]);
    h.stop();
  });

  // c-ui 161119 F2 [P1]: a second request was dropped without a word while the first was under way, and the buttons looked as if they would take it.
  it('turns off every button that changes the list while a forget is under way, and the button that was pressed says what it is doing: no request is dropped, and the next is taken once the first is answered', async () => {
    const user = userEvent.setup();
    const release = gate();
    const held = holding([TEA, CAT, BUS]);
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forget': async ({ id }) => {
          await release.promise;
          held.main.view = {
            ...held.main.view,
            items: held.main.view.items.filter((one) => one.id !== id),
          };
          return { ok: true };
        },
      },
    });
    await screen.findByText('my cat is Mo');

    await user.click(forgetButton('my cat is Mo'));

    expect(forgetButton('my cat is Mo')).toHaveTextContent('Forgetting...');
    expect(forgetButton('my cat is Mo')).toHaveAttribute('aria-busy', 'true');
    expect(forgetButton('my cat is Mo')).toBeDisabled();
    expect(forgetButton('my bus is the 42')).toHaveTextContent(/^Forget$/);
    expect(forgetButton('my bus is the 42')).toHaveAttribute('aria-busy', 'false');
    expect(forgetButton('my bus is the 42')).toBeDisabled();
    expect(editButton('my bus is the 42')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Forget all' })).toBeDisabled();
    await user.click(forgetButton('my bus is the 42'));
    expect(h.inputsOf('memory:forget')).toEqual([{ id: 'mem-cat-0001', version: 7 }]);

    release.open();
    await waitFor(() => expect(screen.queryByText('my cat is Mo')).toBeNull());
    expect(forgetButton('my bus is the 42')).toBeEnabled();
    expect(editButton('my bus is the 42')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Forget all' })).toBeEnabled();
    await user.click(forgetButton('my bus is the 42'));
    await waitFor(() => expect(screen.queryByText('my bus is the 42')).toBeNull());
    expect(h.inputsOf('memory:forget')).toEqual([
      { id: 'mem-cat-0001', version: 7 },
      { id: 'mem-bus-0003', version: 1 },
    ]);
    h.stop();
  });

  it('gives the focus back to the button of a row that was not forgotten: a button that is off while the request is under way keeps none', async () => {
    const user = userEvent.setup();
    const held = holding([TEA, CAT]);
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forget': () => {
          // As a browser does when the button that has the focus is turned off.
          (document.activeElement as HTMLElement | null)?.blur();
          return { ok: false, reason: 'write-failed' };
        },
      },
    });
    await screen.findByText('my cat is Mo');
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');

    await user.click(forgetButton('my cat is Mo'));

    await screen.findByText(/The memory could not be saved/);
    await waitFor(() => expect(forgetButton('my cat is Mo')).toHaveFocus());
    expect(forgetButton('my cat is Mo')).toBeEnabled();
    // Without scrolling: the words of the refusal were brought into view, and the list may be long (c-ui c9ccbd2 F1).
    expect(focus.mock.contexts.at(-1)).toBe(forgetButton('my cat is Mo'));
    expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
    focus.mockRestore();
    h.stop();
  });

  it('does not take the focus from where the user put it when the memory refused to forget a row', async () => {
    const user = userEvent.setup();
    const release = gate();
    const held = holding([TEA, CAT]);
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forget': async () => {
          await release.promise;
          return { ok: false, reason: 'write-failed' };
        },
      },
    });
    await screen.findByText('my cat is Mo');
    await user.click(forgetButton('my cat is Mo'));
    heading().focus();

    release.open();

    await screen.findByText(/The memory could not be saved/);
    expect(forgetButton('my cat is Mo')).toBeEnabled();
    expect(heading()).toHaveFocus();
    h.stop();
  });

  // c-ui 161119 F1 [P1]: the refusal is said under the list, which is longer than the window: it is brought into view.
  it('brings the refusal of a forget into view, and nothing else: a forget that was done says nothing that has to be seen', async () => {
    const user = userEvent.setup();
    const scroll = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scroll,
    });
    try {
      const held = holding([TEA, CAT, BUS]);
      const forgetThrough = held.handlers['memory:forget'];
      if (forgetThrough === undefined) throw new Error('the main process does not forget');
      const h = await mount({
        handlers: {
          ...held.handlers,
          'memory:forget': (input) =>
            input.id === CAT.id
              ? ({ ok: false, reason: 'write-failed' } as const)
              : forgetThrough(input),
        },
      });
      await screen.findByText('my cat is Mo');

      await user.click(forgetButton('my bus is the 42'));
      await screen.findByText('Forgotten.');
      expect(scroll).not.toHaveBeenCalled();

      await user.click(forgetButton('my cat is Mo'));
      const words = await screen.findByText(
        'The memory could not be saved, so nothing was forgotten. Try again in a moment.',
      );
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
      expect(scroll.mock.contexts[0]).toContainElement(words);
      h.stop();
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('moves the focus to the row before when the last row was forgotten, and to the heading when none is left', async () => {
    const user = userEvent.setup();
    const held = holding([TEA, CAT]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');

    await user.click(forgetButton('my cat is Mo'));
    await waitFor(() => expect(rowOf('I take tea without sugar')).toHaveFocus());

    await user.click(forgetButton('I take tea without sugar'));
    await waitFor(() => expect(heading()).toHaveFocus());
    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    h.stop();
  });

  it('says "Forgotten." again for the next memory that is forgotten', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([TEA, CAT, BUS]).handlers });
    await screen.findByText('my cat is Mo');

    await user.click(forgetButton('my cat is Mo'));
    const first = await screen.findByText('Forgotten.');
    await user.click(forgetButton('my bus is the 42'));

    await waitFor(() => expect(screen.queryByText('my bus is the 42')).toBeNull());
    const second = screen.getByText('Forgotten.');
    expect(second).not.toBe(first);
    h.stop();
  });

  // p5 delta review P1: the answer says that an older copy of the file is still on the disk, and the user is told, as the bar tells them.
  it('says that an older copy of the memory file is still on this PC, as a warning in place of "Forgotten.", when the answer says so, and the row is gone and the focus moved as for any forget', async () => {
    const user = userEvent.setup();
    const held = holding([TEA, CAT, BUS]);
    held.main.leftover = true;
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');

    await user.click(forgetButton('my cat is Mo'));

    const warning = await screen.findByText(`Forgotten, but ${OLDER_COPY}`);
    expect(warning.closest('[role="status"]')).not.toBeNull();
    expect(warning).not.toHaveTextContent('my cat');
    expect(screen.queryByText('Forgotten.')).toBeNull();
    expect(screen.queryByText('my cat is Mo')).toBeNull();
    await waitFor(() => expect(rowOf('my bus is the 42')).toHaveFocus());
    expect(h.inputsOf('memory:forget')).toEqual([{ id: 'mem-cat-0001', version: 7 }]);
    h.stop();
  });

  it('says only "Forgotten." when the answer does not say that an older copy stands, and nothing of one', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([TEA, CAT]).handlers });
    await screen.findByText('my cat is Mo');

    await user.click(forgetButton('my cat is Mo'));

    expect(await screen.findByText('Forgotten.')).toBeInTheDocument();
    expect(screen.queryByText(/older copy/)).toBeNull();
    h.stop();
  });

  it('takes the warning away when the next memory is forgotten, and says "Forgotten." if no older copy stands then', async () => {
    const user = userEvent.setup();
    const held = holding([TEA, CAT, BUS]);
    held.main.leftover = true;
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');
    await user.click(forgetButton('my cat is Mo'));
    await screen.findByText(`Forgotten, but ${OLDER_COPY}`);

    held.main.leftover = false;
    await user.click(forgetButton('my bus is the 42'));

    expect(await screen.findByText('Forgotten.')).toBeInTheDocument();
    expect(screen.queryByText(/older copy/)).toBeNull();
    h.stop();
  });

  /** The refusals that have a sentence of their own; each of the others that the memory can give has the one that says only that it was not done. */
  const OWN_WORDS = new Map<MemoryRefusal, string>([
    ['stale', 'That changed in the meantime. The list is up to date now.'],
    ['not-found', 'That was already forgotten.'],
    ['private', 'Nothing is forgotten in a private session. Try again when it ends.'],
    [
      'read-only',
      'Read-only mode is on (Settings > Guardian), so nothing was forgotten. Turn it off there and try again.',
    ],
    ['locked', 'Beekeeper cannot open its memory, so nothing was forgotten.'],
    ['damaged', 'The memory file is damaged, so nothing was forgotten.'],
    [
      'unavailable',
      'Another program may be using the memory file, so nothing was forgotten. Try again in a moment.',
    ],
    [
      'write-failed',
      'The memory could not be saved, so nothing was forgotten. Try again in a moment.',
    ],
    ['unknown-outcome', 'I am not sure that was forgotten. Check the list.'],
  ]);
  const REFUSALS = MEMORY_REFUSALS.map((reason): [MemoryRefusal, string] => [
    reason,
    OWN_WORDS.get(reason) ?? 'That could not be done. Check the list.',
  ]);

  it.each(REFUSALS)(
    'says in words that it was not done when the reason is %s, asks the list again and does not say "Forgotten."',
    async (reason, words) => {
      const user = userEvent.setup();
      const held = holding([CAT]);
      const h = await mount({
        handlers: { ...held.handlers, 'memory:forget': () => ({ ok: false, reason }) },
      });
      await screen.findByText('my cat is Mo');

      await user.click(forgetButton('my cat is Mo'));

      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(h.inputsOf('memory:view')).toHaveLength(2);
      expect(screen.queryByText('Forgotten.')).toBeNull();
      expect(screen.getByText('my cat is Mo')).toBeInTheDocument();
      h.stop();
    },
  );

  it('shows the list as it is now after a forget that was stale, and sends the new version at the next one', async () => {
    const user = userEvent.setup();
    const held = holding([CAT]);
    let stale = true;
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forget': () => {
          if (!stale) return { ok: true };
          stale = false;
          // Somebody changed the text meanwhile: the memory has a new version.
          held.main.view = view({
            items: [{ ...CAT, version: 8, text: 'my cat is Mo, and he is old' }],
          });
          return { ok: false, reason: 'stale' };
        },
      },
    });
    await screen.findByText('my cat is Mo');

    await user.click(forgetButton('my cat is Mo'));
    expect(await screen.findByText('my cat is Mo, and he is old')).toBeInTheDocument();
    await user.click(forgetButton('my cat is Mo, and he is old'));

    expect(h.inputsOf('memory:forget')).toEqual([
      { id: 'mem-cat-0001', version: 7 },
      { id: 'mem-cat-0001', version: 8 },
    ]);
    h.stop();
  });

  it('says that it is not sure when the request itself fails, asks the list again and logs the kind of failure and not a word of the memory', async () => {
    const user = userEvent.setup();
    const held = holding([CAT]);
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forget': () => {
          throw new Error('Error: the memory said my cat is Mo and then stopped');
        },
      },
    });
    await screen.findByText('my cat is Mo');

    await user.click(forgetButton('my cat is Mo'));

    expect(
      await screen.findByText('I am not sure that was forgotten. Check the list.'),
    ).toBeInTheDocument();
    expect(h.inputsOf('memory:view')).toHaveLength(2);
    expect(JSON.stringify(h.inputsOf('app:log'))).not.toContain('my cat');
    h.stop();
  });
});

const CHANGED_WHILE_DECIDING =
  'The memory changed while you were deciding, so the question was closed. The list is up to date now: forget all again if you still want to.';

/** The button that says yes in the question about forgetting `count` things. */
const confirmButton = (count: number): HTMLElement =>
  within(screen.getByRole('group', { name: new RegExp(`Forget all ${count} things`) })).getByRole(
    'button',
    { name: 'Forget all' },
  );

describe('Memory page: forgetting all of it', () => {
  it('is disabled when there is nothing to forget', async () => {
    const empty = await mount({ handlers: { 'memory:view': () => view({ state: 'absent' }) } });
    expect(await screen.findByRole('button', { name: 'Forget all' })).toBeDisabled();
    empty.stop();
  });

  it('puts the focus on the heading when a private session takes the open question away from under it (c-ui 204212 F1)', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT, TEA]).handlers });
    await user.click(await screen.findByRole('button', { name: 'Forget all' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();

    h.emit('guardian:state', { privateSession: true });

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
    expect(screen.getByRole('heading', { name: 'What Beekeeper remembers' })).toHaveFocus();
    h.stop();
  });

  it('is disabled in a private session, like the Forget buttons, and says that nothing is forgotten meanwhile', async () => {
    const h = await mount({ handlers: holding([CAT, TEA], { private: true }).handlers });

    expect(
      await screen.findByText(
        'A private session is on: nothing is remembered or forgotten until it ends.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forget all' })).toBeDisabled();
    expect(forgetButton('my cat is Mo')).toBeDisabled();
    expect(forgetButton('I take tea without sugar')).toBeDisabled();
    h.stop();
  });

  it('says nothing of a private session when there is none, and takes the note away when it ends', async () => {
    const held = holding([CAT], { private: true });
    const h = await mount({ handlers: held.handlers });
    await screen.findByText(/A private session is on/);

    // As the main process sends it when the session ends (the memory publishes nothing then): the state of the session, and only that.
    h.emit('guardian:state', { privateSession: false });

    await waitFor(() => expect(screen.queryByText(/A private session is on/)).toBeNull());
    expect(forgetButton('my cat is Mo')).toBeEnabled();
    expect(h.inputsOf('memory:view')).toHaveLength(1);
    h.stop();
  });

  it('asks first: the button turns into the question, with the focus on Cancel, and nothing is sent until it is answered', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT, TEA]).handlers });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));

    const question = screen.getByRole('group', {
      name: 'Forget all 2 things? This cannot be undone.',
    });
    expect(within(question).getByRole('button', { name: 'Forget all' })).toBeInTheDocument();
    expect(within(question).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(h.inputsOf('memory:forgetAll')).toEqual([]);
    h.stop();
  });

  it('asks about the one thing that is kept in words that fit one thing', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT]).handlers });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));

    expect(
      screen.getByRole('group', {
        name: 'Forget the one thing that is kept? This cannot be undone.',
      }),
    ).toBeInTheDocument();
    h.stop();
  });

  it('withdraws the question when a private session begins while it is asked, and leaves nothing to press', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT, TEA]).handlers });
    await screen.findByText('my cat is Mo');
    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    expect(screen.getByRole('group', { name: /Forget all 2 things/ })).toBeInTheDocument();

    // As the main process sends it when a session begins (the memory publishes nothing then): the state of the session, and only that.
    h.emit('guardian:state', { privateSession: true });

    await waitFor(() => expect(screen.queryByRole('group', { name: /Forget all/ })).toBeNull());
    expect(screen.getByRole('button', { name: 'Forget all' })).toBeDisabled();
    expect(h.inputsOf('memory:forgetAll')).toEqual([]);
    h.stop();
  });

  it('sends the request to forget all once when the button that confirms it is pressed twice', async () => {
    const user = userEvent.setup();
    const release = gate();
    const held = holding([CAT, TEA]);
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forgetAll': async () => {
          await release.promise;
          held.main.view = { ...held.main.view, items: [] };
          return { ok: true };
        },
      },
    });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    await user.dblClick(
      within(screen.getByRole('group', { name: /Forget all 2 things/ })).getByRole('button', {
        name: 'Forget all',
      }),
    );
    release.open();

    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    expect(h.inputsOf('memory:forgetAll')).toEqual([
      { confirm: true, snapshot: snapshotOf([CAT, TEA]) },
    ]);
    h.stop();
  });

  it('gives the request up on Cancel, and on Escape, and the focus goes back to the button', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT, TEA]).handlers });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: /Forget all/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Forget all' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: /Forget all/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Forget all' })).toHaveFocus();

    expect(h.inputsOf('memory:forgetAll')).toEqual([]);
    expect(screen.getByText('my cat is Mo')).toBeInTheDocument();
    h.stop();
  });

  it('gives the request up on Escape from the button that confirms it, too', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT, TEA]).handlers });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    await user.tab({ shift: true });
    expect(
      within(screen.getByRole('group', { name: /Forget all 2 things/ })).getByRole('button', {
        name: 'Forget all',
      }),
    ).toHaveFocus();
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('group', { name: /Forget all/ })).toBeNull();
    expect(h.inputsOf('memory:forgetAll')).toEqual([]);
    h.stop();
  });

  it('forgets everything with a confirmed request, says so, and leaves the focus on the heading', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT, TEA, BUS]).handlers });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    await user.click(
      within(screen.getByRole('group', { name: /Forget all 3 things/ })).getByRole('button', {
        name: 'Forget all',
      }),
    );

    expect(h.inputsOf('memory:forgetAll')).toEqual([
      { confirm: true, snapshot: snapshotOf([CAT, TEA, BUS]) },
    ]);
    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    expect(screen.getByText('Everything was forgotten.').closest('[role="status"]')).not.toBeNull();
    await waitFor(() => expect(heading()).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Forget all' })).toBeDisabled();
    expect(screen.queryByText(/older copy/)).toBeNull();
    h.stop();
  });

  it('says that an older copy of the memory file is still on this PC, as a warning in place of "Everything was forgotten.", when the answer says so, and the list is empty and the focus on the heading as for any forget all', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA, BUS]);
    held.main.leftover = true;
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    await user.click(confirmButton(3));

    const warning = await screen.findByText(`Everything was forgotten, but ${OLDER_COPY}`);
    expect(warning.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText('Everything was forgotten.')).toBeNull();
    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    await waitFor(() => expect(heading()).toHaveFocus());
    expect(h.inputsOf('memory:forgetAll')).toEqual([
      { confirm: true, snapshot: snapshotOf([CAT, TEA, BUS]) },
    ]);
    h.stop();
  });

  // p5-code-review P0 #5: the page confirms the list that it shows, and what was kept after that list was shown is not forgotten unseen.
  it('forgets nothing, says that the memory changed, and shows the list as it is now, when something was kept after the list that the user confirmed was shown', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    // The assistant keeps one more while the question is open, and the page has not been told yet.
    held.main.view = { ...held.main.view, items: [...held.main.view.items, BUS] };
    await user.click(
      within(screen.getByRole('group', { name: /Forget all 2 things/ })).getByRole('button', {
        name: 'Forget all',
      }),
    );

    expect(
      await screen.findByText(
        /The memory changed while you were deciding, so nothing was forgotten/,
      ),
    ).toBeInTheDocument();
    expect(h.inputsOf('memory:forgetAll')).toEqual([
      { confirm: true, snapshot: snapshotOf([CAT, TEA]) },
    ]);
    expect(await screen.findByText('my bus is the 42')).toBeInTheDocument();
    expect(held.main.view.items).toHaveLength(3);
    // With the list that it shows now, the user can decide again.
    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    await user.click(
      within(screen.getByRole('group', { name: /Forget all 3 things/ })).getByRole('button', {
        name: 'Forget all',
      }),
    );
    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    expect(h.inputsOf('memory:forgetAll')[1]).toEqual({
      confirm: true,
      snapshot: snapshotOf([CAT, TEA, BUS]),
    });
    h.stop();
  });

  // p5 delta review P0: the page is told that the memory changed while the question is open (the test above withholds that), and what is pressed then
  // must never be the forgetting of a list that the user was not asked about.
  it('never forgets a list that the user was not asked about: whatever is pressed after the memory changed, the request does not carry the new list', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');
    await user.click(screen.getByRole('button', { name: 'Forget all' }));

    held.main.view = { ...held.main.view, items: [...held.main.view.items, BUS] };
    h.emit('memory:changed', { ...held.main.view, snapshot: snapshotOf(held.main.view.items) });
    await screen.findByText('my bus is the 42');
    for (const button of screen.queryAllByRole('button', { name: 'Forget all' })) {
      if (button.closest('[role="group"]') !== null) await user.click(button);
    }

    // Whatever was sent is about the list that the user was asked about, never about the new one.
    for (const sent of h.inputsOf('memory:forgetAll')) {
      expect(sent).toEqual({ confirm: true, snapshot: snapshotOf([CAT, TEA]) });
    }
    expect(held.main.view.items).toHaveLength(3);
    h.stop();
  });

  it('withdraws the question when the memory changes while it is asked: nothing is sent, nothing is left to press, the focus is back on the button, and it says that the memory changed', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');
    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    expect(screen.getByRole('group', { name: /Forget all 2 things/ })).toBeInTheDocument();

    held.main.view = { ...held.main.view, items: [...held.main.view.items, BUS] };
    h.emit('memory:changed', { ...held.main.view, snapshot: snapshotOf(held.main.view.items) });

    const said = await screen.findByText(CHANGED_WHILE_DECIDING);
    expect(said.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('group', { name: /Forget/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Forget all' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Forget all' })).toHaveFocus();
    expect(screen.getByText('my bus is the 42')).toBeInTheDocument();
    expect(h.inputsOf('memory:forgetAll')).toEqual([]);
    expect(held.main.view.items).toHaveLength(3);

    // With the list that it shows now, the user can decide again, and the new question is about that list.
    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    await user.click(confirmButton(3));
    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    expect(h.inputsOf('memory:forgetAll')).toEqual([
      { confirm: true, snapshot: snapshotOf([CAT, TEA, BUS]) },
    ]);
    h.stop();
  });

  it('withdraws the question when a memory is changed and none is added or forgotten, because the list is not the one that was asked about', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');
    await user.click(screen.getByRole('button', { name: 'Forget all' }));

    held.main.view = {
      ...held.main.view,
      items: [TEA, { ...CAT, version: CAT.version + 1, text: 'my cat is Mo, the old one' }],
    };
    h.emit('memory:changed', { ...held.main.view, snapshot: snapshotOf(held.main.view.items) });

    expect(await screen.findByText(CHANGED_WHILE_DECIDING)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /Forget/ })).toBeNull();
    expect(h.inputsOf('memory:forgetAll')).toEqual([]);
    h.stop();
  });

  it('keeps the question when the memory says something that is not a change of the list, and the request carries the snapshot that it was asked about', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');
    await user.click(screen.getByRole('button', { name: 'Forget all' }));

    // The switch was turned off meanwhile: the memory says so, and says the same list.
    h.emit('memory:changed', {
      ...held.main.view,
      enabled: false,
      snapshot: snapshotOf(held.main.view.items),
    });

    expect(screen.getByRole('group', { name: /Forget all 2 things/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(confirmButton(2));
    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    expect(h.inputsOf('memory:forgetAll')).toEqual([
      { confirm: true, snapshot: snapshotOf([CAT, TEA]) },
    ]);
    expect(screen.queryByText(CHANGED_WHILE_DECIDING)).toBeNull();
    h.stop();
  });

  it('does not withdraw the question for the change that its own request makes, which the main process publishes before it answers, and says nothing of a change', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA]);
    const forgetAll = held.handlers['memory:forgetAll'];
    if (forgetAll === undefined) throw new Error('holding() has no forget all');
    const publish: Array<() => void> = [];
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forgetAll': async (input) => {
          const answer = await forgetAll(input);
          // As the main process does: the change is published before the request is answered.
          for (const send of publish) send();
          return answer;
        },
      },
    });
    publish.push(() =>
      h.emit('memory:changed', { ...held.main.view, snapshot: snapshotOf(held.main.view.items) }),
    );
    await screen.findByText('my cat is Mo');
    await user.click(screen.getByRole('button', { name: 'Forget all' }));

    await user.click(confirmButton(2));

    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    expect(screen.getByText('Everything was forgotten.')).toBeInTheDocument();
    expect(screen.queryByText(CHANGED_WHILE_DECIDING)).toBeNull();
    expect(h.inputsOf('memory:forgetAll')).toEqual([
      { confirm: true, snapshot: snapshotOf([CAT, TEA]) },
    ]);
    h.stop();
  });

  it('leaves the focus where the user has put it when it withdraws the question', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');
    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    // The user goes back from the question to the list, without answering it.
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(forgetButton('my cat is Mo')).toHaveFocus();

    held.main.view = { ...held.main.view, items: [...held.main.view.items, BUS] };
    h.emit('memory:changed', { ...held.main.view, snapshot: snapshotOf(held.main.view.items) });

    expect(await screen.findByText(CHANGED_WHILE_DECIDING)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /Forget/ })).toBeNull();
    expect(forgetButton('my cat is Mo')).toHaveFocus();
    h.stop();
  });

  it('says in words why it was not done, and asks the list again', async () => {
    const user = userEvent.setup();
    const held = holding([CAT, TEA]);
    const h = await mount({
      handlers: {
        ...held.handlers,
        'memory:forgetAll': () => ({ ok: false, reason: 'private' }),
      },
    });
    await screen.findByText('my cat is Mo');

    await user.click(screen.getByRole('button', { name: 'Forget all' }));
    await user.click(
      within(screen.getByRole('group', { name: /Forget all 2 things/ })).getByRole('button', {
        name: 'Forget all',
      }),
    );

    expect(
      await screen.findByText('Nothing is forgotten in a private session. Try again when it ends.'),
    ).toBeInTheDocument();
    expect(h.inputsOf('memory:view')).toHaveLength(2);
    expect(screen.getByText('my cat is Mo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forget all' })).toHaveFocus();
    h.stop();
  });
});

describe('Memory page: a private session that begins or ends while the page is open', () => {
  // The main process publishes the state of a private session on `guardian:state`, and publishes nothing of the memory at that moment:
  // that is what these tests emit, and never a `memory:changed`.
  const NOTE = 'A private session is on: nothing is remembered or forgotten until it ends.';

  it('begins: says that nothing is remembered or forgotten, disables Forget and Forget all, and asks nothing of the memory', async () => {
    const h = await mount({ handlers: holding([CAT, TEA]).handlers });
    await screen.findByText('my cat is Mo');
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(forgetButton('my cat is Mo')).toBeEnabled();

    h.emit('guardian:state', { privateSession: true });

    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forget all' })).toBeDisabled();
    expect(forgetButton('my cat is Mo')).toBeDisabled();
    expect(forgetButton('I take tea without sugar')).toBeDisabled();
    expect(h.inputsOf('memory:view')).toHaveLength(1);
    h.stop();
  });

  it('follows each change of the session that comes after another', async () => {
    const h = await mount({ handlers: holding([CAT]).handlers });
    await screen.findByText('my cat is Mo');

    h.emit('guardian:state', { privateSession: true });
    await waitFor(() => expect(forgetButton('my cat is Mo')).toBeDisabled());
    h.emit('guardian:state', { privateSession: false });
    await waitFor(() => expect(forgetButton('my cat is Mo')).toBeEnabled());
    expect(screen.queryByText(NOTE)).toBeNull();
    h.emit('guardian:state', { privateSession: true });

    await waitFor(() => expect(forgetButton('my cat is Mo')).toBeDisabled());
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    h.stop();
  });

  it('goes by what the main process said last of the session, and not by a view of the memory that is older', async () => {
    const h = await mount({ handlers: holding([CAT], { private: true }).handlers });
    await screen.findByText(NOTE);

    h.emit('guardian:state', { privateSession: false });
    await waitFor(() => expect(forgetButton('my cat is Mo')).toBeEnabled());
    // A view of the memory that was made while the session was on, and that is heard after it ended.
    h.emit('memory:changed', view({ items: [CAT, TEA], private: true }));

    expect(await screen.findByText('I take tea without sugar')).toBeInTheDocument();
    expect(forgetButton('my cat is Mo')).toBeEnabled();
    expect(forgetButton('I take tea without sugar')).toBeEnabled();
    expect(screen.queryByText(NOTE)).toBeNull();
    h.stop();
  });

  it('goes by what the main process said of the session, even when that is heard before the memory has answered', async () => {
    const release = gate();
    const h = await mount({
      handlers: {
        'memory:view': async () => {
          await release.promise;
          return view({ items: [CAT], private: true });
        },
      },
    });

    h.emit('guardian:state', { privateSession: false });
    release.open();

    expect(await screen.findByText('my cat is Mo')).toBeInTheDocument();
    expect(forgetButton('my cat is Mo')).toBeEnabled();
    expect(screen.queryByText(NOTE)).toBeNull();
    h.stop();
  });
});

describe('Memory page: a memory that cannot be shown', () => {
  const START_FRESH_QUESTION =
    'Start fresh? The old memory is put aside in a folder (not deleted) and Beekeeper begins with an empty one.';

  it.each([
    [
      'locked',
      'Beekeeper cannot open its memory. It was made for another user of Windows or on another PC, so it is left as it is.',
    ],
    [
      'damaged',
      'Beekeeper cannot open its memory. The memory file is damaged, so it is left as it is.',
    ],
  ] as const)(
    'says so when the memory is %s, offers to start fresh, and lists and forgets nothing',
    async (state, words) => {
      const h = await mount({ handlers: { 'memory:view': () => view({ state }) } });

      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start fresh' })).toBeInTheDocument();
      expect(screen.queryByRole('list')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Forget all' })).toBeNull();
      h.stop();
    },
  );

  it('asks first before it starts fresh, with the focus on Cancel, and Cancel and Escape give it up', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: { 'memory:view': () => view({ state: 'locked' }) } });

    await user.click(await screen.findByRole('button', { name: 'Start fresh' }));
    const question = screen.getByRole('group', { name: START_FRESH_QUESTION });
    expect(within(question).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(h.inputsOf('memory:startFresh')).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Start fresh' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Start fresh' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Start fresh' })).toHaveFocus();
    expect(h.inputsOf('memory:startFresh')).toEqual([]);
    h.stop();
  });

  it('starts fresh with a confirmed request, shows the new memory and leaves the focus on the heading', async () => {
    const user = userEvent.setup();
    const held = holding([], { state: 'locked' });
    const h = await mount({ handlers: held.handlers });

    await user.click(await screen.findByRole('button', { name: 'Start fresh' }));
    await user.click(
      within(screen.getByRole('group', { name: START_FRESH_QUESTION })).getByRole('button', {
        name: 'Start fresh',
      }),
    );

    expect(h.inputsOf('memory:startFresh')).toEqual([{ confirm: true }]);
    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    expect(screen.queryByText(/cannot open its memory/)).toBeNull();
    expect(
      screen.getByText(/started with an empty memory/).closest('[role="status"]'),
    ).not.toBeNull();
    await waitFor(() => expect(heading()).toHaveFocus());
    h.stop();
  });

  it('says in words why starting fresh was not done, and keeps the offer', async () => {
    const user = userEvent.setup();
    const h = await mount({
      handlers: {
        'memory:view': () => view({ state: 'damaged' }),
        'memory:startFresh': () => ({ ok: false, reason: 'write-failed' }),
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Start fresh' }));
    await user.click(
      within(screen.getByRole('group', { name: START_FRESH_QUESTION })).getByRole('button', {
        name: 'Start fresh',
      }),
    );

    expect(
      await screen.findByText(
        'The old memory could not be put aside, so nothing was changed. Try again in a moment.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start fresh' })).toHaveFocus();
    h.stop();
  });

  it('says that another program may be using the file, and Try again asks again', async () => {
    const user = userEvent.setup();
    const held = holding([], { state: 'unavailable' });
    const h = await mount({ handlers: held.handlers });

    expect(
      await screen.findByText(/Another program may be using the memory file\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start fresh' })).toBeNull();

    held.main.view = view({ items: [CAT] });
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('my cat is Mo')).toBeInTheDocument();
    await waitFor(() => expect(heading()).toHaveFocus());
    expect(h.inputsOf('memory:view')).toHaveLength(2);
    h.stop();
  });

  it('keeps the focus on Try again while the memory is still not available', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([], { state: 'unavailable' }).handlers });

    await user.click(await screen.findByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(h.inputsOf('memory:view')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    h.stop();
  });

  it('says that the memory could not be asked when the request fails, and Try again asks again', async () => {
    const user = userEvent.setup();
    let asked = 0;
    const h = await mount({
      handlers: {
        'memory:view': () => {
          asked += 1;
          if (asked === 1) throw new Error('Error: no answer');
          return view({ items: [CAT] });
        },
      },
    });

    expect(
      await screen.findByText('Beekeeper could not ask its memory just now.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('my cat is Mo')).toBeInTheDocument();
    h.stop();
  });
});

/** The edit of `held`, answered when `wait` is over: a main process that is slow. */
function slowEdit(held: ReturnType<typeof holding>, wait: Promise<void>): Handlers {
  const edit = held.handlers['memory:edit'];
  if (edit === undefined) throw new Error('holding() has no edit');
  return {
    ...held.handlers,
    'memory:edit': async (input) => {
      await wait;
      return edit(input);
    },
  };
}

/** The row of the words, once the form is gone: while it is open its field holds them as text too, and a look that is too early finds the field. */
async function rowSaying(text: string): Promise<HTMLElement> {
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  // In the list, and not where two memories that use nearly the same words are pointed out under it.
  return within(screen.getByRole('list', { name: 'What Beekeeper remembers' })).getByText(text);
}

/** The page over a memory of three, with the form of the memory of `text` open. */
async function editing(text: string, handlers?: (held: ReturnType<typeof holding>) => Handlers) {
  const user = userEvent.setup();
  const held = holding([TEA, CAT, BUS]);
  const h = await mount({ handlers: handlers === undefined ? held.handlers : handlers(held) });
  await screen.findByText(text);
  await user.click(editButton(text));
  return { user, held, h };
}

const TOO_LONG = 'Keep it to one line of 300 characters at most.';

describe('Memory page: editing one memory', () => {
  it('turns the row into a form that holds its words, with the focus in the field after them, and Save and Cancel, and the other rows as they were', async () => {
    const caret = vi.spyOn(HTMLTextAreaElement.prototype, 'setSelectionRange');
    const { h } = await editing('my cat is Mo');

    expect(field()).toHaveValue('my cat is Mo');
    expect(field()).toHaveFocus();
    // jsdom puts the caret after the words by itself; a browser puts it at the beginning of a field that it did not just fill.
    expect(caret).toHaveBeenCalledWith('my cat is Mo'.length, 'my cat is Mo'.length);
    const row = field().closest('li') as HTMLElement;
    expect(within(row).getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit: my cat is Mo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Forget: my cat is Mo' })).toBeNull();
    expect(screen.getByText('I take tea without sugar')).toBeInTheDocument();
    expect(editButton('my bus is the 42')).toBeEnabled();
    expect(h.inputsOf('memory:edit')).toEqual([]);
    h.stop();
  });

  it('is done with the keyboard alone: Tab to Edit, Enter, type, Enter, and the focus is on the Edit button of the row, which names the new words', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([TEA, CAT, BUS]).handlers });
    await screen.findByText('my cat is Mo');

    // The two switches, the Edit and the Forget button of the first row, then the Edit button of the cat.
    for (let step = 0; step < 5; step += 1) await user.tab();
    expect(editButton('my cat is Mo')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(field()).toHaveFocus();
    await user.keyboard(', and he is old');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(editButton('my cat is Mo, and he is old')).toHaveFocus());
    expect(h.inputsOf('memory:edit')).toEqual([
      { id: 'mem-cat-0001', version: 7, text: 'my cat is Mo, and he is old' },
    ]);
    expect(screen.queryByRole('textbox')).toBeNull();
    h.stop();
  });

  it('sends the id, the version that the row was shown with and the words without the blanks at their ends', async () => {
    const { user, h } = await editing('my cat is Mo');

    await user.clear(field());
    await user.type(field(), '  my cat is Mo, the old one  ');
    await user.click(saveButton());

    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(h.inputsOf('memory:edit')).toEqual([
      { id: 'mem-cat-0001', version: 7, text: 'my cat is Mo, the old one' },
    ]);
    h.stop();
  });

  it('shows the new words, says "Saved." without any of them, and puts the focus on the Edit button of that row', async () => {
    const { user, h } = await editing('my cat is Mo');

    await user.type(field(), ', the old one');
    await user.click(saveButton());

    expect(await rowSaying('my cat is Mo, the old one')).toBeInTheDocument();
    expect(screen.queryByText('my cat is Mo')).toBeNull();
    const said = screen.getByText('Saved.');
    expect(said.closest('[role="status"]')).not.toBeNull();
    for (const region of screen.getAllByRole('status')) {
      expect(region).not.toHaveTextContent('my cat');
    }
    await waitFor(() => expect(editButton('my cat is Mo, the old one')).toHaveFocus());
    expect(h.inputsOf('memory:view')).toHaveLength(2);
    h.stop();
  });

  it('says "Saved." again for the next memory that is saved', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.type(field(), '!');
    await user.click(saveButton());
    const first = await screen.findByText('Saved.');

    await user.click(editButton('my bus is the 42'));
    await user.type(field(), '!');
    await user.click(saveButton());

    await waitFor(() => expect(screen.getByText('my bus is the 42!')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Saved.')).not.toBe(first));
    h.stop();
  });

  it('gives the edit up on Escape: nothing is sent, the row has its words, and the focus is on its Edit button', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.type(field(), ' and more');

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('my cat is Mo')).toBeInTheDocument();
    await waitFor(() => expect(editButton('my cat is Mo')).toHaveFocus());
    expect(h.inputsOf('memory:edit')).toEqual([]);
    h.stop();
  });

  it('gives the edit up on Cancel, in the same way', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.type(field(), ' and more');

    await user.click(cancelButton());

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('my cat is Mo')).toBeInTheDocument();
    await waitFor(() => expect(editButton('my cat is Mo')).toHaveFocus());
    expect(h.inputsOf('memory:edit')).toEqual([]);
    h.stop();
  });

  it('gives the edit up on Escape from Save and from Cancel, too', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.tab();
    expect(saveButton()).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(editButton('my cat is Mo')).toHaveFocus());

    await user.click(editButton('my cat is Mo'));
    await user.tab();
    await user.tab();
    expect(cancelButton()).toHaveFocus();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(editButton('my cat is Mo')).toHaveFocus());
    expect(h.inputsOf('memory:edit')).toEqual([]);
    h.stop();
  });

  it('saves on Enter, and does nothing on Shift+Enter or Ctrl+Enter, since the words are one line', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.type(field(), '!');

    await user.keyboard('{Shift>}{Enter}{/Shift}');
    await user.keyboard('{Control>}{Enter}{/Control}');

    expect(field()).toHaveValue('my cat is Mo!');
    expect(h.inputsOf('memory:edit')).toEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(h.inputsOf('memory:edit')).toHaveLength(1));
    h.stop();
  });

  it('neither saves nor gives up while a word is still being composed: Enter and Escape belong to the composition then', async () => {
    const { h } = await editing('my cat is Mo');

    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true });

    expect(h.inputsOf('memory:edit')).toEqual([]);
    expect(field()).toBeInTheDocument();
    h.stop();
  });

  it('keeps the words on one line: a line break that is pasted is a space', async () => {
    const { user, h } = await editing('my cat is Mo');

    await user.clear(field());
    await user.paste('my cat\nis Mo\r\n\r\nand old');

    expect(field()).toHaveValue('my cat is Mo and old');
    h.stop();
  });

  it('shows words that hold markup, a link or marks of direction as they are, in the field', async () => {
    const odd = '<b>cat</b> **is** [Mo](javascript:alert(1)) \u202eoM';
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([item('mem-odd-0009', odd)]).handlers });
    await screen.findByText(odd);

    await user.click(editButton(odd));

    expect(field()).toHaveValue(odd);
    expect(document.querySelector('b')).toBeNull();
    h.stop();
  });

  it('sends nothing when the words are the same once the blanks at their ends are cut: the form closes, and nothing is said to have been saved', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.type(field(), '   ');

    await user.click(saveButton());

    expect(h.inputsOf('memory:edit')).toEqual([]);
    expect(screen.queryByRole('textbox')).toBeNull();
    await waitFor(() => expect(editButton('my cat is Mo')).toHaveFocus());
    expect(screen.queryByText('Saved.')).toBeNull();
    h.stop();
  });

  it('does not let empty or blank words be saved: Save is disabled, and Enter sends nothing', async () => {
    const { user, h } = await editing('my cat is Mo');

    await user.clear(field());
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText('0 / 300')).toBeInTheDocument();
    await user.type(field(), '   ');
    expect(saveButton()).toBeDisabled();
    await user.keyboard('{Enter}');

    expect(h.inputsOf('memory:edit')).toEqual([]);
    expect(field()).toBeInTheDocument();
    h.stop();
  });

  it('counts the characters as a person counts them: 300 emoji fit, and 301 do not, and Save and Enter do nothing then', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.clear(field());

    await user.paste('😀'.repeat(300));
    expect(screen.getByText('300 / 300')).toBeInTheDocument();
    expect(screen.getByText('300 of 300 characters')).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    expect(screen.queryByText(TOO_LONG)).toBeNull();
    expect(field()).toBeValid();

    await user.paste('😀');
    expect(screen.getByText('301 / 300')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(TOO_LONG);
    expect(saveButton()).toBeDisabled();
    expect(field()).toBeInvalid();
    await user.keyboard('{Enter}');
    expect(h.inputsOf('memory:edit')).toEqual([]);

    await user.clear(field());
    await user.paste('😀'.repeat(300));
    expect(screen.queryByText(TOO_LONG)).toBeNull();
    expect(field()).toBeValid();
    expect(saveButton()).toBeEnabled();
    h.stop();
  });

  it('counts the words that will be kept: the blanks at their ends are not counted', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.clear(field());

    await user.paste(`  ${'a'.repeat(300)}  `);

    expect(screen.getByText('300 / 300')).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(h.inputsOf('memory:edit')).toHaveLength(1));
    expect(h.inputsOf('memory:edit')).toEqual([
      { id: 'mem-cat-0001', version: 7, text: 'a'.repeat(300) },
    ]);
    h.stop();
  });

  it('shows that it is saving while it waits: the field is read-only, a second Save sends nothing, and the Edit buttons of the other rows can still be used', async () => {
    const release = gate();
    const { user, h } = await editing('my cat is Mo', (held) => slowEdit(held, release.promise));
    await user.type(field(), '!');

    await user.click(saveButton());

    expect(field()).toHaveAttribute('readonly');
    const busy = screen.getByRole('button', { name: 'Saving...' });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(cancelButton()).toHaveAttribute('aria-disabled', 'true');
    expect(editButton('I take tea without sugar')).toBeEnabled();
    await user.click(busy);
    await user.keyboard('{Enter}');
    expect(h.inputsOf('memory:edit')).toHaveLength(1);

    release.open();
    expect(await rowSaying('my cat is Mo!')).toBeInTheDocument();
    expect(h.inputsOf('memory:edit')).toHaveLength(1);
    h.stop();
  });

  it('does not give the edit up while it is being saved: Escape and Cancel wait for the answer', async () => {
    const release = gate();
    const { user, h } = await editing('my cat is Mo', (held) => slowEdit(held, release.promise));
    await user.type(field(), '!');
    await user.click(saveButton());

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.keyboard('{Escape}');

    expect(field()).toBeInTheDocument();
    release.open();
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(h.inputsOf('memory:edit')).toHaveLength(1);
    h.stop();
  });

  it('is walked by Tab through the field, Save and Cancel, and then the Edit button of the next row', async () => {
    const { user, h } = await editing('my cat is Mo');
    expect(field()).toHaveFocus();

    await user.tab();
    expect(saveButton()).toHaveFocus();
    await user.tab();
    expect(cancelButton()).toHaveFocus();
    await user.tab();
    expect(editButton('my bus is the 42')).toHaveFocus();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(saveButton()).toHaveFocus();
    h.stop();
  });

  it('names its field and its count, describes the field by the count, and uses no id twice', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.type(field(), '!');

    expect(field()).toHaveAccessibleDescription(/13 of 300 characters/);
    for (const control of [...screen.getAllByRole('button'), ...screen.getAllByRole('textbox')]) {
      expect(control).toHaveAccessibleName();
    }
    const ids = Array.from(document.querySelectorAll('[id]')).map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const element of document.querySelectorAll('[aria-describedby]')) {
      for (const id of (element.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .filter(Boolean)) {
        expect(document.getElementById(id)).not.toBeNull();
      }
    }
    h.stop();
  });
});

describe('Memory page: an edit that is not saved', () => {
  /** The refusals that have a sentence of their own; each of the others that the memory can give has the one that says only that it was not done. */
  const OWN_WORDS = new Map<MemoryRefusal, string>([
    [
      'secret',
      'That looks like a password, a PIN or a key. Beekeeper does not keep those, so nothing was changed. Take it out of the words and save again.',
    ],
    ['invalid', 'Keep it to one line of 300 characters at most.'],
    ['full', 'The memory file is full. Forget something first.'],
    ['private', 'Nothing is changed in a private session. Try again when it ends.'],
    [
      'read-only',
      'Read-only mode is on (Settings > Guardian), so nothing was changed. Turn it off there and try again.',
    ],
    ['locked', 'Beekeeper cannot open its memory, so nothing was changed.'],
    ['damaged', 'The memory file is damaged, so nothing was changed.'],
    [
      'unavailable',
      'Another program may be using the memory file, so nothing was changed. Try again in a moment.',
    ],
    [
      'write-failed',
      'The memory could not be saved, so nothing was changed. Try again in a moment.',
    ],
    ['unknown-outcome', 'I am not sure that was saved. Check the list.'],
  ]);
  /** The reasons after which the form stays: the two after which it closes have a test of their own. */
  const REFUSALS = MEMORY_REFUSALS.filter(
    (reason) => reason !== 'stale' && reason !== 'not-found',
  ).map((reason): [MemoryRefusal, string] => [
    reason,
    OWN_WORDS.get(reason) ?? 'That could not be done. Check the list.',
  ]);

  it.each(REFUSALS)(
    'keeps the form and the words of the user when the reason is %s, says why under the field, asks the list again and does not say "Saved."',
    async (reason, words) => {
      const { user, h } = await editing('my cat is Mo', (held) => ({
        ...held.handlers,
        'memory:edit': () => ({ ok: false, reason }),
      }));
      await user.clear(field());
      await user.type(field(), 'my pin is 4921');

      await user.keyboard('{Enter}');

      const said = await screen.findByText(words);
      expect(said.closest('li')).toBe(field().closest('li'));
      expect(said.closest('[role="alert"]')).not.toBeNull();
      expect(field()).toHaveValue('my pin is 4921');
      expect(field()).toHaveFocus();
      if (reason === 'secret' || reason === 'invalid') expect(field()).toBeInvalid();
      else expect(field()).toBeValid();
      await waitFor(() => expect(h.inputsOf('memory:view')).toHaveLength(2));
      expect(screen.queryByText('Saved.')).toBeNull();
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
      for (const alert of screen.getAllByRole('alert')) expect(alert).not.toHaveTextContent('4921');
      for (const region of screen.getAllByRole('status')) {
        expect(region).not.toHaveTextContent('4921');
        expect(region).not.toHaveTextContent('my cat');
      }
      h.stop();
    },
  );

  it('puts the focus back in the field after a refusal, also when Save was pressed with the pointer', async () => {
    const { user, h } = await editing('my cat is Mo', (held) => ({
      ...held.handlers,
      'memory:edit': () => ({ ok: false, reason: 'secret' }),
    }));
    await user.type(field(), ' pin 4921');

    await user.click(saveButton());

    await screen.findByText(/That looks like a password/);
    expect(field()).toHaveFocus();
    h.stop();
  });

  it('describes the field by the words that say why, and saves again when the words are changed', async () => {
    let refuse = true;
    const { user, h } = await editing('my cat is Mo', (held) => {
      const edit = held.handlers['memory:edit'];
      return {
        ...held.handlers,
        'memory:edit': (input) => {
          if (refuse && edit !== undefined) {
            refuse = false;
            return { ok: false, reason: 'secret' };
          }
          return edit === undefined ? { ok: false, reason: 'invalid' } : edit(input);
        },
      };
    });
    await user.clear(field());
    await user.type(field(), 'my pin is 4921');
    await user.keyboard('{Enter}');
    await screen.findByText(/That looks like a password/);
    expect(field()).toHaveAccessibleDescription(/That looks like a password/);

    await user.clear(field());
    await user.type(field(), 'my cat is called Mo');
    await user.keyboard('{Enter}');

    expect(await rowSaying('my cat is called Mo')).toBeInTheDocument();
    expect(screen.queryByText(/That looks like a password/)).toBeNull();
    expect(h.inputsOf('memory:edit')).toHaveLength(2);
    h.stop();
  });

  it('closes the form after a stale answer, says so, shows the list as it is now, and puts the focus on the Edit button of the row; the next edit is of the version that it shows', async () => {
    let stale = true;
    const { user, h } = await editing('my cat is Mo', (held) => {
      const edit = held.handlers['memory:edit'];
      return {
        ...held.handlers,
        'memory:edit': (input) => {
          if (!stale && edit !== undefined) return edit(input);
          stale = false;
          // Somebody changed the words meanwhile: the memory has a new version.
          held.main.view = view({
            items: [TEA, { ...CAT, version: 8, text: 'my cat is Mo, and he is old' }, BUS],
          });
          return { ok: false, reason: 'stale' };
        },
      };
    });
    await user.type(field(), '!');

    await user.keyboard('{Enter}');

    expect(
      await screen.findByText('That changed in the meantime. The list is up to date now.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(await screen.findByText('my cat is Mo, and he is old')).toBeInTheDocument();
    await waitFor(() => expect(editButton('my cat is Mo, and he is old')).toHaveFocus());
    expect(screen.queryByText('Saved.')).toBeNull();

    await user.click(editButton('my cat is Mo, and he is old'));
    expect(
      screen.queryByText('That changed in the meantime. The list is up to date now.'),
    ).toBeNull();
    await user.type(field(), '!');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(h.inputsOf('memory:edit')).toHaveLength(2));
    expect(h.inputsOf('memory:edit')).toEqual([
      { id: 'mem-cat-0001', version: 7, text: 'my cat is Mo!' },
      { id: 'mem-cat-0001', version: 8, text: 'my cat is Mo, and he is old!' },
    ]);
    h.stop();
  });

  it('closes the form after "not found", says that it was already forgotten, and moves the focus to the row that takes its place', async () => {
    const { user, h } = await editing('my cat is Mo', (held) => ({
      ...held.handlers,
      'memory:edit': () => {
        held.main.view = {
          ...held.main.view,
          items: held.main.view.items.filter((one) => one.id !== 'mem-cat-0001'),
        };
        return { ok: false, reason: 'not-found' };
      },
    }));
    await user.type(field(), '!');

    await user.keyboard('{Enter}');

    expect(await screen.findByText('That was already forgotten.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('my cat is Mo')).toBeNull());
    expect(screen.queryByRole('textbox')).toBeNull();
    await waitFor(() => expect(rowOf('my bus is the 42')).toHaveFocus());
    // No form is left open where it cannot be seen: another memory can be edited at once, and nothing says that an edit is open.
    await user.click(editButton('my bus is the 42'));
    expect(field()).toHaveValue('my bus is the 42');
    expect(screen.queryByText('Save or cancel the edit that is open first.')).toBeNull();
    h.stop();
  });

  it('says that it is not sure when the request itself fails, keeps the form and the words, asks the list again and logs the kind of failure and not a word', async () => {
    const { user, h } = await editing('my cat is Mo', (held) => ({
      ...held.handlers,
      'memory:edit': () => {
        throw new Error('Error: the memory said my cat is Mo and then stopped');
      },
    }));
    await user.type(field(), ' and more');

    await user.keyboard('{Enter}');

    expect(
      await screen.findByText('I am not sure that was saved. Check the list.'),
    ).toBeInTheDocument();
    expect(field()).toHaveValue('my cat is Mo and more');
    await waitFor(() => expect(h.inputsOf('memory:view')).toHaveLength(2));
    expect(h.inputsOf('app:log')).toHaveLength(1);
    expect(JSON.stringify(h.inputsOf('app:log'))).not.toContain('my cat');
    h.stop();
  });
});

describe('Memory page: one form at a time, and a memory that goes', () => {
  it('closes a form that nothing was typed in when the Edit button of another row is pressed, and opens that one', async () => {
    const { user, h } = await editing('my cat is Mo');

    await user.click(editButton('my bus is the 42'));

    const fields = screen.getAllByRole('textbox');
    expect(fields).toHaveLength(1);
    expect(field()).toHaveValue('my bus is the 42');
    expect(field()).toHaveFocus();
    expect(editButton('my cat is Mo')).toBeInTheDocument();
    expect(h.inputsOf('memory:edit')).toEqual([]);
    h.stop();
  });

  it('keeps a form that words were typed in, says so under its field, and puts the focus back in it, when the Edit button of another row is pressed', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.type(field(), '!');

    await user.click(editButton('my bus is the 42'));

    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(field()).toHaveValue('my cat is Mo!');
    expect(field()).toHaveFocus();
    const said = screen.getByText('Save or cancel the edit that is open first.');
    expect(said.closest('li')).toBe(field().closest('li'));
    expect(said.closest('[role="status"]')).not.toBeNull();
    expect(editButton('my bus is the 42')).toBeInTheDocument();

    await user.click(cancelButton());
    await user.click(editButton('my bus is the 42'));
    expect(field()).toHaveValue('my bus is the 42');
    expect(h.inputsOf('memory:edit')).toEqual([]);
    h.stop();
  });

  it('keeps a form whose words are being saved, in the same way, and the save goes on', async () => {
    const release = gate();
    const { user, h } = await editing('my cat is Mo', (held) => slowEdit(held, release.promise));
    await user.type(field(), '!');
    await user.click(saveButton());

    await user.click(editButton('my bus is the 42'));

    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.getByText('Save or cancel the edit that is open first.')).toBeInTheDocument();
    release.open();
    expect(await rowSaying('my cat is Mo!')).toBeInTheDocument();
    expect(h.inputsOf('memory:edit')).toHaveLength(1);
    h.stop();
  });

  it('shows the list as the memory tells it while a form is open, keeps the words in the field, and sends the version that the form was opened with', async () => {
    const { user, held, h } = await editing('my cat is Mo');
    await user.type(field(), '!');

    held.main.view = view({
      items: [
        TEA,
        { ...CAT, version: 8, text: 'my cat is Mo (new)' },
        { ...BUS, text: 'my bus is the 43' },
      ],
    });
    h.emit('memory:changed', held.main.view);

    expect(await screen.findByText('my bus is the 43')).toBeInTheDocument();
    expect(field()).toHaveValue('my cat is Mo!');
    await user.keyboard('{Enter}');

    expect(
      await screen.findByText('That changed in the meantime. The list is up to date now.'),
    ).toBeInTheDocument();
    expect(h.inputsOf('memory:edit')).toEqual([
      { id: 'mem-cat-0001', version: 7, text: 'my cat is Mo!' },
    ]);
    expect(await screen.findByText('my cat is Mo (new)')).toBeInTheDocument();
    h.stop();
  });

  it('closes the form when the memory that is edited is forgotten somewhere else, says so, and moves the focus to the heading', async () => {
    const { user, h } = await editing('my cat is Mo');
    await user.type(field(), '!');

    h.emit('memory:changed', view({ items: [TEA, BUS] }));

    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(screen.getByText('That was already forgotten.')).toBeInTheDocument();
    expect(heading()).toHaveFocus();
    expect(h.inputsOf('memory:edit')).toEqual([]);
    // No form is left open where it cannot be seen: another memory can be edited at once, and nothing says that an edit is open.
    await user.click(editButton('my bus is the 42'));
    expect(field()).toHaveValue('my bus is the 42');
    expect(screen.queryByText('Save or cancel the edit that is open first.')).toBeNull();
    h.stop();
  });

  it('closes the form without that notice when nothing is left to be forgotten, since the list says that it is empty', async () => {
    const { h } = await editing('my cat is Mo');

    h.emit('memory:changed', view({ items: [] }));

    expect(await screen.findByText(/Nothing yet\./)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('That was already forgotten.')).toBeNull();
    expect(heading()).toHaveFocus();
    h.stop();
  });
});

describe('Memory page: when editing is not possible, and when it is', () => {
  it('has its Edit buttons disabled in a private session, as the Forget buttons are, under the note that says why', async () => {
    const h = await mount({ handlers: holding([CAT, TEA], { private: true }).handlers });

    expect(
      await screen.findByText(
        'A private session is on: nothing is remembered or forgotten until it ends.',
      ),
    ).toBeInTheDocument();
    expect(editButton('my cat is Mo')).toBeDisabled();
    expect(editButton('I take tea without sugar')).toBeDisabled();
    expect(forgetButton('my cat is Mo')).toBeDisabled();
    h.stop();
  });

  it('follows a private session that begins and ends while the page is open', async () => {
    const h = await mount({ handlers: holding([CAT]).handlers });
    await screen.findByText('my cat is Mo');
    expect(editButton('my cat is Mo')).toBeEnabled();

    h.emit('guardian:state', { privateSession: true });
    await waitFor(() => expect(editButton('my cat is Mo')).toBeDisabled());
    h.emit('guardian:state', { privateSession: false });

    await waitFor(() => expect(editButton('my cat is Mo')).toBeEnabled());
    h.stop();
  });

  it('is not refused when the memory is off: what is kept can still be corrected, and the switch stays off', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([CAT]).handlers });
    await user.click(screen.getByRole('button', { name: 'Show what is kept' }));
    await user.click(await screen.findByRole('button', { name: 'Edit: my cat is Mo' }));
    await user.type(field(), '!');

    await user.keyboard('{Enter}');

    expect(await rowSaying('my cat is Mo!')).toBeInTheDocument();
    expect(h.inputsOf('memory:edit')).toHaveLength(1);
    expect(h.inputsOf('settings:update')).toEqual([]);
    expect(switchNamed(SWITCH)).toHaveAttribute('aria-checked', 'false');
    h.stop();
  });
});

const BROWSER_NOTE = 'Sets the browser that Beekeeper opens for “my browser”';
const BROWSER_LOST =
  'These words no longer say your browser, so Beekeeper no longer uses this memory for it.';
const OTHER_LOST =
  'These words no longer say what this memory was used for, so Beekeeper no longer uses it for that.';

/** The page over `items`, with the form of the memory of `text` open: a memory that is kept under a key keeps it through an edit only for the words that `keeps` accepts. */
async function editingKept(items: MemoryItem[], text: string, keeps: (words: string) => boolean) {
  const user = userEvent.setup();
  const held = holding(items, {}, keeps);
  const h = await mount({ handlers: held.handlers });
  await screen.findByText(text);
  await user.click(editButton(text));
  return { user, held, h };
}

/**
 * The words of a row, in the order of the row: what the memory says, how long ago, and what is said of it. How long ago is whatever the clock says by the time that
 * the test runs ("10 minutes ago" holds for 55 seconds after the fixtures are made, and a test of this file may run later than that), so it is written "(age)".
 */
const paragraphsOf = (text: string): Array<string | null> =>
  Array.from(rowOf(text).querySelectorAll('p')).map((paragraph) =>
    /^(just now|\d+ (minute|hour|day)s? ago|yesterday)$/.test(paragraph.textContent ?? '')
      ? '(age)'
      : paragraph.textContent,
  );

/** Types `words` in place of what the field holds and saves them with Enter. */
async function replaceWith(user: ReturnType<typeof userEvent.setup>, words: string) {
  await user.clear(field());
  await user.type(field(), words);
  await user.keyboard('{Enter}');
}

describe('Memory page: a memory that sets something', () => {
  it('says under the words of a memory that has a key what it sets, and nothing under a memory that has none or a key that the page has no words for', async () => {
    const h = await mount({ handlers: holding([TEA, BROWSER, COLOUR]).handlers });
    await screen.findByText('my browser is Edge');

    expect(paragraphsOf('my browser is Edge')).toEqual([
      'my browser is Edge',
      '(age)',
      BROWSER_NOTE,
    ]);
    expect(paragraphsOf('blue is my colour')).toEqual(['blue is my colour', '(age)']);
    expect(paragraphsOf('I take tea without sugar')).toEqual(['I take tea without sugar', '(age)']);
    expect(screen.getAllByText(BROWSER_NOTE)).toHaveLength(1);
    expect(screen.getByText(BROWSER_NOTE).closest('[role="status"], [role="alert"]')).toBeNull();
    // The buttons are still named by the words of the memory alone.
    expect(editButton('my browser is Edge')).toBeEnabled();
    expect(forgetButton('my browser is Edge')).toBeEnabled();
    h.stop();
  });

  it('keeps the note in the form while the words are edited, and the field is described by it; a memory with none has no note there', async () => {
    const { user, h } = await editingKept([BROWSER, CAT], 'my browser is Edge', () => true);

    const row = field().closest('li') as HTMLElement;
    expect(within(row).getByText(BROWSER_NOTE)).toBeInTheDocument();
    expect(field()).toHaveAccessibleDescription(/Sets the browser that Beekeeper opens/);
    await user.click(cancelButton());

    await user.click(editButton('my cat is Mo'));
    // The memory with a key is in the list again, with its note under it: the form of this one, which has no key, has none.
    expect(within(field().closest('li') as HTMLElement).queryByText(BROWSER_NOTE)).toBeNull();
    expect(field()).not.toHaveAccessibleDescription(/Sets the browser/);
    h.stop();
  });

  it('says it once, in words and under the row, when the new words no longer state what the memory sets: "Saved." with it, no note any more, and the focus on the Edit button', async () => {
    const { user, held, h } = await editingKept(
      [TEA, BROWSER, CAT],
      'my browser is Edge',
      () => false,
    );

    await replaceWith(user, 'I like browsers');

    const said = await screen.findByText(`Saved. ${BROWSER_LOST}`);
    expect(said.closest('[role="status"]')).not.toBeNull();
    expect(said).not.toHaveTextContent('I like browsers');
    const row = (await rowSaying('I like browsers')).closest('li') as HTMLElement;
    const under = screen.getByText(BROWSER_LOST);
    expect(row).toContainElement(under);
    expect(under.closest('[role="status"], [role="alert"]')).toBeNull();
    expect(within(row).queryByText(BROWSER_NOTE)).toBeNull();
    await waitFor(() => expect(editButton('I like browsers')).toHaveFocus());
    // The words are in one live region, once: a change of the list that follows does not say them again.
    h.emit('memory:changed', held.main.view);
    const live = screen
      .getAllByRole('status')
      .filter((region) => region.textContent?.includes(BROWSER_LOST));
    expect(live).toHaveLength(1);
    h.stop();
  });

  it('says only "Saved." when the new words still state it, and the row keeps its note', async () => {
    const { user, h } = await editingKept([TEA, BROWSER, CAT], 'my browser is Edge', () => true);

    await replaceWith(user, 'my browser is Chrome');

    const said = await screen.findByText('Saved.');
    expect(said.closest('[role="status"]')).not.toBeNull();
    const row = (await rowSaying('my browser is Chrome')).closest('li') as HTMLElement;
    expect(within(row).getByText(BROWSER_NOTE)).toBeInTheDocument();
    expect(screen.queryByText(/no longer/)).toBeNull();
    h.stop();
  });

  it('says nothing of it for a memory that had no key, whatever its new words say', async () => {
    const { user, h } = await editingKept([TEA, BROWSER, CAT], 'my cat is Mo', () => false);

    await replaceWith(user, 'my browser is Edge too');

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    await rowSaying('my browser is Edge too');
    expect(screen.queryByText(/no longer/)).toBeNull();
    expect(screen.queryByText(BROWSER_LOST)).toBeNull();
    h.stop();
  });

  it('says it of a key that the page has no words for in words that name no key, and not as it says it of the browser', async () => {
    const { user, h } = await editingKept([COLOUR, CAT], 'blue is my colour', () => false);

    await replaceWith(user, 'blue is nice');

    expect(await screen.findByText(`Saved. ${OTHER_LOST}`)).toBeInTheDocument();
    await rowSaying('blue is nice');
    expect(screen.getByText(OTHER_LOST)).toBeInTheDocument();
    expect(screen.queryByText(BROWSER_LOST)).toBeNull();
    expect(document.body).not.toHaveTextContent('a_key_of_a_later_version');
    h.stop();
  });

  it('takes the words under the row away when the memory is edited again, and does not bring them back by giving the edit up', async () => {
    const { user, h } = await editingKept([TEA, BROWSER, CAT], 'my browser is Edge', () => false);
    await replaceWith(user, 'I like browsers');
    await screen.findByText(BROWSER_LOST);

    await user.click(editButton('I like browsers'));
    expect(screen.queryByText(BROWSER_LOST)).toBeNull();
    await user.click(cancelButton());

    expect(await screen.findByText('I like browsers')).toBeInTheDocument();
    expect(screen.queryByText(BROWSER_LOST)).toBeNull();
    h.stop();
  });

  it('keeps the words under each memory that lost its key, not only under the last one', async () => {
    const { user, h } = await editingKept(
      [BROWSER, COLOUR, CAT],
      'my browser is Edge',
      () => false,
    );
    await replaceWith(user, 'I like browsers');
    await screen.findByText(BROWSER_LOST);

    await user.click(editButton('blue is my colour'));
    await replaceWith(user, 'blue is nice');

    await rowSaying('blue is nice');
    expect(rowOf('blue is nice')).toContainElement(screen.getByText(OTHER_LOST));
    expect(rowOf('I like browsers')).toContainElement(screen.getByText(BROWSER_LOST));
    h.stop();
  });

  it('says nothing of the key when the edit was refused: the form stays with its note, and no row has the words', async () => {
    const held = holding([BROWSER, CAT], {}, () => false);
    const user = userEvent.setup();
    const h = await mount({
      handlers: { ...held.handlers, 'memory:edit': () => ({ ok: false, reason: 'secret' }) },
    });
    await screen.findByText('my browser is Edge');
    await user.click(editButton('my browser is Edge'));

    await replaceWith(user, 'my pin is 4921');

    await screen.findByText(/That looks like a password/);
    expect(screen.queryByText(/no longer/)).toBeNull();
    expect(
      within(field().closest('li') as HTMLElement).getByText(BROWSER_NOTE),
    ).toBeInTheDocument();
    h.stop();
  });

  it('says nothing of the key when the same words are saved again: nothing is asked of the memory', async () => {
    const { user, h } = await editingKept([BROWSER, CAT], 'my browser is Edge', () => false);

    await user.keyboard('{Enter}');

    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(h.inputsOf('memory:edit')).toEqual([]);
    expect(screen.queryByText(/no longer/)).toBeNull();
    expect(screen.getByText(BROWSER_NOTE)).toBeInTheDocument();
    h.stop();
  });
});

describe('Memory page: an edit that leaves an older copy of the memory file on the PC', () => {
  // p5 delta review P1: the third answer that says `leftover`, as for a forget.
  it('says that an older copy of the memory file is still on this PC, as a warning in place of "Saved.", when the answer says so, and the row shows the new words and the focus is on its Edit button', async () => {
    const held = holding([TEA, CAT, BUS]);
    held.main.leftover = true;
    const user = userEvent.setup();
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');
    await user.click(editButton('my cat is Mo'));

    await replaceWith(user, 'my cat is Mo, the old one');

    const warning = await screen.findByText(`Saved, but ${OLDER_COPY}`);
    expect(warning.closest('[role="status"]')).not.toBeNull();
    expect(warning).not.toHaveTextContent('my cat');
    expect(screen.queryByText('Saved.')).toBeNull();
    expect(await rowSaying('my cat is Mo, the old one')).toBeInTheDocument();
    await waitFor(() => expect(editButton('my cat is Mo, the old one')).toHaveFocus());
    expect(h.inputsOf('memory:edit')).toEqual([
      { id: 'mem-cat-0001', version: 7, text: 'my cat is Mo, the old one' },
    ]);
    h.stop();
  });

  it('says only "Saved." when the answer does not say that an older copy stands, and nothing of one', async () => {
    const { user, h } = await editing('my cat is Mo');

    await replaceWith(user, 'my cat is Mo!');

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.queryByText(/older copy/)).toBeNull();
    h.stop();
  });

  it('says the warning and, besides, the sentence of the key when the edit also ended what the memory sets: once, and not "Saved." as well, which the warning says', async () => {
    const held = holding([TEA, BROWSER, CAT], {}, () => false);
    held.main.leftover = true;
    const user = userEvent.setup();
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my browser is Edge');
    await user.click(editButton('my browser is Edge'));

    await replaceWith(user, 'I like browsers');

    await screen.findByText(`Saved, but ${OLDER_COPY}`);
    await rowSaying('I like browsers');
    expect(screen.queryByText(/^Saved\./)).toBeNull();
    // Said in the live region and written under the row: the sentence alone in the first, and not as a live region in the second.
    expect(screen.getAllByText(BROWSER_LOST)).toHaveLength(2);
    const live = screen
      .getAllByRole('status')
      .filter((region) => region.textContent?.includes(BROWSER_LOST));
    expect(live).toHaveLength(1);
    h.stop();
  });

  it('takes the warning away when another edit is opened', async () => {
    const held = holding([TEA, CAT, BUS]);
    held.main.leftover = true;
    const user = userEvent.setup();
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('my cat is Mo');
    await user.click(editButton('my cat is Mo'));
    await replaceWith(user, 'my cat is Mo!');
    await screen.findByText(`Saved, but ${OLDER_COPY}`);

    await user.click(editButton('my bus is the 42'));

    expect(screen.queryByText(/older copy/)).toBeNull();
    h.stop();
  });
});

describe('Memory page: what is never shown or written', () => {
  it('keeps the text of a memory to its row and to the names of its Edit and Forget buttons, and writes none of it to the console or the log', async () => {
    const user = userEvent.setup();
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const held = holding([CAT, TEA]);
    const h = await mount({
      handlers: { ...held.handlers, 'memory:forget': () => ({ ok: false, reason: 'unavailable' }) },
    });
    await screen.findByText('my cat is Mo');
    await user.click(forgetButton('my cat is Mo'));
    await screen.findByText(/Another program may be using the memory file/);

    expect(document.title).not.toContain('cat');
    expect(window.location.href).not.toContain('cat');
    const named = Array.from(document.querySelectorAll('[aria-label*="my cat"]'));
    expect(named.map((element) => element.getAttribute('aria-label'))).toEqual([
      'Edit: my cat is Mo',
      'Forget: my cat is Mo',
    ]);
    expect(named.map((element) => element.tagName)).toEqual(['BUTTON', 'BUTTON']);
    expect(document.querySelector('[title*="my cat"], [aria-description*="my cat"]')).toBeNull();
    for (const region of screen.getAllByRole('status')) {
      expect(region).not.toHaveTextContent('my cat is Mo');
    }
    expect(JSON.stringify(h.inputsOf('app:log'))).not.toContain('cat');
    expect(JSON.stringify(consoles.map((spy) => spy.mock.calls))).not.toContain('cat');
    h.stop();
  });
});

describe('Memory page: for the keyboard and a screen reader', () => {
  // The repository has no axe: these are the checks that its tools (Testing Library, jest-dom and the jsx-a11y rules of ESLint) can make.
  it('names everything that can be pressed or switched, has one heading of each level, and uses no id twice', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT, TEA]).handlers });
    await screen.findByText('my cat is Mo');
    await user.click(screen.getByRole('button', { name: 'Forget all' }));

    for (const control of [...screen.getAllByRole('button'), ...screen.getAllByRole('switch')]) {
      expect(control).toHaveAccessibleName();
    }
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
    const ids = Array.from(document.querySelectorAll('[id]')).map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const element of document.querySelectorAll('[aria-labelledby], [aria-describedby]')) {
      const named = `${element.getAttribute('aria-labelledby') ?? ''} ${element.getAttribute('aria-describedby') ?? ''}`;
      for (const id of named.split(' ').filter(Boolean)) {
        expect(document.getElementById(id)).not.toBeNull();
      }
    }
    const tabIndexes = Array.from(document.querySelectorAll('[tabindex]')).map((element) =>
      Number(element.getAttribute('tabindex')),
    );
    expect(tabIndexes.every((tabIndex) => tabIndex <= 0)).toBe(true);
    h.stop();
  });

  it('is walked by Tab through the two switches, the Edit and Forget buttons of each row in the order of the list, and Forget all, and not through a row or a heading', async () => {
    const user = userEvent.setup();
    const h = await mount({ handlers: holding([CAT, BUS, TEA]).handlers });
    await screen.findByText('my cat is Mo');

    const stops: Array<string | null> = [];
    for (let step = 0; step < 9; step += 1) {
      await user.tab();
      stops.push(
        document.activeElement?.getAttribute('aria-label') ??
          document.activeElement?.textContent ??
          null,
      );
    }

    expect(stops).toEqual([
      SWITCH,
      CLOUD,
      'Edit: I take tea without sugar',
      'Forget: I take tea without sugar',
      'Edit: my cat is Mo',
      'Forget: my cat is Mo',
      'Edit: my bus is the 42',
      'Forget: my bus is the 42',
      'Forget all',
    ]);
    h.stop();
  });
});
