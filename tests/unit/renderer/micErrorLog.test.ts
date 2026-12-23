import { describe, expect, it } from 'vitest';
import { failureForLog, failureFromWindow } from '@shared/failure';
import { MIC_ERROR_HELP, MicError, toMicError, type MicErrorKind } from '@renderer/lib/voice/mic';

// c-sec 112841 F1 (P0): the program keeps a line that a window sends only when every word of it is one of its lists, and a microphone that fails is the failure that a window writes most. Its lines must
// stay in the lists, whatever the words of the message are, or the log would lose the one line that says why the microphone did not open.
describe('what the log keeps of a failure of the microphone of a window', () => {
  it.each(Object.keys(MIC_ERROR_HELP) as MicErrorKind[])(
    'keeps the kind "%s" of a MicError, and none of the words of its message',
    (kind) => {
      const line = failureForLog(
        new MicError(kind, 'words that a person said into the microphone'),
      );
      expect(failureFromWindow(line)).toBe(`MicError (kind ${kind})`);
    },
  );

  it.each([
    ['NotAllowedError', 'denied'],
    ['SecurityError', 'denied'],
    ['NotFoundError', 'no-device'],
    ['OverconstrainedError', 'no-device'],
    ['NotReadableError', 'busy'],
    ['AbortError', 'busy'],
    ['NotSomethingError', 'unknown'],
  ])('keeps what a %s is made into: a MicError of the kind "%s"', (name, kind) => {
    const exception = new DOMException('a device name that a person has', name);
    expect(failureFromWindow(failureForLog(toMicError(exception)))).toBe(`MicError (kind ${kind})`);
  });
});
