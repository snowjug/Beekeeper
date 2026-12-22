/**
 * AG-07b: the question about lines that a task would write, in the native window of the app. The window is a fake; the words are the real ones.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ApprovalPrompt } from '@main/guardian/gate';
import type { ConfirmPage } from '@main/workflows/confirmation';
import type { Confirmed } from '@main/workflows/confirmer';
import { createWriteApproval } from '@main/workflows/writeApproval';

const prompt: ApprovalPrompt = {
  title: 'Developer Bee: Change a file of your project shop',
  detail: 'This step changes something, so Beekeeper asks first. In shop: price.ts',
  preview: ['- const price = 1;', '+ \tconst price = 2;'],
  confirmLabel: 'Allow',
  danger: false,
};

function setup(answer: Confirmed | Promise<Confirmed> = 'yes') {
  const shown: ConfirmPage[][] = [];
  const confirm = vi.fn((pages: readonly ConfirmPage[]) => {
    shown.push([...pages]);
    return Promise.resolve(answer);
  });
  const abort = vi.fn();
  const present = vi.fn();
  const ask = createWriteApproval({ confirm, abort, present });
  return { ask, shown, confirm, abort, present };
}

describe('the question about lines that a task would write', () => {
  it('shows the bar, then every line in the window, marked, the indentation kept', async () => {
    const world = setup('yes');

    await expect(world.ask(prompt).answer).resolves.toBe('approved');

    expect(world.present).toHaveBeenCalled();
    const pages = world.shown[0] ?? [];
    expect(pages.at(-1)?.ok).toBe('Allow');
    expect(pages[0]?.message).toBe('Let Beekeeper change a file?');
    const lines = pages.flatMap((page) => page.detail.split('\n'));
    expect(lines).toContain('| - const price = 1;');
    expect(lines).toContain('| +     const price = 2;');
    // The words of the step are wrapped as data is, a line that goes on marked "|+".
    expect(lines.join(' ').replace(/ \|\+/g, ' ').replace(/\s+/g, ' ')).toContain(
      'In shop: price.ts',
    );
  });

  it.each([
    ['no', 'declined'],
    ['busy', 'expired'],
  ] as const)('takes the answer "%s" of the window as %s', async (answer, expected) => {
    await expect(setup(answer).ask(prompt).answer).resolves.toBe(expected);
  });

  it('closes its window at a stop, and no other once it was answered', async () => {
    let settle: (answer: Confirmed) => void = () => undefined;
    const world = setup(
      new Promise<Confirmed>((resolve) => {
        settle = resolve;
      }),
    );
    const handle = world.ask(prompt);
    await Promise.resolve();
    handle.cancel();
    expect(world.abort).toHaveBeenCalledTimes(1);
    settle('no');
    await handle.answer;
    handle.cancel();
    expect(world.abort).toHaveBeenCalledTimes(1);
  });

  it('does not ask about more lines than the windows hold, and says that no answer came', async () => {
    const world = setup('yes');
    const long = {
      ...prompt,
      preview: Array.from({ length: 100 }, () => `+ ${'word '.repeat(39)}`),
    };

    await expect(world.ask(long).answer).resolves.toBe('expired');
    expect(world.confirm).not.toHaveBeenCalled();
  });

  it('is how app.ts has Guardian ask about such a step: over the bar, in the one window of the app', () => {
    const app = readFileSync(
      join(resolve(__dirname, '..', '..', '..', '..'), 'src/main/app.ts'),
      'utf8',
    ).replace(/\s+/g, ' ');

    expect(app).toContain(
      "native: createWriteApproval({ confirm: (pages) => workflows.confirm(pages, 'assistant'), abort: () => workflows.abortConfirm(),",
    );
  });
});
