import { describe, expect, it } from 'vitest';
import { isStopRequest } from '@shared/assistant/stopWords';
import { stopCommand } from '@main/commands/assistant/stop';
import { NOT_STOPS, STOPS } from '../../../shared/stopPhrases';
import { matchOf } from '../helpers';

// The stop command takes what it takes, and the bar must keep for the stop the words that the command takes, no more and no fewer:
// words that the bar reads as a stop and the command does not take would be lost (neither an answer nor a stop), and words that the
// command takes and the bar does not would be an answer, and stop nothing (c-docs 163326 F1). Both read the same normalised text.
describe('the stop command and the assistant bar read a stop the same way', () => {
  it.each([...STOPS, ...NOT_STOPS])('agree on %j', (text) => {
    expect(isStopRequest(text)).toBe(matchOf(stopCommand, text) !== null);
  });
});
