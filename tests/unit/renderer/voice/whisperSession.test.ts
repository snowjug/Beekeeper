import { describe, expect, it, vi } from 'vitest';
import type { TranscribeResult } from '@shared/ipc/types';
import { isPhantomTranscript, WhisperRecognitionSession } from '@renderer/lib/voice/whisperSession';

function result(text: string): TranscribeResult {
  return { text, lang: 'en', model: 'small', durationMs: 100, audioMs: 1000 };
}

const handlers = () => ({ onText: vi.fn(), onError: vi.fn() });

function feedSeconds(session: WhisperRecognitionSession, seconds: number, rate = 16_000): void {
  const chunk = new Float32Array(rate / 10).fill(0.3);
  for (let index = 0; index < seconds * 10; index += 1) session.feed(chunk, rate);
}

function sentSamples(transcribe: ReturnType<typeof vi.fn>): Float32Array {
  return (transcribe.mock.calls[0] as unknown as [Float32Array])[0];
}

describe('WhisperRecognitionSession', () => {
  it('sends the buffered utterance once and returns the transcript', async () => {
    const transcribe = vi.fn(() => Promise.resolve(result('  what is the weather  ')));
    const session = new WhisperRecognitionSession(transcribe, handlers());
    feedSeconds(session, 2);

    expect(session.text).toBe('');
    expect(await session.finish()).toBe('what is the weather');
    expect(session.text).toBe('what is the weather');
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(sentSamples(transcribe).length).toBe(32_000);
  });

  it('resamples audio that was not captured at 16 kHz', async () => {
    const transcribe = vi.fn(() => Promise.resolve(result('open chrome')));
    const session = new WhisperRecognitionSession(transcribe, handlers());
    feedSeconds(session, 1, 48_000);
    await session.finish();
    expect(sentSamples(transcribe).length).toBe(16_000);
  });

  it('copies fed chunks so the microphone can reuse its buffer', async () => {
    const transcribe = vi.fn(() => Promise.resolve(result('hello')));
    const session = new WhisperRecognitionSession(transcribe, handlers());
    const reused = new Float32Array(16_000).fill(0.4);
    session.feed(reused, 16_000);
    reused.fill(0);
    await session.finish();
    expect(sentSamples(transcribe)[100]).toBeCloseTo(0.4);
  });

  it('does not send recordings that are too short to contain a command', async () => {
    const transcribe = vi.fn(() => Promise.resolve(result('hmm')));
    const session = new WhisperRecognitionSession(transcribe, handlers());
    session.feed(new Float32Array(1600), 16_000);
    expect(await session.finish()).toBe('');
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('ignores audio beyond the length the engine accepts', async () => {
    const transcribe = vi.fn(() => Promise.resolve(result('long')));
    const session = new WhisperRecognitionSession(transcribe, handlers());
    feedSeconds(session, 70);
    await session.finish();
    expect(sentSamples(transcribe).length).toBeLessThanOrEqual(60 * 16_000);
  });

  it('drops a phantom phrase that follows a very short burst of sound', async () => {
    const transcribe = vi.fn(() => Promise.resolve(result('Thank you.')));
    const noise = new WhisperRecognitionSession(transcribe, handlers(), () => 0.3);
    feedSeconds(noise, 1);
    expect(await noise.finish()).toBe('');

    // However long the sound was: what a television or a fan is made into is no request.
    const long = new WhisperRecognitionSession(transcribe, handlers(), () => 2.5);
    feedSeconds(long, 3);
    expect(await long.finish()).toBe('');
  });

  it.each(['[Music]', '[clap clap clap clap', '(Bell)', 'Subtitles by the Amara.org community'])(
    'drops %j for a request and for an answer, after however much sound',
    async (said) => {
      expect(await heard(said, 5, false)).toBe('');
      expect(await heard(said, 5, true)).toBe('');
    },
  );

  /** What a session gives back for the words that Whisper made of a capture with this much speech in it. */
  async function heard(said: string, speech: number, answering: boolean): Promise<string> {
    const session = new WhisperRecognitionSession(
      vi.fn(() => Promise.resolve(result(said))),
      handlers(),
      () => speech,
      { answering },
    );
    feedSeconds(session, 1);
    return session.finish();
  }

  it('keeps what a question is answered with although noise is taken for it too: "okay", and "thank you" and "bye" for a question about what a message should say (c-cor 062026 F5, 081501 F1)', async () => {
    for (const [said, speech] of [
      // "okay" is kept whatever the speech was, as it was.
      ['Okay.', 0.4],
      ['ok', 0.4],
      ['Okay.', 0.1],
      ['Thank you.', 0.7],
      ['Bye.', 0.4],
      ['Thanks!', 0.4],
      ['Thank you very much.', 1],
      ['धन्यवाद।', 0.5],
    ] as const) {
      expect(await heard(said, speech, true), `${said} after ${speech} s`).toBe(said);
    }
  });

  it('takes for noise what a question may be answered with when there was less speech than it takes to say it: a blip is not the words', async () => {
    for (const [said, speech] of [
      ['Thank you.', 0.3],
      ['Thanks.', 0.1],
      ['Bye.', 0.15],
      ['Thank you very much.', 0.7],
      ['धन्यवाद।', 0.1],
    ] as const) {
      expect(await heard(said, speech, true), `${said} after ${speech} s`).toBe('');
    }
  });

  it('never takes for an answer what nobody answers with, after a short burst of sound: "you", the endings of videos, nothing, a mark of noise', async () => {
    for (const said of [
      'you',
      'You.',
      'Thanks for watching!',
      'Thank you for watching.',
      '.',
      '',
      '[Music]',
      '(applause)',
    ]) {
      expect(await heard(said, 0.9, true), said).toBe('');
    }
    // After speech enough for an utterance they are what was said, as for a request.
    expect(await heard('you', 1.5, true)).toBe('you');
  });

  // A wake can be false, and what a television says then was sent as a request: the phrases that noise is taken for are no request, however long the noise was.
  it('drops what noise is taken for from a request, after however much speech', async () => {
    for (const said of ['Okay.', 'ok', 'Thank you.', 'Bye.', 'Thanks!', 'you']) {
      expect(await heard(said, 0.9, false), said).toBe('');
      expect(await heard(said, 4, false), said).toBe('');
    }
  });

  it('knows from the words and from how much of the capture was speech whether they are noise', () => {
    // Whether the capture was speech is not known: it had speech enough.
    expect(isPhantomTranscript('Thank you.', true)).toBe(false);
    expect(isPhantomTranscript('Thank you.', true, 0.7)).toBe(false);
    expect(isPhantomTranscript('Thank you.', true, 0.3)).toBe(true);
    expect(isPhantomTranscript('you', true, 5)).toBe(true);
    expect(isPhantomTranscript('Thank you.')).toBe(true);
    expect(isPhantomTranscript('okay', true)).toBe(false);
    expect(isPhantomTranscript('okay')).toBe(true);
  });

  it('reports a recognition failure and returns nothing', async () => {
    const failing = handlers();
    const session = new WhisperRecognitionSession(
      () => Promise.reject(new Error('model missing')),
      failing,
    );
    feedSeconds(session, 1);
    expect(await session.finish()).toBe('');
    expect(failing.onError).toHaveBeenCalledWith('model missing');
  });

  it('ignores audio after it was closed', async () => {
    const transcribe = vi.fn(() => Promise.resolve(result('x')));
    const session = new WhisperRecognitionSession(transcribe, handlers());
    session.close();
    feedSeconds(session, 1);
    expect(await session.finish()).toBe('');
    expect(transcribe).not.toHaveBeenCalled();
  });
});

describe('isPhantomTranscript', () => {
  it.each([
    '',
    '.',
    'You',
    'Thank you.',
    'Thanks for watching!',
    '[Music]',
    '(applause)',
    'धन्यवाद।',
  ])('treats %j as a phantom', (text) => {
    expect(isPhantomTranscript(text)).toBe(true);
  });

  it.each(['what time is it', 'thank you for the reminder', 'मौसम कैसा है', 'ok google'])(
    'keeps %j',
    (text) => {
      expect(isPhantomTranscript(text)).toBe(false);
    },
  );
});
