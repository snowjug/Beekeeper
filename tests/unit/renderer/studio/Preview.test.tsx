import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useToastStore } from '@renderer/components/Toast';
import { EDITED_BYTES, fakeImage, gate, makeSession, renderStudio } from './support';

afterEach(() => {
  useToastStore.setState({ toasts: [] });
  vi.restoreAllMocks();
});

const surface = (): HTMLElement => screen.getByTestId('resize-surface');
const picture = (): HTMLElement => screen.getByTestId('studio-image');

/** CSS pixels per pixel of the 1920 × 1080 picture, as the preview shows it. */
function scale(): number {
  return Number.parseFloat(screen.getByTestId('studio-frame').style.width) / 1920;
}

/** Presses on the picture at one of its pixels, moves to another and lets go. */
async function drag(from: [number, number], to: [number, number]): Promise<void> {
  const k = scale();
  const at = ([x, y]: [number, number]) => ({ clientX: x * k, clientY: y * k });
  await act(async () => {
    fireEvent.pointerDown(surface(), { pointerId: 1, button: 0, ...at(from) });
    fireEvent.pointerMove(surface(), { pointerId: 1, ...at(to) });
    fireEvent.pointerUp(surface(), { pointerId: 1 });
    await Promise.resolve();
  });
}

/** The crop of the last picture that was made. */
function lastCrop(flatten: Awaited<ReturnType<typeof renderStudio>>['flatten']) {
  return flatten.mock.calls.at(-1)?.[2].crop;
}

