import { describe, expect, it } from 'vitest';
import { isStopRequest, isStopText } from '@shared/assistant/stopWords';
import { NOT_STOPS, STOPS } from './stopPhrases';

describe('isStopRequest', () => {
  it.each(STOPS)('takes %j as a request to stop', (text) => {
    expect(isStopRequest(text)).toBe(true);
  });

  it.each(NOT_STOPS)('does not take %j for one', (text) => {
    expect(isStopRequest(text)).toBe(false);
  });

  it('takes the same words in capitals, with a full stop or a question mark, as it takes them without', () => {
    for (const word of ['stop', 'never mind', 'cancel', 'be quiet', "that's all"]) {
      for (const text of [
        word,
        word.toUpperCase(),
        `${word[0]?.toUpperCase() ?? ''}${word.slice(1)}`,
      ]) {
        for (const end of ['', '.', '!', '?', '...']) {
          expect(isStopRequest(`${text}${end}`), `${text}${end}`).toBe(true);
        }
      }
    }
  });

  it('is a request about something else as soon as it says more than the stop words say', () => {
    expect(isStopRequest('stop')).toBe(true);
    expect(isStopRequest('stop the music')).toBe(false);
    expect(isStopRequest('stop at the second one')).toBe(false);
    expect(isStopRequest('close')).toBe(true);
    expect(isStopRequest('close the window')).toBe(false);
  });
});

describe('isStopText', () => {
  it('reads text that the command engine has normalised, and nothing else: capitals and a full stop are not for it', () => {
    expect(isStopText('stop')).toBe(true);
    expect(isStopText('never mind')).toBe(true);
    expect(isStopText('Stop.')).toBe(false);
    expect(isStopText('stop the music')).toBe(false);
    expect(isStopText('')).toBe(false);
  });
});
