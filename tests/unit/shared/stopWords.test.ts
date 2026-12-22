import { describe, expect, it } from 'vitest';
import { isDismissalText, isStopText } from '@shared/assistant/stopWords';

// Whether words are a request to stop is asked of the commands (`AssistantService.readsAsStop`, tested with the real engine in tests/unit/main/assistant/readsAsStop.test.ts). This is the
// English reading that the stop command makes of text that the commands have normalised.
describe('isStopText', () => {
  it('reads text that the command engine has normalised, and nothing else: capitals and a full stop are not for it', () => {
    expect(isStopText('stop')).toBe(true);
    expect(isStopText('never mind')).toBe(true);
    expect(isStopText('Stop.')).toBe(false);
    expect(isStopText('stop the music')).toBe(false);
    expect(isStopText('')).toBe(false);
  });

  it('reads English only: Hindi is the commands’ to rewrite first', () => {
    expect(isStopText('रुको')).toBe(false);
    expect(isStopText('chup')).toBe(false);
  });
});

describe('isDismissalText', () => {
  it('is true for the words that only close the bar or quiet it, and for no other words', () => {
    for (const words of [
      'close',
      'dismiss',
      'never mind',
      'nvm',
      "that's all",
      'enough',
      'be quiet',
      'quiet',
      'forget it',
    ]) {
      expect(isDismissalText(words), words).toBe(true);
    }
    // "stop" and "cancel" say that Beekeeper is to stop what it does.
    for (const words of ['stop', 'stop it', 'stop now', 'cancel', 'cancel that']) {
      expect(isStopText(words), words).toBe(true);
      expect(isDismissalText(words), words).toBe(false);
    }
    // What is no request to stop is no dismissal either.
    for (const words of ['open notepad', 'close the window', 'Stop.', '']) {
      expect(isDismissalText(words), words).toBe(false);
    }
  });
});
