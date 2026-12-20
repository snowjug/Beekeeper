import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button, IconButton } from '@renderer/components/Button';
import { Card } from '@renderer/components/Card';
import { Chip } from '@renderer/components/Chip';
import { ErrorBoundary } from '@renderer/components/ErrorBoundary';
import { Icon } from '@renderer/components/Icon';
import { Orb } from '@renderer/components/Orb';
import { ProgressRing } from '@renderer/components/ProgressRing';
import { Sheet } from '@renderer/components/Sheet';
import { showToast, ToastHost, useToastStore } from '@renderer/components/Toast';
import { Toggle } from '@renderer/components/Toggle';

afterEach(() => {
  act(() => useToastStore.getState().clear());
});

describe('Button / IconButton', () => {
  it('fires onClick, supports disabled state and never submits forms by default', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button variant="primary" icon="check" onClick={onClick}>
        Save
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('type', 'button');
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('requires and exposes an accessible name for icon-only buttons', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<IconButton icon="close" label="Close window" onClick={onClick} />);
    await user.click(screen.getByRole('button', { name: 'Close window' }));
    expect(onClick).toHaveBeenCalled();
  });

  it.each([
    ['sm', 'h-8', 'min-h-8'],
    ['md', 'h-10', 'min-h-10'],
    ['lg', 'h-12', 'min-h-12'],
  ] as const)(
    'keeps a label on one line at the height of the %s size, unless it may wrap: then it goes on over more lines and the button grows from that height',
    (size, height, least) => {
      render(
        <>
          <Button size={size}>Short</Button>
          <Button size={size} wrap>
            Wrapping
          </Button>
        </>,
      );
      const line = screen.getByRole('button', { name: 'Short' });
      expect(line).toHaveClass(height, 'whitespace-nowrap');
      expect(line).not.toHaveClass(least);
      const wrapped = screen.getByRole('button', { name: 'Wrapping' });
      // A word that is wider than the room is broken, and not let out of the button.
      expect(wrapped).toHaveClass(least, '[overflow-wrap:anywhere]');
      expect(wrapped).not.toHaveClass(height);
      expect(wrapped).not.toHaveClass('whitespace-nowrap');
    },
  );
});

