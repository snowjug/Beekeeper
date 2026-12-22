import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  describePill,
  firstWords,
  hintFor,
  languageBadge,
  languageName,
} from '@renderer/dictation/copy';
import { Pill, type PillController } from '@renderer/dictation/Pill';
import { resetPillStore, usePillStore } from '@renderer/dictation/store';
import {
  ACCENT_PRESET_IDS,
  ACCENT_PRESETS,
  accentTokens,
  contrastRatio,
  paintedOver,
} from '@shared/appearance/accent';
import { colourOf, DARK, LIGHT, overlayOf } from '../styles/tokens';

function fakeController() {
  const finishNow = vi.fn();
  const cancel = vi.fn();
  const controller: PillController = { levelRef: { current: 0 }, finishNow, cancel };
  return { controller, finishNow, cancel };
}

function show(patch: Partial<ReturnType<typeof usePillStore.getState>> = {}): void {
  act(() => {
    usePillStore.setState({ visible: true, session: 1, ...patch });
  });
}

beforeEach(() => {
  resetPillStore();
  // jsdom has no canvas: keep the waveform quiet.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('copy', () => {
  it('shortens a transcript to its first words', () => {
    expect(firstWords('')).toBe('');
    expect(firstWords('  one two  ')).toBe('one two');
    expect(firstWords('one two three four five six seven')).toBe(
      'one two three four five six seven',
    );
    expect(firstWords('one two three four five six seven eight')).toBe(
      'one two three four five six seven…',
    );
    expect(firstWords('नमस्ते दुनिया कैसे हो', 2)).toBe('नमस्ते दुनिया…');
  });

  it('names the languages', () => {
    expect([languageBadge('en'), languageBadge('hi'), languageBadge('auto')]).toEqual([
      'EN',
      'हि',
      'Auto',
    ]);
    expect([languageName('en'), languageName('hi'), languageName('auto')]).toEqual([
      'English',
      'Hindi',
      'Automatic language',
    ]);
  });

  it('shows the hotkey that works, or the button when there is none', () => {
    expect(hintFor('Ctrl+Alt+D')).toBe('Press Ctrl+Alt+D to finish · Esc to cancel');
    expect(hintFor(null)).toBe('Click the microphone to finish · Esc to cancel');
  });

  it.each([
    [{ phase: 'listening', preparing: true }, 'Starting the microphone…'],
    [{ phase: 'listening', speaking: false }, 'Listening… speak now'],
    [{ phase: 'listening', speaking: true }, 'Listening…'],
    [{ phase: 'transcribing' }, 'Transcribing…'],
    [{ phase: 'typing', text: 'hi there' }, 'Typing…'],
    [{ phase: 'done', text: 'hi there' }, 'Typed'],
    [{ phase: 'done', text: 'hi', message: 'Copied — press Ctrl+V' }, 'Copied — press Ctrl+V'],
    [{ phase: 'error', message: 'No microphone found.' }, 'No microphone found.'],
    [{ phase: 'error' }, 'Dictation hit a problem. Try again'],
    [{ phase: 'cancelled' }, 'Cancelled'],
  ] as const)('titles %j as %s', (patch, title) => {
    expect(
      describePill({ speaking: false, hotkey: null, text: '', message: '', ...patch }).title,
    ).toBe(title);
  });
});

