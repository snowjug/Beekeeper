/**
 * The card of a result with choices ("Which one did you mean?"): in a bar that is not wide, three long choices and a name that
 * has no space in it must not push each other out of the card. A layout is not measured here (the DOM has none): what is
 * held is the markup that keeps the choices from being clipped, and what a choice does when it is pressed.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CardAction, StatusCard } from '@shared/cards';
import { StatusCardView } from '@renderer/assistant/cards/simple';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';
import { openAppCommand } from '@main/commands/apps-web/open-app';
import { screenshotCommand } from '@main/commands/system-control/screenshot';
import { ScreenshotLeftBehind, type AppMatch } from '@main/system/types';
import { createFakeServices, createFakeSystem, runContext } from '../../main/commands/helpers';
import { createHarness, runCommand } from '../../main/commands/apps-web/support';

const CHOICES: CardAction[] = [
  { type: 'command', label: 'Open Visual Studio Community 2022', text: 'open vs-community' },
  { type: 'command', label: 'Open Visual Studio Enterprise 2022', text: 'open vs-enterprise' },
  { type: 'command', label: 'Open Visual Studio Professional 2022', text: 'open vs-professional' },
];

function card(overrides: Partial<StatusCard> = {}): StatusCard {
  return {
    kind: 'status',
    id: 'status-1',
    createdAt: 1,
    tone: 'warning',
    icon: 'app',
    title: 'Which one did you mean?',
    detail: '"visual studio" is close to a few apps on this PC.',
    actions: CHOICES,
    ...overrides,
  };
}

function show(shown: StatusCard) {
  const controller = { runAction: vi.fn() };
  render(
    <ControllerContext.Provider value={controller as unknown as AssistantController}>
      <StatusCardView card={shown} index={0} />
    </ControllerContext.Provider>,
  );
  return controller;
}

/** What cuts a text short in the markup, or keeps it on one line: none of it may be on a choice, or in it. */
const CUTS =
  /(^|\s)(truncate|text-ellipsis|overflow-hidden|whitespace-nowrap|line-clamp-\d+)(\s|$)/;

function expectNotCut(choice: HTMLElement): void {
  for (const element of [choice, ...Array.from(choice.querySelectorAll('*'))]) {
    expect(element.getAttribute('class') ?? '').not.toMatch(CUTS);
  }
}

function hit(name: string, score: number): AppMatch {
  return {
    app: { name, key: name.toLowerCase(), kind: 'shortcut', target: `C:\\Start Menu\\${name}.lnk` },
    score,
  };
}

describe('the card of a result with choices', () => {
  it('lets the choices go under the words, in rows of their own, instead of out of the card', () => {
    show(card());
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(3);
    const group = buttons[0]?.parentElement;
    expect(group).toHaveClass('flex-wrap');
    expect(group).toHaveClass('max-w-full');
    // The three of them are in the one group, and the group is a sibling of the words: it wraps below them by itself.
    expect(buttons.every((button) => button.parentElement === group)).toBe(true);
    const cardElement = group?.parentElement;
    expect(cardElement).toHaveAttribute('data-card-kind', 'status');
    expect(cardElement).toHaveClass('flex-wrap');
  });

  it('gives the words a column of their own that breaks a name without a space in it', () => {
    show(card({ title: 'I couldn\'t find "visualstudiocommunityenterpriseprofessionalpreview"' }));
    const column = screen.getByText(/visualstudiocommunity/).parentElement;
    expect(column).toHaveClass('[overflow-wrap:anywhere]');
    expect(column).toHaveClass('min-w-0');
    // A column that may be as narrow as nothing is the one that was squeezed out: it keeps a width to wrap at.
    expect(column).toHaveClass('basis-48');
  });

  it('lets a label that is wider than the card go on over more lines, in full, and does not cut it: the button grows with it', () => {
    const label = `Open ${'Visual Studio '.repeat(12)}Preview`;
    show(card({ actions: [{ type: 'command', label, text: 'open vs' }] }));
    const button = screen.getByRole('button', { name: label });
    expect(button).toHaveClass('max-w-full');
    // The whole of the label is what the button shows, and its height is a least: it is not that of one line.
    expect(button.textContent).toBe(label);
    expect(button).toHaveClass('min-h-8');
    expect(button).not.toHaveClass('h-8');
    // A name with no space in it is broken where it must be, and is not let out of the card.
    expect(button).toHaveClass('[overflow-wrap:anywhere]');
    expectNotCut(button);
  });

  it('shows every choice that the command offers in full, so that apps whose names differ only at the end can be told apart', async () => {
    const names = ['Production', 'Development', 'Staging'].map(
      (stage) =>
        `Microsoft SQL Server 2022 Integration Services Enterprise Data Transformation and Migration Console ${stage}`,
    );
    const harness = createHarness({
      system: {
        findApps: () => Promise.resolve(names.map((name, place) => hit(name, 0.9 - place / 100))),
      },
    });
    const result = await runCommand(openAppCommand, { query: 'sql server' }, harness);
    const [made] = result.cards;
    if (made?.kind !== 'status') throw new Error('the command did not make a card of a status');
    show(made);

    const buttons = screen.getAllByRole('button');
    // Each of them shows the whole of its name, down to the word that tells it from the others.
    expect(buttons.map((button) => button.textContent)).toEqual(
      names.map((name) => `Open ${name}`),
    );
    for (const button of buttons) expectNotCut(button);
  });

  it('runs the choice that is pressed, and no other', async () => {
    const user = userEvent.setup();
    const controller = show(card());
    await user.click(screen.getByRole('button', { name: 'Open Visual Studio Enterprise 2022' }));
    expect(controller.runAction).toHaveBeenCalledTimes(1);
    expect(controller.runAction).toHaveBeenCalledWith(CHOICES[1]);
  });

  it('has no group for choices when there are none', () => {
    const plain = card();
    delete plain.actions;
    show(plain);
    expect(screen.queryByRole('button')).toBeNull();
    const cardElement = screen.getByText('Which one did you mean?').closest('[data-card-kind]');
    // The icon and the words, and no empty group of choices behind them.
    expect(cardElement?.children).toHaveLength(2);
  });

  it('keeps the long path in the warning about a screenshot that was left behind clear of the button that shows it: that is the card that the command makes', async () => {
    const path = `C:\\Users\\a-person-with-a-long-name\\AppData\\Local\\Temp\\beekeeper-screenshots\\screenshot-2026-12-20-04-14-33-${'1234567890'.repeat(6)}.png`;
    const system = createFakeSystem({
      takeScreenshot: vi.fn(() =>
        Promise.reject(new ScreenshotLeftBehind(path, new Error('EBUSY'))),
      ),
    });
    const ctx = runContext({ services: createFakeServices([], { system }) });
    const result = await screenshotCommand.run({}, ctx);
    const [made] = result.cards;
    if (made?.kind !== 'status') throw new Error('the command did not make a card of a status');
    show(made);

    const detail = screen.getByText((text) => text.includes(path));
    // The words, and the path in them, are in the column that breaks a word that has no space in it.
    expect(detail.parentElement).toHaveClass('[overflow-wrap:anywhere]');
    expect(detail.parentElement).toHaveClass('min-w-0');
    // The button is in a group of its own beside the column, which is let go under the words when they do not fit.
    const group = screen.getByRole('button', { name: 'Show in folder' }).parentElement;
    expect(group).toHaveClass('flex-wrap');
    expect(group?.parentElement).toHaveClass('flex-wrap');
    expect(group?.parentElement).toBe(detail.parentElement?.parentElement);
  });
});