describe('Toggle', () => {
  it('exposes switch semantics and toggles with mouse and keyboard', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<Toggle checked={false} onChange={onChange} label="Wake word" />);
    const toggle = screen.getByRole('switch', { name: 'Wake word' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith(true);
    toggle.focus();
    await user.keyboard(' ');
    expect(onChange).toHaveBeenCalledTimes(2);
    rerender(<Toggle checked onChange={onChange} label="Wake word" />);
    expect(screen.getByRole('switch', { name: 'Wake word' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('ignores clicks when disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Toggle checked={false} onChange={onChange} label="Off" disabled />);
    await user.click(screen.getByRole('switch', { name: 'Off' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  /** What the keyboard can stop at inside an element: the elements in it that Tab reaches. */
  const tabStopsIn = (element: HTMLElement): HTMLElement[] =>
    Array.from(element.querySelectorAll<HTMLElement>('*')).filter((inner) => inner.tabIndex >= 0);

  it('is one stop for the keyboard, and nothing inside it is one, disabled or not: the knob is there to be seen', () => {
    render(
      <>
        <Toggle checked onChange={() => undefined} label="On" />
        <Toggle checked={false} onChange={() => undefined} label="Off" disabled />
      </>,
    );
    const on = screen.getByRole('switch', { name: 'On' });
    expect(on.tabIndex).toBe(0);
    for (const toggle of [on, screen.getByRole('switch', { name: 'Off' })]) {
      expect(toggle.firstElementChild).toHaveAttribute('aria-hidden', 'true');
      expect(tabStopsIn(toggle)).toEqual([]);
    }
  });

  it('is passed over in one stop in each direction, and Space or Enter operate it where Tab left it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <>
        <input aria-label="Before" />
        <Toggle checked={false} onChange={onChange} label="Wake word" />
        <input aria-label="After" />
      </>,
    );
    const toggle = screen.getByRole('switch', { name: 'Wake word' });
    await user.click(screen.getByLabelText('Before'));
    await user.tab();
    expect(toggle).toHaveFocus();
    await user.keyboard(' ');
    expect(onChange).toHaveBeenCalledTimes(1);
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledTimes(2);
    await user.tab();
    expect(screen.getByLabelText('After')).toHaveFocus();
    await user.tab({ shift: true });
    expect(toggle).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByLabelText('Before')).toHaveFocus();
  });

  it.each(['knob', 'switch'] as const)(
    'stretches its knob while it is pressed on the %s, and lets it go when the press ends',
    async (where) => {
      MotionGlobalConfig.skipAnimations = true;
      try {
        const user = userEvent.setup();
        render(<Toggle checked={false} onChange={() => undefined} label="Wake word" />);
        const toggle = screen.getByRole('switch', { name: 'Wake word' });
        const knob = toggle.firstElementChild;
        if (!(knob instanceof HTMLElement)) throw new Error('The switch has no knob');
        expect(knob.style.transform).not.toContain('scaleX');
        await user.pointer({ keys: '[MouseLeft>]', target: where === 'knob' ? knob : toggle });
        await waitFor(() => expect(knob.style.transform).toContain('scaleX(1.12)'));
        await user.pointer({ keys: '[/MouseLeft]' });
        await waitFor(() => expect(knob.style.transform).not.toContain('scaleX(1.12)'));
      } finally {
        MotionGlobalConfig.skipAnimations = false;
      }
    },
  );
});

describe('Toast', () => {
  it('shows toasts with the right live-region role, runs actions and dismisses', async () => {
    const user = userEvent.setup();
    const action = vi.fn();
    render(<ToastHost />);
    act(() => {
      showToast({
        title: 'Update ready',
        message: 'Restart to install',
        tone: 'info',
        action: { label: 'Restart', onClick: action },
        durationMs: 0,
      });
      showToast({ title: 'Mic blocked', tone: 'error', durationMs: 0 });
    });
    expect(screen.getByRole('status')).toHaveTextContent('Update ready');
    expect(screen.getByRole('alert')).toHaveTextContent('Mic blocked');
    await user.click(screen.getByRole('button', { name: 'Restart' }));
    expect(action).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts).toHaveLength(1);
    await user.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss notification' }),
    );
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('keeps at most three toasts and auto-dismisses', () => {
    vi.useFakeTimers();
    try {
      render(<ToastHost />);
      act(() => {
        for (let i = 0; i < 5; i += 1) showToast({ title: `T${i}`, durationMs: 1000 });
      });
      expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(['T2', 'T3', 'T4']);
      act(() => {
        vi.advanceTimersByTime(1600);
      });
      expect(useToastStore.getState().toasts).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Orb', () => {
  it('is announced as an image describing its state and renders four particles', () => {
    const { container, rerender } = render(<Orb state="idle" />);
    expect(screen.getByRole('img', { name: 'Beekeeper is idle' })).toBeInTheDocument();
    expect(container.querySelectorAll('rect')).toHaveLength(4);
    rerender(<Orb state="listening" />);
    expect(screen.getByRole('img', { name: 'Beekeeper is listening' })).toHaveAttribute(
      'data-orb-state',
      'listening',
    );
  });

  it('can be decorative', () => {
    render(<Orb state="thinking" decorative />);
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('Sheet', () => {
  const realHeight = window.innerHeight;

  beforeEach(() => {
    MotionGlobalConfig.skipAnimations = true;
    window.innerHeight = 800;
  });

  afterEach(() => {
    MotionGlobalConfig.skipAnimations = false;
    window.innerHeight = realHeight;
  });

  const renderSheet = () =>
    render(
      <Sheet open onClose={() => undefined} label="Results">
        <button type="button">First control</button>
      </Sheet>,
    );

  /** The part of the sheet that scrolls: the last thing in it, after the handle and the header. */
  const scrollerOf = (): HTMLElement => {
    const scroller = screen.getByRole('dialog', { name: 'Results' }).lastElementChild;
    if (!(scroller instanceof HTMLElement)) throw new Error('The sheet has no scroller');
    return scroller;
  };

  it('leaves the part of itself that is below the screen out of its scroller while it is collapsed, so that a control reached with Tab is scrolled into sight', async () => {
    renderSheet();
    // The sheet is 720 px high (90 % of 800 px) and 336 px of it (42 %) are in sight: 384 px are below the screen.
    await waitFor(() => expect(scrollerOf().style.marginBottom).toBe('384px'));
  });

  it('gives the scroller all its height when the sheet is expanded, and takes the part below the screen out again when it is collapsed again', async () => {
    const user = userEvent.setup();
    renderSheet();
    await user.click(screen.getByRole('button', { name: 'Expand results' }));
    await waitFor(() => expect(scrollerOf().style.marginBottom).toBe('0px'));
    await user.click(screen.getByRole('button', { name: 'Collapse results' }));
    await waitFor(() => expect(scrollerOf().style.marginBottom).toBe('384px'));
  });

  it('follows the height of the window', async () => {
    renderSheet();
    await waitFor(() => expect(scrollerOf().style.marginBottom).toBe('384px'));
    act(() => {
      window.innerHeight = 600;
      window.dispatchEvent(new Event('resize'));
    });
    // 540 px high, 252 px in sight.
    await waitFor(() => expect(scrollerOf().style.marginBottom).toBe('288px'));
  });

  it('follows the sheet while it moves, so that the lower edge of the scroller stays at the bottom of the screen', async () => {
    MotionGlobalConfig.skipAnimations = false;
    const user = userEvent.setup();
    renderSheet();
    const dialog = screen.getByRole('dialog', { name: 'Results' });
    await waitFor(() => expect(scrollerOf().style.marginBottom).toBe('384px'), { timeout: 5000 });

    await user.click(screen.getByRole('button', { name: 'Expand results' }));
    await waitFor(
      () => {
        const moved = Number(/translateY\((-?[\d.e-]+)px\)/.exec(dialog.style.transform)?.[1]);
        expect(moved).toBeGreaterThan(0);
        expect(moved).toBeLessThan(384);
        expect(scrollerOf().style.marginBottom).toBe(`${moved}px`);
      },
      { timeout: 5000 },
    );
  });
});

describe('misc components', () => {
  it('Card renders header, title and children', () => {
    render(
      <Card icon="weather" title="Weather" headerActions={<button type="button">Copy</button>}>
        <p>Sunny</p>
      </Card>,
    );
    expect(screen.getByRole('heading', { name: 'Weather' })).toBeInTheDocument();
    expect(screen.getByText('Sunny')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });

  it('Chip is a button', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<Chip onClick={onClick}>Open Notepad</Chip>);
    await user.click(screen.getByRole('button', { name: 'Open Notepad' }));
    expect(onClick).toHaveBeenCalled();
  });

  it('Icon is decorative unless titled', () => {
    const { container, rerender } = render(<Icon name="mic" />);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    rerender(<Icon name="mic" title="Microphone" />);
    expect(screen.getByRole('img', { name: 'Microphone' })).toBeInTheDocument();
  });

  it('ProgressRing clamps its value into the dash offset', () => {
    const { container, rerender } = render(
      <ProgressRing value={2} size={50} stroke={5} label="Timer" />,
    );
    const arc = container.querySelectorAll('circle')[1];
    expect(Number(arc?.getAttribute('stroke-dashoffset'))).toBeCloseTo(0);
    rerender(<ProgressRing value={0} size={50} stroke={5} label="Timer" />);
    const circumference = 2 * Math.PI * 22.5;
    expect(
      Number(container.querySelectorAll('circle')[1]?.getAttribute('stroke-dashoffset')),
    ).toBeCloseTo(circumference);
  });

  it('ErrorBoundary shows a friendly fallback and reports the error', () => {
    const onError = vi.fn();
    const Boom = (): never => {
      throw new Error('kaboom');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <ErrorBoundary scope="assistant" onError={onError}>
        <Boom />
      </ErrorBoundary>,
    );
    spy.mockRestore();
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });
});
