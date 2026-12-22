/**
 * Each window paints the accent that it is told, by what it asks for when it starts (`app:info`, or the payload that begins its work) and by `theme:changed`, and keeps the newer of the two (UX-17).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { CircleController } from '@renderer/circle/controller';
import { useCircleStore } from '@renderer/circle/store';
import { DictationPillController } from '@renderer/dictation/controller';
import { deriveAccent } from '@shared/appearance/accent';
import type { Bridge } from '@shared/ipc/bridge';
import { SettingsSchema } from '@shared/settings';
import { baseHandlers, createBridge, voice } from './assistant/support';
import { createFakeBridge, createFakeMic } from './dictation/testUtils';
import { APP_INFO, createHarness as createPinHarness, disposeControllers } from './pin/support';
import { createHarness as createStudioHarness, makeSession } from './studio/support';

const root = document.documentElement;
const fill = (): string => root.style.getPropertyValue('--bk-accent');
const theme = (): string | undefined => root.dataset['theme'];
const fillOf = (accent: string, scheme: 'light' | 'dark'): string =>
  deriveAccent(accent, scheme).accent;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const GREEN = '#2ea96b';
const PINK = '#f0509c';

afterEach(() => {
  root.removeAttribute('style');
  delete root.dataset['theme'];
  disposeControllers();
});

/** What `app:info` says, as a window that starts is told it. */
const info = (seq: number, accent = GREEN, scheme: 'light' | 'dark' = 'light') => ({
  theme: scheme,
  accent,
  appearanceSeq: seq,
});
const look = (seq: number, accent: string, scheme: 'light' | 'dark' = 'dark') => ({
  theme: scheme,
  accent,
  seq,
});

describe('the assistant bar', () => {
  it('paints the accent of app:info and of the events that come after, and not an older one over a newer one', async () => {
    const fake = createBridge(baseHandlers({ 'app:info': () => info(3) }));
    const stop = await new AssistantController(fake.bridge, voice()).start();
    expect([theme(), fill()]).toEqual(['light', fillOf(GREEN, 'light')]);
    fake.emit('theme:changed', look(2, PINK));
    expect([theme(), fill()]).toEqual(['light', fillOf(GREEN, 'light')]);
    // The bar draws its own things by the theme of the store, which is not to take the older one either.
    expect(useAssistantStore.getState().theme).toBe('light');
    fake.emit('theme:changed', look(4, PINK));
    expect([theme(), fill()]).toEqual(['dark', fillOf(PINK, 'dark')]);
    expect(useAssistantStore.getState().theme).toBe('dark');
    stop();
  });

  it('keeps the look of an event that came before the answer of app:info', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const held = new Promise((resolve) => {
      answer = resolve;
    });
    const fake = createBridge(baseHandlers({ 'app:info': () => held }));
    const started = new AssistantController(fake.bridge, voice()).start();
    await settle();
    fake.emit('theme:changed', look(5, PINK));
    answer(info(4));
    const stop = await started;
    expect([theme(), fill()]).toEqual(['dark', fillOf(PINK, 'dark')]);
    stop();
  });
});

describe('Capture Studio', () => {
  it('paints the accent of the session that it is given and of the events that come after, and not an older session over them', async () => {
    const harness = createStudioHarness();
    await harness.controller.start();
    harness.emit('studio:session', makeSession({ accent: GREEN, appearanceSeq: 3 }));
    await settle();
    expect([theme(), fill()]).toEqual(['dark', fillOf(GREEN, 'dark')]);
    harness.emit('theme:changed', look(4, PINK, 'light'));
    expect([theme(), fill()]).toEqual(['light', fillOf(PINK, 'light')]);
    harness.emit(
      'studio:session',
      makeSession({ id: 'session-2', accent: GREEN, appearanceSeq: 3 }),
    );
    await settle();
    expect(fill()).toBe(fillOf(PINK, 'light'));
  });
});

describe('a pinned screenshot', () => {
  it('paints the accent of app:info and of the events that come after', async () => {
    const harness = createPinHarness({
      handlers: { 'app:info': () => ({ ...APP_INFO, ...info(2) }) },
    });
    await harness.controller.start();
    expect([theme(), fill()]).toEqual(['light', fillOf(GREEN, 'light')]);
    harness.emit('theme:changed', look(3, PINK));
    expect([theme(), fill()]).toEqual(['dark', fillOf(PINK, 'dark')]);
  });
});

describe('the dictation pill', () => {
  it('paints the accent that a start carries, and the events that come after', async () => {
    const fake = createFakeBridge();
    const mic = createFakeMic();
    const controller = new DictationPillController({
      bridge: fake.bridge,
      openMic: vi.fn(() => Promise.resolve(mic.session)),
      earcons: { play: vi.fn(), dispose: vi.fn() },
    });
    const stop = controller.start();
    fake.emit('dictation:start', {
      language: 'en',
      micDeviceId: 'default',
      silenceMs: 800,
      maxSeconds: 60,
      earcons: false,
      theme: 'light',
      accent: GREEN,
      appearanceSeq: 3,
      hotkey: null,
    });
    await settle();
    expect([theme(), fill()]).toEqual(['light', fillOf(GREEN, 'light')]);
    fake.emit('theme:changed', look(4, PINK));
    expect([theme(), fill()]).toEqual(['dark', fillOf(PINK, 'dark')]);
    controller.cancel();
    stop();
  });
});

describe('Circle to Search', () => {
  it('paints the accent of app:info and of the events that come after', async () => {
    const listeners = new Map<string, (payload: unknown) => void>();
    const bridge = {
      role: 'circle',
      invoke: (channel: string): Promise<unknown> => {
        if (channel === 'settings:get') return Promise.resolve(SettingsSchema.parse({}));
        if (channel === 'app:info') return Promise.resolve(info(2));
        return Promise.resolve(null);
      },
      on: (channel: string, listener: (payload: unknown) => void) => {
        listeners.set(channel, listener);
        return () => listeners.delete(channel);
      },
    } as unknown as Bridge<'circle'>;
    const speaker = { speak: () => Promise.resolve(), cancel: () => undefined };
    const stop = await new CircleController(bridge, speaker, useCircleStore).start();
    expect([theme(), fill()]).toEqual(['light', fillOf(GREEN, 'light')]);
    listeners.get('theme:changed')?.(look(3, PINK));
    expect([theme(), fill()]).toEqual(['dark', fillOf(PINK, 'dark')]);
    stop();
  });
});