describe('Pill', () => {
  it('shows nothing until a dictation starts', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    expect(screen.queryByTestId('dictation-pill')).toBeNull();
  });

  it('invites the user to speak, with the real hotkey and the language', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'listening', language: 'hi', hotkey: 'Alt+Shift+D' });

    const pill = screen.getByTestId('dictation-pill');
    expect(pill).toHaveAttribute('data-phase', 'listening');
    expect(pill).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('pill-title')).toHaveTextContent('Listening… speak now');
    expect(screen.getByTestId('pill-subtitle')).toHaveTextContent(
      'Press Alt+Shift+D to finish · Esc to cancel',
    );
    expect(screen.getByTestId('pill-language')).toHaveTextContent('हि');
    expect(screen.getByTestId('pill-language')).toHaveAttribute('title', 'Hindi');
    // The accent of the person (UX-17) is on the badge and the ring of the microphone: the orb and the wave keep Beekeeper's own colors, as in the bar.
    expect(screen.getByTestId('pill-language')).toHaveClass('bg-accent/15', 'text-accent-text');
    expect(screen.getByRole('button', { name: 'Finish dictation' })).toHaveClass('border-accent');
  });

  it('does not invite the user to speak before the microphone is open', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'listening', preparing: true, hotkey: 'Alt+Shift+D' });
    expect(screen.getByTestId('pill-title')).toHaveTextContent('Starting the microphone…');
    expect(screen.getByTestId('pill-subtitle')).toHaveTextContent('Esc to cancel');

    show({ phase: 'listening', preparing: false });
    expect(screen.getByTestId('pill-title')).toHaveTextContent('Listening… speak now');
  });

  it('points to the microphone button when the hotkey is not available', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'listening', language: 'auto', hotkey: null });
    expect(screen.getByTestId('pill-subtitle')).toHaveTextContent(
      'Click the microphone to finish · Esc to cancel',
    );
    expect(screen.getByTestId('pill-language')).toHaveTextContent('Auto');
  });

  it('finishes with the microphone button and cancels with the close button', async () => {
    const user = userEvent.setup();
    const { controller, finishNow, cancel } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'listening' });

    await user.click(screen.getByRole('button', { name: 'Finish dictation' }));
    expect(finishNow).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Cancel dictation' }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('cancels with Esc', async () => {
    const user = userEvent.setup();
    const { controller, cancel } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'listening' });
    await user.keyboard('{Escape}');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('stops listening for Esc when it is unmounted', async () => {
    const user = userEvent.setup();
    const { controller, cancel } = fakeController();
    const { unmount } = render(<Pill controller={controller} />);
    unmount();
    await user.keyboard('{Escape}');
    expect(cancel).not.toHaveBeenCalled();
  });

  it('adds a live waveform to the title once the speaker talks', () => {
    const { controller } = fakeController();
    const { container } = render(<Pill controller={controller} />);
    show({ phase: 'listening', speaking: false });
    expect(container.querySelector('canvas')).toBeNull();
    expect(screen.getByTestId('pill-title')).toHaveTextContent('Listening… speak now');

    show({ phase: 'listening', speaking: true });
    expect(screen.getByTestId('pill-title')).toHaveTextContent(/^Listening…$/);
    expect(container.querySelector('canvas')).not.toBeNull();
    // The hint and the language stay.
    expect(screen.getByTestId('pill-subtitle')).toHaveTextContent('Esc to cancel');
    expect(screen.getByTestId('pill-language')).toBeInTheDocument();
  });

  it('shows that it is transcribing and still lets the user cancel', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'transcribing' });
    expect(screen.getByTestId('pill-title')).toHaveTextContent('Transcribing…');
    expect(screen.queryByRole('button', { name: 'Finish dictation' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel dictation' })).toBeInTheDocument();
    expect(screen.queryByTestId('pill-language')).toBeNull();
  });

  it('shows what is being typed', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'typing', text: 'Hello, how are you today my friend and colleague' });
    expect(screen.getByTestId('pill-title')).toHaveTextContent('Typing…');
    expect(screen.getByTestId('pill-subtitle')).toHaveTextContent(
      'Hello, how are you today my friend…',
    );
    expect(screen.queryByRole('button', { name: 'Cancel dictation' })).toBeNull();
  });

  it('confirms with the first words once typed', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'done', text: 'नमस्ते दुनिया' });
    expect(screen.getByTestId('pill-title')).toHaveTextContent('Typed');
    expect(screen.getByTestId('pill-subtitle')).toHaveTextContent('नमस्ते दुनिया');
  });

  it('tells the user to paste when the text was copied instead', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'done', text: 'Hello', message: 'Copied — press Ctrl+V' });
    expect(screen.getByTestId('pill-title')).toHaveTextContent('Copied — press Ctrl+V');
  });

  it('shows an error message', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'error', message: 'Download the voice model in Settings > Voice' });
    const pill = screen.getByTestId('dictation-pill');
    expect(within(pill).getByTestId('pill-title')).toHaveTextContent(
      'Download the voice model in Settings > Voice',
    );
    expect(within(pill).queryByRole('button')).toBeNull();
  });

  it('plays its exit when the dictation is cancelled', async () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    show({ phase: 'listening' });
    act(() => {
      usePillStore.getState().setStatus({ phase: 'cancelled' });
    });
    await vi.waitFor(() => expect(screen.queryByTestId('dictation-pill')).toBeNull());
  });

  it('starts a fresh pill for every dictation', () => {
    const { controller } = fakeController();
    render(<Pill controller={controller} />);
    act(() => {
      usePillStore.getState().begin({ language: 'en', hotkey: 'Alt+Shift+D' });
    });
    expect(screen.getByTestId('dictation-pill')).toBeInTheDocument();
    expect(usePillStore.getState().session).toBe(1);
    act(() => {
      usePillStore.getState().begin({ language: 'en', hotkey: 'Alt+Shift+D' });
    });
    expect(usePillStore.getState().session).toBe(2);
  });
});

