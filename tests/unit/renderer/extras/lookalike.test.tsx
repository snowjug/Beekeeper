import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemoryItem, MemoryView } from '@shared/memory/types';
import { LookAlikeMemories } from '@renderer/extras/learned/LookAlikeMemories';
import { MemorySection } from '@renderer/settings/sections/MemorySection';
import { clearToasts, makeView, renderWithController, startController } from '../settings/support';

afterEach(() => {
  clearToasts();
  vi.restoreAllMocks();
});

const HOUR = 3_600_000;
/** A moment `span` ago, a few seconds inside the bucket of its words. */
const ago = (span: number): number => Date.now() - span - 5_000;

function item(id: string, text: string, updatedAt: number): MemoryItem {
  return { id, version: 1, kind: 'note', text, createdAt: updatedAt, updatedAt };
}

const DARK = item('mem-dark-0001', 'I prefer dark mode', ago(48 * HOUR));
const DARK_ALWAYS = item('mem-dark-0002', 'I prefer dark mode always', ago(2 * HOUR));
const TEA = item('mem-tea-00003', 'I take tea without sugar', ago(HOUR));

const LIST = 'Memories with nearly the same words';

describe('LookAlikeMemories: two memories that use nearly the same words are pointed out, and nothing is changed', () => {
  it('lists the pair in the words of each memory, the earlier first, says when each was kept and offers no button that changes a memory', () => {
    render(<LookAlikeMemories items={[DARK_ALWAYS, TEA, DARK]} privateSession={false} />);
    const list = screen.getByRole('list', { name: LIST });
    const pairs = within(list).getAllByRole('listitem');
    expect(pairs).toHaveLength(1);
    const text = pairs[0]?.textContent ?? '';
    expect(text).toContain('\u201CI prefer dark mode\u201D');
    expect(text).toContain('\u201CI prefer dark mode always\u201D');
    expect(text.indexOf('I prefer dark mode\u201D')).toBeLessThan(text.indexOf('always'));
    expect(text).toContain('2 days ago');
    expect(text).toContain('2 hours ago');
    expect(text).not.toContain('tea');
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(
      screen.getByText(/never changes a memory that you asked it to keep/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/one may say the opposite of the other/i)).toBeInTheDocument();
  });

  it('says nothing when no two memories use nearly the same words', () => {
    render(<LookAlikeMemories items={[DARK, TEA]} privateSession={false} />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('says that nothing can be forgotten while a private session is on, and not otherwise', () => {
    const { rerender } = render(
      <LookAlikeMemories items={[DARK, DARK_ALWAYS]} privateSession={true} />,
    );
    const words = /A private session is on: nothing can be forgotten until it ends/;
    expect(screen.getByText(words)).toBeInTheDocument();
    rerender(<LookAlikeMemories items={[DARK, DARK_ALWAYS]} privateSession={false} />);
    expect(screen.queryByText(words)).toBeNull();
  });

  it('shows what a memory says as text of its own direction, and never reads it as anything else', () => {
    const markup = item('mem-markup-01', '<b>bold</b> <i>words</i> are here', ago(3 * HOUR));
    const again = item('mem-markup-02', '<b>bold</b> <i>words</i> are here.', ago(HOUR));
    render(<LookAlikeMemories items={[markup, again]} privateSession={false} />);
    const list = screen.getByRole('list', { name: LIST });
    expect(list.querySelector('b, i, a')).toBeNull();
    const shown = within(list).getAllByText('<b>bold</b> <i>words</i> are here', { exact: false });
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((node) => node.tagName === 'BDI')).toBe(true);
  });
});

describe('Settings > Memory: the pairs are shown under the list that the page asks for', () => {
  const viewOf = (items: MemoryItem[], enabled = true): MemoryView => ({
    state: 'ready',
    enabled,
    private: false,
    snapshot: '0'.repeat(32),
    items,
  });

  async function open(main: { view: MemoryView }, enabled = true) {
    const harness = await startController({
      view: makeView((view) => {
        view.memory.enabled = enabled;
      }),
      handlers: { 'memory:view': () => main.view },
    });
    renderWithController(<MemorySection />, harness.controller);
    return harness;
  }

  it('points the pair out under the list, with the memory asked once: the same list that the page shows', async () => {
    const { calls } = await open({ view: viewOf([DARK_ALWAYS, TEA, DARK]) });
    const list = await screen.findByRole('list', { name: LIST });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(calls.filter((call) => call.channel === 'memory:view')).toHaveLength(1);
  });

  it('says that nothing can be forgotten while a private session is on', async () => {
    await open({ view: { ...viewOf([DARK, DARK_ALWAYS]), private: true } });
    await screen.findByRole('list', { name: LIST });
    expect(
      screen.getByText(/A private session is on: nothing can be forgotten until it ends/),
    ).toBeInTheDocument();
  });

  it('shows nothing, and asks nothing of the memory, while it is off', async () => {
    const { calls } = await open({ view: viewOf([DARK, DARK_ALWAYS], false) }, false);
    await act(async () => Promise.resolve());
    expect(calls.filter((call) => call.channel === 'memory:view')).toEqual([]);
    expect(screen.queryByRole('list', { name: LIST })).toBeNull();
  });

  it('follows the list: the pair is gone once one of the two is forgotten', async () => {
    const { emit } = await open({ view: viewOf([DARK, DARK_ALWAYS]) });
    await screen.findByRole('list', { name: LIST });
    act(() => emit('memory:changed', viewOf([DARK_ALWAYS])));
    await waitFor(() => expect(screen.queryByRole('list', { name: LIST })).toBeNull());
  });
});
