import { describe, expect, it } from 'vitest';
import { isJunkRequest, isNotSpeech } from '@shared/speech/junk';

// What Whisper wrote for typing, knocks, music, hums and a murmur with no one asking for anything.
const HEARD_IN_NOISE = [
  '[Music]',
  '[gunshot]',
  '(Bell)',
  '[wind blowing]',
  '[clap clap clap clap clap clap clap clap clap clap clap clap',
  '[clap, clap, clap] [clap, clap, clap] [clap, clap, clap',
  '*coughs*',
  '♪ ♪',
  '',
  ' . ',
  'Subtitles by the Amara.org community',
  'Transcription by CastingWords',
  'We want to have a little fun with our son, but we want to have a little fun with our son, but we want to have a little fun with our son, but we want',
  'the the the the',
];

describe('isNotSpeech', () => {
  it.each(HEARD_IN_NOISE)('takes %j for no speech', (text) => {
    expect(isNotSpeech(text)).toBe(true);
    expect(isJunkRequest(text)).toBe(true);
  });

  it.each([
    'what time is it',
    'no no no',
    'play the song again and again',
    'open notepad (the editor)',
    'मौसम कैसा है',
    'thank you',
    'open amara.org',
    'what is amara.org',
    'यूट्यूब पर सब्सक्राइब कैसे करें',
  ])('takes %j for speech', (text) => {
    expect(isNotSpeech(text)).toBe(false);
  });

  it.each([
    'Amara.org',
    'by the Amara.org community',
    'चैनल को सब्सक्राइब करें',
    'कृपया हमारे चैनल को लाइक, शेयर और सब्सक्राइब करें। धन्यवाद',
  ])('takes the line of credits %j for no speech', (text) => {
    expect(isNotSpeech(text)).toBe(true);
  });
});

describe('isJunkRequest', () => {
  it.each([
    'You',
    'Thank you.',
    'Thanks for watching!',
    'Thank you so much for watching.',
    'Bye.',
    'Okay.',
    'Uh,',
    'I',
    'Hey Beekeeper.',
    'bee keeper',
    'धन्यवाद।',
  ])('asks for nothing: %j', (text) => {
    expect(isJunkRequest(text)).toBe(true);
  });

  it.each([
    'thank you for the reminder',
    'ok google',
    'no',
    'go',
    'volume 50',
    'बंद करो',
    'hey beekeeper what time is it',
  ])('keeps %j', (text) => {
    expect(isJunkRequest(text)).toBe(false);
  });

  it('drops any mix of sound tags and keeps any sentence that holds them', () => {
    let seed = 20_261_223;
    const random = (): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
    const tags = ['[Music]', '(applause)', '*sighs*', '♪ tune ♪', '[static', '(door slams)'];
    const words = ['open', 'the', 'timer', 'weather', 'notes', 'volume'];
    for (let round = 0; round < 200; round += 1) {
      const noise = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
        pick(tags.slice(0, 4)),
      );
      // An unfinished tag comes last: it runs to the end of the text.
      if (random() < 0.3) noise.push(pick(tags.slice(4)));
      expect(isJunkRequest(noise.join(' ')), `seed ${seed}: ${noise.join(' ')}`).toBe(true);
      const said = `set a ${pick(words)} for ${pick(words)}`;
      expect(isJunkRequest(`${pick(tags.slice(0, 4))} ${said}`), `seed ${seed}: ${said}`).toBe(
        false,
      );
    }
  });
});
