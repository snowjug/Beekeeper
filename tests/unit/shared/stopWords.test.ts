import { describe, expect, it } from 'vitest';
import { isStopText } from '@shared/assistant/stopWords';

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
