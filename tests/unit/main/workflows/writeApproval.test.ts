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
    expect(lines).toContain('| + →   const price = 2;');
    // The words of the step are wrapped as data is, a line that goes on marked "|+".
    expect(lines.join(' ').replace(/ \|\+/g, ' ').replace(/\s+/g, ' ')).toContain(
      'In shop: price.ts',
    );
    // What the marks stand for is said above the lines that have them.
    expect(lines.join(' ').replace(/\s+/g, ' ')).toContain('→ stands for a tab');
  });

  /** The words of every page, the lines that go on joined to the ones that they go on with. */
  const shownFor = async (over: Partial<ApprovalPrompt>): Promise<string> => {
    const world = setup('yes');
    await world.ask({ ...prompt, ...over }).answer;
    return (world.shown[0] ?? [])
      .map((page) => page.detail)
      .join('\n')
      .replace(/\n\|\+/g, '');
  };

  // c-win 155019 F5, c-sec 162204 F1: tabs became blanks and the blanks at the end of a line were cut, so scripts that run differently looked the same.
  it.each([
    ['a blank after the mark that goes on with a command', '+ Get-Item `', '+ Get-Item ` '],
    ['a tab and four blanks', '+ \techo', '+     echo'],
    ['a tab at the end and none', '+ echo\t', '+ echo'],
    ['a blank that is not a space', '+ a b', '+ a\u00a0b'],
    ['a mark of ours that the file has', '+ a·', '+ a '],
  ])('shows %s as two different lines', async (_what, one, other) => {
    const first = await shownFor({ preview: [one] });
    expect(await shownFor({ preview: [other] })).not.toBe(first);
  });

  // AG-07c: the command is not a line of a file, and the files that the task changed are listed after it.
  it('shows a command to run with its folder and the files that the task changed, and says what Allow does', async () => {
    const world = setup('yes');

    await world.ask({
      ...prompt,
      title: 'Run the tests of your project shop',
      detail: 'This task changed 1 file of the project, which the command may run.',
      preview: ['npm  test', 'test.js'],
      file: 'C:\\code\\shop',
      run: true,
    }).answer;

    const pages = world.shown[0] ?? [];
    expect(pages[0]?.message).toBe('Let Beekeeper run a command?');
    expect(pages.at(-1)?.ok).toBe('Allow');
    const words = pages
      .flatMap((page) => page.detail.split('\n'))
      .join(' ')
      .replace(/\s+/g, ' ');
    expect(words).toContain('It runs in: | C:\\code\\shop');
    // Two blanks are marked, so that the command is seen as it is run.
    expect(words).toContain('The command: | npm··test');
    expect(words).toContain('Files of the project that this task changed: | test.js');
    expect(words).not.toContain('The lines that change');
  });

  // c-cor 192853 F2: a tab of the command was shown as a blank, and the command ran with the tab.
  it('shows a tab in a command to run as a mark', async () => {
    const world = setup('yes');

    await world.ask({
      ...prompt,
      title: 'Run the tests of your project shop',
      preview: ['node\t--version'],
      file: 'C:\\code\\shop',
      run: true,
    }).answer;

    const words = (world.shown[0] ?? []).flatMap((page) => page.detail.split('\n')).join(' ');
    expect(words).toContain('node→--version');
  });

  // c-sec 172820 F1: a run of blanks wider than a line of the window was cut to nothing where the line was broken, so eighty blanks looked like eight.
  it('shows each blank of a long run inside a line', async () => {
    const long = await shownFor({ preview: [`+ x${' '.repeat(80)}y`] });
    expect(long).toContain('·'.repeat(80));
    expect(long).not.toBe(await shownFor({ preview: [`+ x${' '.repeat(8)}y`] }));
  });

  // c-sec 162204 F4: the name was in a title that is cut, and its blanks were made one.
  it('shows the whole path of the file, however long, with its runs of blanks marked', async () => {
    const long = `C:\\code\\${'a'.repeat(120)}\\install.ps1`;
    expect(await shownFor({ file: long })).toContain(long);

    const spaced = await shownFor({ file: 'C:\\code\\scripts  reviewed\\build.ps1' });
    expect(spaced).toContain('scripts··reviewed');
    expect(await shownFor({ file: 'C:\\code\\scripts reviewed\\build.ps1' })).toContain(
      'scripts reviewed',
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