describe('the edges of the preview', () => {
  it('cut the screen narrower, and let it out again up to the whole of it', async () => {
    const studio = await renderStudio();
    await drag([1920, 540], [960, 540]);
    await waitFor(() => expect(picture()).toHaveAttribute('src', 'blob:edited-1'));
    const crop = lastCrop(studio.flatten);
    expect(crop).toMatchObject({ x: 0, y: 0, height: 1080 });
    expect(crop?.width).toBeCloseTo(960, -1);
    // What was cut off stays visible, dimmed, to be taken again.
    expect(screen.getByTestId('studio-backdrop-screen')).toBeInTheDocument();
    expect(screen.getByTestId('crop-overlay')).toBeInTheDocument();

    await drag([crop!.width, 540], [1920, 540]);
    await waitFor(() =>
      expect(picture()).toHaveAttribute('src', 'beekeeper://app/capture/session-1.png'),
    );
    expect(studio.flatten).toHaveBeenCalledTimes(1);
    expect(studio.store.getState()).toMatchObject({ edited: false, crop: null });
    expect(screen.queryByTestId('crop-overlay')).not.toBeInTheDocument();
  });

  it('take nothing from a press in the middle of the whole picture', async () => {
    const studio = await renderStudio();
    await drag([960, 540], [400, 300]);
    expect(studio.flatten).not.toHaveBeenCalled();
    expect(picture()).toHaveAttribute('src', 'beekeeper://app/capture/session-1.png');
  });

  it('are where the editor begins, which can give back what was cut off', async () => {
    const studio = await renderStudio();
    await drag([960, 1080], [960, 600]);
    await waitFor(() => expect(picture()).toHaveAttribute('src', 'blob:edited-1'));
    await studio.user.click(screen.getByRole('button', { name: 'Edit' }));
    await studio.user.click(screen.getByTestId('editor-done'));
    // Nothing was changed there: the picture is not made again.
    expect(studio.flatten).toHaveBeenCalledTimes(1);
    expect(picture()).toHaveAttribute('src', 'blob:edited-1');

    await studio.user.click(screen.getByRole('button', { name: 'Edit' }));
    await studio.user.click(screen.getByTestId('editor-reset'));
    await studio.user.click(screen.getByTestId('editor-done'));
    await waitFor(() =>
      expect(picture()).toHaveAttribute('src', 'beekeeper://app/capture/session-1.png'),
    );
  });

  it('are not there while sensitive areas are looked over, and a blur goes where it was found', async () => {
    const studio = await renderStudio({
      handlers: {
        'studio:assist': () => ({
          ok: true,
          task: 'sensitive',
          regions: [{ rect: { x: 10, y: 80, width: 300, height: 30 }, kind: 'email', label: 'a' }],
        }),
      },
    });
    await drag([0, 540], [480, 540]);
    await waitFor(() => expect(picture()).toHaveAttribute('src', 'blob:edited-1'));
    const left = lastCrop(studio.flatten)!.x;
    await act(async () => {
      await studio.controller.hideSensitive();
    });
    expect(screen.queryByTestId('resize-surface')).not.toBeInTheDocument();
    await act(async () => {
      await studio.controller.applyRedaction();
    });
    const edit = studio.flatten.mock.calls.at(-1)![2];
    expect(edit.crop?.x).toBe(left);
    expect(edit.ops).toEqual([
      expect.objectContaining({
        kind: 'blur',
        rect: { x: 10 + left, y: 80, width: 300, height: 30 },
      }),
    ]);
  });

  it('leave a long scroll capture to be scrolled in', async () => {
    await renderStudio({ image: { width: 1000, height: 9000 } });
    expect(screen.getByTestId('studio-tall')).toContainElement(picture());
    expect(screen.queryByTestId('resize-surface')).not.toBeInTheDocument();
  });

  it('show why a scroll capture stopped above the picture, where it covers no button', async () => {
    const studio = await renderStudio();
    act(() => studio.store.getState().setNote('Not the whole page'));
    expect(screen.getByTestId('studio-stage')).toContainElement(screen.getByTestId('studio-note'));
    expect(screen.getByTestId('studio-note')).toHaveTextContent('Not the whole page');
  });

  it('stay when a narrow cut is taller than wide, so that it can be widened again', async () => {
    const studio = await renderStudio();
    studio.decode.mockResolvedValueOnce(fakeImage(250, 1080));
    await drag([1920, 540], [250, 540]);
    await waitFor(() => expect(picture()).toHaveAttribute('src', 'blob:edited-1'));
    expect(screen.queryByTestId('studio-tall')).not.toBeInTheDocument();
    expect(surface()).toBeInTheDocument();
  });

  it('move with the arrow keys too', async () => {
    const studio = await renderStudio();
    const right = screen.getByRole('slider', { name: 'Right edge' });
    expect(right).toHaveAttribute('aria-valuenow', '1920');
    right.focus();
    await studio.user.keyboard('{Shift>}{ArrowLeft}{/Shift}{ArrowLeft}');
    await waitFor(() =>
      expect(lastCrop(studio.flatten)).toEqual({ x: 0, y: 0, width: 1810, height: 1080 }),
    );
    expect(right).toHaveAttribute('aria-valuenow', '1810');
    expect(right).toHaveAttribute('aria-valuetext', '1810 × 1080');
  });

  it('let exports go on when the preview goes while an edge is held', async () => {
    const studio = await renderStudio();
    const k = scale();
    await act(async () => {
      const at = { pointerId: 1, button: 0, clientY: 540 * k };
      fireEvent.pointerDown(surface(), { ...at, clientX: 1920 * k });
      fireEvent.pointerMove(surface(), { ...at, clientX: 960 * k });
      await Promise.resolve();
    });
    // Edit by the keyboard while the mouse holds the edge: the preview is replaced by the editor.
    screen.getByRole('button', { name: 'Edit' }).focus();
    await studio.user.keyboard('{Enter}');
    await studio.user.click(screen.getByTestId('editor-cancel'));
    await studio.user.keyboard('{Control>}c{/Control}');
    await waitFor(() =>
      expect(studio.inputsOf('studio:copy')).toEqual([{ sessionId: 'session-1' }]),
    );
    expect(studio.flatten).not.toHaveBeenCalled();
  });

  it('drop an export that waited for a cut given up as the preview goes', async () => {
    const studio = await renderStudio();
    const k = scale();
    await act(async () => {
      const at = { pointerId: 1, button: 0, clientY: 540 * k };
      fireEvent.pointerDown(surface(), { ...at, clientX: 1920 * k });
      fireEvent.pointerMove(surface(), { ...at, clientX: 960 * k });
      await Promise.resolve();
    });
    const copying = studio.controller.copy();
    screen.getByRole('button', { name: 'Edit' }).focus();
    await studio.user.keyboard('{Enter}');
    await act(() => copying);
    expect(studio.inputsOf('studio:copy')).toEqual([]);
  });

  it('give up a drag whose edges go as sensitive areas are looked over', async () => {
    const looking = gate();
    const studio = await renderStudio({
      handlers: {
        'studio:assist': () =>
          looking.promise.then(() => ({ ok: true, task: 'sensitive' as const, regions: [] })),
      },
    });
    const k = scale();
    await act(async () => {
      const at = { pointerId: 1, button: 0, clientY: 540 * k };
      fireEvent.pointerDown(surface(), { ...at, clientX: 1920 * k });
      fireEvent.pointerMove(surface(), { ...at, clientX: 960 * k });
      await Promise.resolve();
    });
    const copying = studio.controller.copy();
    screen.getByRole('button', { name: 'Photo assist' }).focus();
    await studio.user.keyboard('{Enter}{ArrowDown}{Enter}');
    expect(screen.queryByTestId('resize-surface')).not.toBeInTheDocument();
    await act(() => copying);
    expect(studio.inputsOf('studio:copy')).toEqual([]);
    // What only reads the picture still goes on, with what is shown.
    await waitFor(() => expect(studio.inputsOf('studio:assist')).toHaveLength(1));
    await act(async () => {
      looking.open();
      await looking.promise;
    });
  });

  it('take no second finger while one holds an edge', async () => {
    const studio = await renderStudio();
    const k = scale();
    await act(async () => {
      const at = { button: 0, clientX: 1920 * k, clientY: 540 * k };
      fireEvent.pointerDown(surface(), { ...at, pointerId: 1 });
      fireEvent.pointerDown(surface(), { ...at, pointerId: 2 });
      fireEvent.pointerUp(surface(), { ...at, pointerId: 2 });
      fireEvent.pointerUp(surface(), { ...at, pointerId: 1 });
      await Promise.resolve();
    });
    await studio.controller.copy();
    expect(studio.inputsOf('studio:copy')).toEqual([{ sessionId: 'session-1' }]);
  });

  it('cut again for a key pressed while the last cut is being made', async () => {
    const studio = await renderStudio();
    const made = gate();
    studio.flatten.mockImplementationOnce(() => made.promise.then(() => EDITED_BYTES));
    await drag([1920, 540], [960, 540]);
    const right = screen.getByRole('slider', { name: 'Right edge' });
    act(() => void fireEvent.keyDown(right, { key: 'ArrowLeft', shiftKey: true }));
    const copying = studio.controller.copy();
    await act(async () => {
      made.open();
      await copying;
    });
    expect(studio.flatten).toHaveBeenCalledTimes(2);
    expect(lastCrop(studio.flatten)!.width).toBeCloseTo(860, -1);
    expect(studio.inputsOf('studio:copy')).toHaveLength(1);
  });

  it('ask nothing of the next screenshot that keys asked of the one before', async () => {
    const studio = await renderStudio();
    const made = gate();
    studio.flatten.mockImplementationOnce(() => made.promise.then(() => EDITED_BYTES));
    const right = screen.getByRole('slider', { name: 'Right edge' });
    act(() => void fireEvent.keyDown(right, { key: 'ArrowLeft' }));
    act(() => void fireEvent.keyDown(right, { key: 'ArrowLeft' }));
    await act(() => studio.controller.onSession(makeSession({ id: 'session-2' })));
    await act(async () => {
      made.open();
      await made.promise;
    });
    expect(studio.flatten).toHaveBeenCalledTimes(1);
    expect(studio.store.getState().crop).toBeNull();
  });

  it('give an export the last box that the arrow keys asked for', async () => {
    const studio = await renderStudio();
    const first = gate();
    const second = gate();
    const last = new Uint8Array([2]);
    studio.flatten
      .mockImplementationOnce(() => first.promise.then(() => EDITED_BYTES))
      .mockImplementationOnce(() => second.promise.then(() => last));
    const right = screen.getByRole('slider', { name: 'Right edge' });
    act(() => void fireEvent.keyDown(right, { key: 'ArrowLeft' }));
    act(() => void fireEvent.keyDown(right, { key: 'ArrowLeft' }));
    const copying = studio.controller.copy();
    await act(async () => {
      first.open();
      await first.promise;
    });
    expect(studio.inputsOf('studio:copy')).toEqual([]);
    await act(async () => {
      second.open();
      await copying;
    });
    expect(studio.inputsOf('studio:copy')).toEqual([{ sessionId: 'session-1', png: last }]);
  });

  it('give an export that comes while the picture is cut the cut picture', async () => {
    const studio = await renderStudio();
    const made = gate();
    studio.flatten.mockImplementationOnce(() => made.promise.then(() => EDITED_BYTES));
    await drag([1920, 540], [960, 540]);
    await studio.user.keyboard('{Control>}c{/Control}');
    expect(studio.inputsOf('studio:copy')).toEqual([]);
    await act(async () => {
      made.open();
      await made.promise;
    });
    await waitFor(() =>
      expect(studio.inputsOf('studio:copy')).toEqual([
        { sessionId: 'session-1', png: EDITED_BYTES },
      ]),
    );
  });

  it('let nothing leave while an edge is held, nor the old picture when the cut fails', async () => {
    const studio = await renderStudio();
    const k = scale();
    /** Takes the right edge, which is at `from`, and drags it to `to`, without letting go. */
    const hold = async (from: number, to: number): Promise<void> => {
      await act(async () => {
        fireEvent.pointerDown(surface(), {
          pointerId: 1,
          button: 0,
          clientX: from * k,
          clientY: 540 * k,
        });
        fireEvent.pointerMove(surface(), { pointerId: 1, clientX: to * k, clientY: 540 * k });
        await Promise.resolve();
      });
    };
    const letGo = async (): Promise<void> => {
      await act(async () => {
        fireEvent.pointerUp(surface(), { pointerId: 1 });
        await Promise.resolve();
      });
    };

    await hold(1920, 960);
    await studio.user.keyboard('{Control>}c{/Control}');
    expect(studio.inputsOf('studio:copy')).toEqual([]);
    await letGo();
    await waitFor(() =>
      expect(studio.inputsOf('studio:copy')).toEqual([
        { sessionId: 'session-1', png: EDITED_BYTES },
      ]),
    );

    // The next cut cannot be made: what waited for it is not sent.
    studio.flatten.mockRejectedValueOnce(new Error('out of memory'));
    await hold(lastCrop(studio.flatten)!.width, 480);
    await studio.user.keyboard('{Control>}s{/Control}');
    await letGo();
    await waitFor(() => expect(studio.store.getState().actions.save).not.toBe('busy'));
    expect(studio.flatten).toHaveBeenCalledTimes(2);
    expect(studio.inputsOf('studio:save')).toEqual([]);
  });

  it('keep Photo assist from looking at a picture that is changing, and drop what it found', async () => {
    const studio = await renderStudio({
      handlers: {
        'studio:assist': () => ({
          ok: true,
          task: 'sensitive',
          regions: [{ rect: { x: 10, y: 80, width: 300, height: 30 }, kind: 'email', label: 'a' }],
        }),
      },
    });
    const made = gate();
    studio.flatten.mockImplementationOnce(() => made.promise.then(() => EDITED_BYTES));
    await drag([1920, 540], [960, 540]);
    expect(screen.getByRole('button', { name: 'Photo assist' })).toBeDisabled();
    await act(async () => {
      await studio.controller.hideSensitive();
    });
    expect(studio.inputsOf('studio:assist')).toEqual([]);
    await act(async () => {
      made.open();
      await made.promise;
    });

    await act(async () => {
      await studio.controller.hideSensitive();
    });
    expect(studio.store.getState().redaction.status).toBe('review');
    await act(async () => {
      await studio.controller.resize({ x: 0, y: 0, width: 1920, height: 540 });
    });
    expect(studio.store.getState().redaction).toEqual({ status: 'idle', boxes: [] });
  });
});
