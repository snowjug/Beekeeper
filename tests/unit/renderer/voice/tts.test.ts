import { describe, expect, it, vi } from 'vitest';
import { Speaker } from '@renderer/assistant/voice/tts';

describe('Speaker', () => {
  it('ends a reply at once where the webview has no speech synthesis (WebKitGTK)', async () => {
    vi.stubGlobal('window', {});
    const options = {
      voiceUri: '',
      rate: 1,
      onStart: vi.fn(),
      onBoundary: vi.fn(),
      onEnd: vi.fn(),
    };
    const speaker = new Speaker();
    await speaker.speak('Volume 40 percent.', options);
    expect(options.onEnd).toHaveBeenCalledOnce();
    expect(options.onStart).not.toHaveBeenCalled();
    expect(speaker.speaking).toBe(false);
    vi.unstubAllGlobals();
  });
});
