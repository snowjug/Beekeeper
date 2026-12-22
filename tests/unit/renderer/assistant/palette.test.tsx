/**
 * The palette of the bar (TO-01): the rows under the words that are being typed, the keys that pick and run them, and what they never do (run a row of other words, send
 * anything while off, or take Up from an earlier request).
 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaletteItem } from '@shared/hive/tools/palette';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { InputBar } from '@renderer/assistant/InputBar';
import {
  PALETTE_AGAIN_MS,
  PALETTE_SLOW_MS,
  PaletteDriver,
} from '@renderer/assistant/palette/driver';
import { useAssistantStore } from '@renderer/assistant/store';
import { useToastStore } from '@renderer/components/Toast';
import { baseHandlers, createBridge, VIEW, voice, type Handler } from './support';

const ROWS: Record<'quick' | 'slow', PaletteItem[]> = {
  quick: [
    { id: 'settings:privacy', kind: 'settings', title: 'Privacy', page: 'privacy' },
    { id: 'command:notes', kind: 'command', title: 'Notes', example: 'Take a note buy milk' },
  ],
  slow: [
    { id: 'app:Paint', kind: 'app', title: 'Paint', text: 'open paint' },
    {
      id: 'file:r1',
      kind: 'file',
      title: 'budget.xlsx',
      folder: 'Documents',
      ref: 'r1',
      action: 'open',
    },
  ],
};
const WAIT = { timeout: 5000 };
/** Answers the slow ask with these rows and the quick one with none, so that no row comes twice. */
const slowRows =
  (items: PaletteItem[]): Handler =>
  (input) => ({ items: (input as { part: string }).part === 'slow' ? items : [] });

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  act(() => useAssistantStore.getState().reset());
});

afterEach(() => {
  act(() => useToastStore.getState().clear());
  vi.unstubAllGlobals();
});

async function bar(handlers: Record<string, Handler> = {}, on = true) {
  const fake = createBridge(
    baseHandlers({
      'settings:get': () => ({ ...VIEW, tools: { palette: on } }),
      'palette:query': (input) => ({ items: ROWS[(input as { part: 'quick' | 'slow' }).part] }),
      'assistant:submit': () => ({ turnId: 't', cards: [], locale: 'en' }),
      'window:openSettings': () => undefined,
      ...handlers,
    }),
  );
  const controller = new AssistantController(fake.bridge, voice());
  await act(async () => void (await controller.start()));
  render(
    <MotionConfig reducedMotion="always">
      <ControllerContext.Provider value={controller}>
        <InputBar
          levelRef={{ current: 0 }}
          onToggleListening={() => undefined}
          onToggleConversation={() => undefined}
        />
      </ControllerContext.Provider>
    </MotionConfig>,
  );
  const field = screen.getByLabelText<HTMLInputElement>('Ask Beekeeper', { selector: 'input' });
  return { fake, controller, field, user: userEvent.setup() };
}

const allRows = async (): Promise<void> => {
  await screen.findByRole('option', { name: /budget\.xlsx/ }, WAIT);
};

describe('the palette while it is off', () => {
  it('lists nothing, asks nothing and leaves the field as it is', async () => {
    const { fake, field, user } = await bar({}, false);
    await user.type(field, 'priv');
    await act(() => new Promise((done) => setTimeout(done, 600)));
    expect(fake.inputsOf('palette:query')).toEqual([]);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toBe(field);
  });
});