describe('the language badge, over whatever is behind the pill (UX-17)', () => {
  /** What the background classes paint, from the pill down to the badge. A class of a background that is not known here fails the test. */
  function layersUnder(badge: Element, tokens: Map<string, string>, fill: string) {
    const chain: Element[] = [badge];
    while (chain[0]?.getAttribute('data-testid') !== 'dictation-pill') {
      const parent = chain[0]?.parentElement;
      if (!parent) throw new Error('The badge is not in the pill.');
      chain.unshift(parent);
    }
    return chain
      .flatMap((element) => [...element.classList].filter((name) => name.startsWith('bg-')))
      .map((name) => {
        const tint = /^bg-accent\/(\d+)$/.exec(name);
        if (tint) return { colour: fill, alpha: Number(tint[1]) / 100 };
        if (name === 'bg-surface') return overlayOf(tokens, '--bk-surface');
        if (name === 'bg-surface-solid') {
          return { colour: colourOf(tokens, '--bk-surface-solid'), alpha: 1 };
        }
        throw new Error(`What ${name} paints is not known.`);
      });
  }

  it('holds 4.5:1 over a white and a black desktop, in both themes and with any accent', () => {
    render(<Pill controller={fakeController().controller} />);
    show({ phase: 'listening', language: 'hi' });
    const badge = screen.getByTestId('pill-language');
    expect(badge).toHaveClass('text-accent-text');

    const bases = [
      ...ACCENT_PRESET_IDS.map((id) => ACCENT_PRESETS[id].hex),
      '#000000',
      '#ffffff',
      '#0000ff',
      '#ffff00',
    ];
    const short: string[] = [];
    for (const [theme, tokens] of [
      ['dark', DARK],
      ['light', LIGHT],
    ] as const) {
      for (const base of bases) {
        // The honey of the brand is painted by the tokens themselves, and every other accent over them.
        const accent = accentTokens(base, theme) ?? {
          accent: colourOf(tokens, '--bk-accent'),
          accentText: colourOf(tokens, '--bk-accent-text'),
        };
        for (const desktop of ['#ffffff', '#000000']) {
          const behind = layersUnder(badge, tokens, accent.accent).reduce(
            (under, layer) => paintedOver(layer.colour, layer.alpha, under),
            desktop,
          );
          const ratio = contrastRatio(accent.accentText, behind);
          if (ratio < 4.5) short.push(`${base}, ${theme}, over ${desktop}: ${ratio.toFixed(2)}:1`);
        }
      }
    }
    expect(short).toEqual([]);
  });
});