describe('the palette', () => {
  it('asks for the quick rows and then the slow ones, and runs what the keys picked', async () => {
    const { fake, field, user } = await bar();
    await user.type(field, 'priv');
    await allRows();
    // A key that came late may have been asked about on its own: what counts is the last two asks.
    expect(fake.inputsOf('palette:query').slice(-2)).toEqual([
      { text: 'priv', part: 'quick' },
      { text: 'priv', part: 'slow' },
    ]);
    const combo = screen.getByRole('combobox', { name: 'Ask Beekeeper' });
    expect(combo).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual([
      'Privacy settingsSettings',
      'NotesFor example: Take a note buy milk',
      'Open PaintApp',
      'budget.xlsxOpen · Documents',
    ]);
    expect(screen.getByRole('status')).toHaveTextContent('4 matches');

    await user.keyboard('{ArrowDown}');
    const first = screen.getAllByRole('option')[0]!;
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(combo).toHaveAttribute('aria-activedescendant', first.id);
    // From the first row upward: no row, and Enter would send the words.
    await user.keyboard('{ArrowUp}');
    expect(combo).not.toHaveAttribute('aria-activedescendant');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(fake.inputsOf('window:openSettings')).toEqual([{ section: 'privacy' }]);
    expect(fake.inputsOf('assistant:submit')).toEqual([]);
    expect(field.value).toBe('');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('sends the words as before when no row was picked, and recalls earlier words with Up', async () => {
    const { fake, field, user } = await bar({ 'assistant:recall': () => 'open notepad' });
    await user.type(field, 'priv');
    await allRows();
    await user.keyboard('{Enter}');
    expect(fake.inputsOf('assistant:submit')).toEqual([{ text: 'priv', source: 'text' }]);

    await user.type(field, 'pai');
    await allRows();
    await user.keyboard('{ArrowUp}');
    expect(field.value).toBe('open notepad');
    // Words that were brought back are not typed: no list for them.
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('never runs a row of other words: rows that wait for new ones are not picked or clicked, and a late answer is dropped', async () => {
    const late: Array<(value: unknown) => void> = [];
    const { fake, field, user } = await bar({
      'palette:query': (input) => {
        const asked = input as { text: string; part: 'quick' | 'slow' };
        if (asked.text !== 'priv') return new Promise((resolve) => late.push(resolve));
        return { items: ROWS[asked.part] };
      },
    });
    await user.type(field, 'priv');
    await allRows();
    await user.keyboard('{ArrowDown}');
    await user.type(field, 'y');
    const rows = screen.getAllByRole('option');
    expect(rows[0]).toHaveAttribute('aria-disabled', 'true');
    expect(rows[0]).toHaveAttribute('aria-selected', 'false');
    await user.click(rows[0]!);
    expect(fake.inputsOf('window:openSettings')).toEqual([]);
    // Down does nothing while the rows are of other words: it is the field's own.
    await user.keyboard('{Enter}');
    expect(fake.inputsOf('assistant:submit')).toEqual([{ text: 'privy', source: 'text' }]);
    await act(() => new Promise((done) => setTimeout(done, 600)));
    act(() => {
      for (const resolve of late) resolve({ items: ROWS.quick });
    });
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('puts the example of a command in the field, and runs it as written only on a second Enter', async () => {
    const { fake, field, user } = await bar();
    await user.type(field, 'note');
    await allRows();
    await user.click(screen.getByRole('option', { name: /^Notes/ }));
    expect(field.value).toBe('Take a note buy milk');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.click(field);
    await user.keyboard('{Enter}');
    expect(fake.inputsOf('assistant:submit')).toEqual([]);
    expect(useAssistantStore.getState().notice?.text).toContain('press Enter again');
    await user.keyboard('{Enter}');
    expect(fake.inputsOf('assistant:submit')).toEqual([
      { text: 'Take a note buy milk', source: 'text' },
    ]);
  });

  it('opens a file by its ref, says when it may not, and opens an app by the words of its row', async () => {
    const { fake, field, user } = await bar({
      'palette:open': () => ({ ok: false, why: 'read-only' }),
    });
    await user.type(field, 'bud');
    await allRows();
    await user.click(screen.getByRole('option', { name: /budget\.xlsx/ }));
    expect(fake.inputsOf('palette:open')).toEqual([{ ref: 'r1' }]);
    expect(useAssistantStore.getState().notice?.text).toBe(
      'Read-only mode is on, so nothing was opened.',
    );
    await user.type(field, 'pai');
    await allRows();
    await user.click(screen.getByRole('option', { name: /Open Paint/ }));
    expect(fake.inputsOf('assistant:submit')).toEqual([{ text: 'open paint', source: 'chip' }]);
  });

  it('never runs a row that is not shown: Enter sends what is in the field', async () => {
    const { fake, field, user } = await bar();
    await user.type(field, 'priv');
    await allRows();
    await user.keyboard('{ArrowDown}');
    act(() => useAssistantStore.getState().setView('history'));
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.type(field, '{Enter}');
    expect(fake.inputsOf('window:openSettings')).toEqual([]);
    expect(fake.inputsOf('assistant:submit')).toEqual([expect.objectContaining({ text: 'priv' })]);
  });

  it('takes its rows away when the program says that what they name may no longer be listed', async () => {
    const { fake, field, user } = await bar();
    await user.type(field, 'bud');
    await allRows();
    act(() => fake.emit('palette:forget', null));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.queryByText('budget.xlsx')).toBeNull();
  });

  it('keeps the end of a long name, and shows the whole name of the row that is picked', async () => {
    const start = 'Q3 board report on the merger of the northern and southern offices, final';
    const titles = [`${start} APPROVED.docx`, `${start} DRAFT.docx`];
    const items = titles.map((title, index): PaletteItem => {
      const ref = `r${index}`;
      return { id: `file:${ref}`, kind: 'file', title, folder: 'Documents', ref, action: 'open' };
    });
    const { field, user } = await bar({ 'palette:query': slowRows(items) });
    await user.type(field, 'board');
    const rows = await screen.findAllByRole('option', {}, WAIT);
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(
      titles.map((title) => `${title}, Open · Documents`),
    );
    // The end is a piece of its own, which the row never cuts.
    expect(screen.getByText(/final DRAFT\.docx$/)).not.toHaveClass('truncate');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByText(titles[0] as string)).toBeInTheDocument();
  });

  it('never cuts an emoji of a long name in two', async () => {
    // The emoji lies where a cut after a count of code units would fall inside its pair.
    const title =
      'Quarterly board presentation stakeholder comments \u{1F600} - signed Q4 DRAFT.docx';
    const items: PaletteItem[] = [
      { id: 'file:r1', kind: 'file', title, folder: 'Documents', ref: 'r1', action: 'open' },
    ];
    const { field, user } = await bar({ 'palette:query': slowRows(items) });
    await user.type(field, 'board');
    const row = await screen.findByRole('option', {}, WAIT);
    const pieces = Array.from(row.querySelectorAll('span'), (span) => span.textContent ?? '');
    // With the `u` flag a pair is one character: only a half on its own is a surrogate.
    for (const piece of pieces) expect(piece, piece).not.toMatch(/\p{Surrogate}/u);
  });

  it('ignores a key that is held down, and takes the list away with the bar', async () => {
    const { fake, controller, field, user } = await bar();
    await user.type(field, 'priv');
    await allRows();
    await user.keyboard('{ArrowDown}');
    act(() => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true }),
      );
    });
    expect(fake.inputsOf('window:openSettings')).toEqual([]);
    await act(async () => void (await controller.close('escape').catch(() => undefined)));
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('apps that are listed after the slow rows', () => {
  it('are asked for once more, and take the place of the first ones', async () => {
    vi.useFakeTimers();
    try {
      const [app, file] = ROWS.slow as [PaletteItem, PaletteItem];
      const fake = createBridge(
        baseHandlers({
          'palette:query': (input) => {
            const { part } = input as { part: 'quick' | 'slow' | 'apps' };
            if (part === 'slow') return { items: [file], again: true };
            return { items: part === 'apps' ? [app] : [] };
          },
        }),
      );
      const state = useAssistantStore.getState();
      state.setSettings({ ...VIEW, tools: { palette: true } });
      state.setInput('pai');
      new PaletteDriver(fake.bridge, useAssistantStore).typed('pai');
      await vi.advanceTimersByTimeAsync(PALETTE_SLOW_MS);
      expect(useAssistantStore.getState().palette?.items).toEqual([file]);
      await vi.advanceTimersByTimeAsync(PALETTE_AGAIN_MS);
      expect(fake.inputsOf('palette:query').at(-1)).toEqual({ text: 'pai', part: 'apps' });
      expect(useAssistantStore.getState().palette?.items).toEqual([app, file]);
    } finally {
      vi.useRealTimers();
    }
  });
});
