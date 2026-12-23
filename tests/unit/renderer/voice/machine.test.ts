/**
 * The voice machine, in two ways: the flows that people go through, one by one, and a model of the runner (a microphone
 * that arrives when it likes, a recognizer and an answer that are late, a speech that is stopped, a Guardian question
 * that opens in the middle of it all) that walks the machine through thousands of random events and checks, after
 * each, what must always hold.
 */
import { describe, expect, it } from 'vitest';
import {
  idleVoice,
  indicatorOf,
  voiceStep,
  type VoiceConfig,
  type VoiceEffect,
  type VoiceEvent,
  type VoiceState,
  type VoiceStep,
} from '@renderer/assistant/voice/machine';
import { property, Random } from '../../support/property';

const CONFIG: VoiceConfig = { followUpMs: 5_000, conversationMs: 60_000 };

/** Several events, one after the other: the state at the end and every effect on the way. */
function run(events: readonly VoiceEvent[], from: VoiceState = idleVoice(), config = CONFIG) {
  let state = from;
  const effects: VoiceEffect[] = [];
  for (const event of events) {
    const step = voiceStep(state, event, config);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}

const kinds = (effects: readonly VoiceEffect[]): string[] => effects.map((effect) => effect.type);

describe('one request by voice', () => {
  it('goes from the press to the answer: the microphone is asked for, read, closed, and the words are submitted once', () => {
    let step = voiceStep(idleVoice(), { type: 'activate', mode: 'one-shot', now: 0 }, CONFIG);
    expect(step.effects).toEqual([{ type: 'openMic', epoch: 1 }]);
    expect(indicatorOf(step.state)).toBe('opening');

    step = voiceStep(step.state, { type: 'micOpened', epoch: 1 }, CONFIG);
    expect(indicatorOf(step.state)).toBe('listening');

    step = voiceStep(step.state, { type: 'captureEnded', epoch: 1, hadSpeech: true }, CONFIG);
    expect(step.effects).toEqual([{ type: 'closeMic' }]);
    expect(step.state).toMatchObject({ capture: 'closed', turn: 'recognizing' });
    expect(indicatorOf(step.state)).toBe('off');

    step = voiceStep(step.state, { type: 'heard', epoch: 1, text: '  open notepad ' }, CONFIG);
    expect(step.effects).toEqual([{ type: 'submit', epoch: 1, text: 'open notepad' }]);
    expect(step.state.turn).toBe('answering');

    step = voiceStep(step.state, { type: 'answered', epoch: 1, spoken: true, now: 10 }, CONFIG);
    expect(step.effects).toEqual([{ type: 'speak', epoch: 1 }]);

    step = voiceStep(step.state, { type: 'spoken', epoch: 1, now: 20 }, CONFIG);
    expect(step.state).toEqual({ ...idleVoice(), epoch: 1 });
    expect(step.effects).toEqual([]);
  });

  it('never opens the microphone again after the answer, whether it was spoken or not', () => {
    const start: VoiceEvent[] = [
      { type: 'activate', mode: 'one-shot', now: 0 },
      { type: 'micOpened', epoch: 1 },
      { type: 'captureEnded', epoch: 1, hadSpeech: true },
      { type: 'heard', epoch: 1, text: 'hello' },
    ];
    const silent = run([...start, { type: 'answered', epoch: 1, spoken: false, now: 5 }]);
    expect(silent.state).toMatchObject({ mode: 'idle', capture: 'closed', turn: 'none' });
    expect(kinds(silent.effects)).toEqual(['openMic', 'closeMic', 'submit']);

    const aloud = run([
      ...start,
      { type: 'answered', epoch: 1, spoken: true, now: 5 },
      { type: 'spoken', epoch: 1, now: 9 },
    ]);
    expect(aloud.state).toMatchObject({ mode: 'idle', capture: 'closed', turn: 'none' });
    expect(kinds(aloud.effects)).toEqual(['openMic', 'closeMic', 'submit', 'speak']);
  });

  it('says that nothing was heard, and goes quiet, when the capture ends without speech or the words come back empty', () => {
    const open: VoiceEvent[] = [
      { type: 'activate', mode: 'one-shot', now: 0 },
      { type: 'micOpened', epoch: 1 },
    ];
    const none = run([...open, { type: 'captureEnded', epoch: 1, hadSpeech: false }]);
    expect(none.state.mode).toBe('idle');
    expect(none.effects).toContainEqual({ type: 'notice', kind: 'nothing-heard' });
    expect(none.effects).toContainEqual({ type: 'closeMic' });

    const empty = run([
      ...open,
      { type: 'captureEnded', epoch: 1, hadSpeech: true },
      { type: 'heard', epoch: 1, text: ' \n ' },
    ]);
    expect(empty.state.mode).toBe('idle');
    expect(empty.effects).toContainEqual({ type: 'notice', kind: 'nothing-heard' });
    expect(kinds(empty.effects)).not.toContain('submit');
  });

  it('says that the capture could not be set up when the microphone opened and what hears it could not be made: the microphone is closed', () => {
    const failed = run([
      { type: 'activate', mode: 'one-shot', now: 0 },
      { type: 'micOpened', epoch: 1 },
      { type: 'micFailed', epoch: 1 },
    ]);
    expect(failed.state).toMatchObject({ mode: 'idle', capture: 'closed', turn: 'none' });
    expect(failed.effects.slice(-2)).toEqual([
      { type: 'closeMic' },
      { type: 'notice', kind: 'mic-failed' },
    ]);
    // Of an earlier capture it changes nothing.
    const stale = run([
      { type: 'activate', mode: 'one-shot', now: 0 },
      { type: 'stop' },
      { type: 'activate', mode: 'one-shot', now: 1 },
      { type: 'micOpened', epoch: 3 },
      { type: 'micFailed', epoch: 1 },
    ]);
    expect(stale.state).toMatchObject({ capture: 'listening', epoch: 3 });
  });

  it('says that the microphone did not open, and does not read what it never had', () => {
    const failed = run([
      { type: 'activate', mode: 'one-shot', now: 0 },
      { type: 'micFailed', epoch: 1 },
    ]);
    expect(failed.state).toMatchObject({ mode: 'idle', capture: 'closed' });
    expect(failed.effects).toContainEqual({ type: 'notice', kind: 'mic-failed' });
  });
});

describe('asked again while the first request is still being dealt with', () => {
  const heard: VoiceEvent[] = [
    { type: 'activate', mode: 'one-shot', now: 0 },
    { type: 'micOpened', epoch: 1 },
    { type: 'captureEnded', epoch: 1, hadSpeech: true },
  ];

  it('while the words are being read is not heard: the reading goes on and the request is the first one', () => {
    const { state, effects } = run([...heard, { type: 'activate', mode: 'one-shot', now: 5 }]);
    expect(state).toMatchObject({
      epoch: 1,
      mode: 'one-shot',
      capture: 'closed',
      turn: 'recognizing',
    });
    expect(kinds(effects)).toEqual(['openMic', 'closeMic']);
  });

  it('while the request is being answered starts a request of its own: the microphone is asked for in a capture of its own, and what the first one says late changes nothing', () => {
    const { state, effects } = run([
      ...heard,
      { type: 'heard', epoch: 1, text: 'what time is it' },
      { type: 'activate', mode: 'one-shot', now: 5 },
      { type: 'answered', epoch: 1, spoken: true, now: 6 },
      { type: 'spoken', epoch: 1, now: 7 },
    ]);
    expect(state).toMatchObject({ epoch: 2, mode: 'one-shot', capture: 'opening', turn: 'none' });
    expect(effects.at(-1)).toEqual({ type: 'openMic', epoch: 2 });
    expect(kinds(effects)).not.toContain('speak');
    expect(kinds(effects).filter((kind) => kind === 'submit')).toHaveLength(1);
  });

  it('while the answer is spoken cuts the speech before it asks for the microphone', () => {
    const { state, effects } = run([
      ...heard,
      { type: 'heard', epoch: 1, text: 'what time is it' },
      { type: 'answered', epoch: 1, spoken: true, now: 5 },
      { type: 'activate', mode: 'one-shot', now: 6 },
    ]);
    expect(effects.slice(-2)).toEqual([{ type: 'stopSpeaking' }, { type: 'openMic', epoch: 2 }]);
    expect(state).toMatchObject({ epoch: 2, capture: 'opening', turn: 'none' });
  });

  it('for a conversation begins it with the end of its own, as one that begins from nothing does', () => {
    const { state, effects } = run([
      ...heard,
      { type: 'heard', epoch: 1, text: 'what time is it' },
      { type: 'activate', mode: 'conversation', now: 5 },
    ]);
    expect(state).toMatchObject({
      mode: 'conversation',
      capture: 'opening',
      endsAt: 5 + CONFIG.conversationMs,
      followUpUntil: null,
    });
    expect(effects.at(-1)).toEqual({ type: 'openMic', epoch: 2 });
  });

  it('while a conversation is answered is left to the conversation: that is not a new request', () => {
    const { state, effects } = run([
      { type: 'activate', mode: 'conversation', now: 0 },
      { type: 'micOpened', epoch: 1 },
      { type: 'captureEnded', epoch: 1, hadSpeech: true },
      { type: 'heard', epoch: 1, text: 'hello' },
      { type: 'activate', mode: 'one-shot', now: 5 },
    ]);
    expect(state).toMatchObject({ epoch: 1, mode: 'conversation', turn: 'answering' });
    expect(kinds(effects)).toEqual(['openMic', 'closeMic', 'submit']);
  });
});

describe('a stop', () => {
  const answering: VoiceEvent[] = [
    { type: 'activate', mode: 'one-shot', now: 0 },
    { type: 'micOpened', epoch: 1 },
    { type: 'captureEnded', epoch: 1, hadSpeech: true },
  ];

  it('during the reading of the words submits nothing, whenever the recognizer comes back', () => {
    const { state, effects } = run([
      ...answering,
      { type: 'stop' },
      { type: 'heard', epoch: 1, text: 'delete everything' },
    ]);
    expect(state).toMatchObject({ mode: 'idle', turn: 'none' });
    expect(kinds(effects)).not.toContain('submit');
  });

  it('during the reading of the words gives the recognizer up at once, and at no other time', () => {
    const reading = run([...answering, { type: 'stop' }]);
    expect(reading.effects.at(-1)).toEqual({ type: 'cancelRecognition' });

    for (const events of [
      [{ type: 'activate', mode: 'one-shot', now: 0 }] as VoiceEvent[],
      [
        { type: 'activate', mode: 'one-shot', now: 0 },
        { type: 'micOpened', epoch: 1 },
      ] as VoiceEvent[],
      [...answering, { type: 'heard', epoch: 1, text: 'hello' }] as VoiceEvent[],
    ]) {
      expect(kinds(run([...events, { type: 'stop' }]).effects)).not.toContain('cancelRecognition');
    }
  });

  it('during the answer plays nothing when the answer comes late', () => {
    const { state, effects } = run([
      ...answering,
      { type: 'heard', epoch: 1, text: 'hello' },
      { type: 'stop' },
      { type: 'answered', epoch: 1, spoken: true, now: 3 },
    ]);
    expect(state.mode).toBe('idle');
    expect(kinds(effects)).not.toContain('speak');
  });

  it('during the speech stops it, and what its end says afterwards changes nothing', () => {
    const { state, effects } = run([
      ...answering,
      { type: 'heard', epoch: 1, text: 'hello' },
      { type: 'answered', epoch: 1, spoken: true, now: 3 },
      { type: 'stop' },
      { type: 'spoken', epoch: 1, now: 4 },
    ]);
    expect(effects).toContainEqual({ type: 'stopSpeaking' });
    expect(state).toMatchObject({ mode: 'idle', capture: 'closed', turn: 'none' });
  });

  it('while the microphone is being asked for closes it, and lets go of it unread when it arrives', () => {
    const asked = run([{ type: 'activate', mode: 'one-shot', now: 0 }, { type: 'stop' }]);
    expect(asked.effects).toContainEqual({ type: 'closeMic' });
    const arrived = voiceStep(asked.state, { type: 'micOpened', epoch: 1 }, CONFIG);
    expect(arrived.effects).toEqual([{ type: 'releaseLateMic' }]);
    expect(arrived.state).toBe(asked.state);
  });

  it('is not undone by the microphone of the capture before it, when the user asks to talk again at once', () => {
    const { state, effects } = run([
      { type: 'activate', mode: 'one-shot', now: 0 },
      { type: 'stop' },
      { type: 'activate', mode: 'one-shot', now: 1 },
      { type: 'micOpened', epoch: 1 },
    ]);
    expect(effects.at(-1)).toEqual({ type: 'releaseLateMic' });
    expect(state).toMatchObject({ capture: 'opening', epoch: 3 });
  });
});

// p4-code-review CR#5: a click away from the bar was a stop, which took back the answer to a request by voice that was on its way.
describe('a click away from the bar', () => {
  const sent: VoiceEvent[] = [
    { type: 'activate', mode: 'one-shot', now: 0 },
    { type: 'micOpened', epoch: 1 },
    { type: 'captureEnded', epoch: 1, hadSpeech: true },
    { type: 'heard', epoch: 1, text: 'what is the weather' },
  ];

  it('leaves the answer to a request that was sent as it is: the answer is said when it comes', () => {
    const waiting = run(sent);
    const away = voiceStep(waiting.state, { type: 'away' }, CONFIG);
    expect(away.state).toBe(waiting.state);
    expect(away.effects).toEqual([]);

    const said = run([
      ...sent,
      { type: 'away' },
      { type: 'answered', epoch: 1, spoken: true, now: 5 },
    ]);
    expect(said.effects.at(-1)).toEqual({ type: 'speak', epoch: 1 });
    expect(said.state).toMatchObject({ mode: 'one-shot', turn: 'speaking', epoch: 1 });
  });

  it.each([
    ['the microphone is being asked for', [{ type: 'activate', mode: 'one-shot', now: 0 }]],
    [
      'the microphone is open',
      [
        { type: 'activate', mode: 'one-shot', now: 0 },
        { type: 'micOpened', epoch: 1 },
      ],
    ],
    ['the words are being read', sent.slice(0, 3)],
    ['the answer is being said', [...sent, { type: 'answered', epoch: 1, spoken: true, now: 5 }]],
    [
      'a conversation waits for its answer',
      [
        { type: 'activate', mode: 'conversation', now: 0 },
        { type: 'micOpened', epoch: 1 },
        { type: 'captureEnded', epoch: 1, hadSpeech: true },
        { type: 'heard', epoch: 1, text: 'what is the weather' },
      ],
    ],
    [
      'a conversation listens',
      [
        { type: 'activate', mode: 'conversation', now: 0 },
        { type: 'micOpened', epoch: 1 },
      ],
    ],
    ['nothing is going on', []],
  ] as Array<[string, VoiceEvent[]]>)(
    'is a stop for everything else: the same state and the same effects when %s',
    (_when, events) => {
      const away = run([...events, { type: 'away' }]);
      const stop = run([...events, { type: 'stop' }]);
      expect(away.state).toEqual(stop.state);
      expect(away.effects).toEqual(stop.effects);
    },
  );

  it('does not hold the answer against a stop, or a request of its own, that comes after it', () => {
    const stopped = run([
      ...sent,
      { type: 'away' },
      { type: 'stop' },
      { type: 'answered', epoch: 1, spoken: true, now: 5 },
    ]);
    expect(kinds(stopped.effects)).not.toContain('speak');
    expect(stopped.state).toMatchObject({ mode: 'idle', epoch: 2 });

    const asked = run([
      ...sent,
      { type: 'away' },
      { type: 'activate', mode: 'one-shot', now: 4 },
      { type: 'answered', epoch: 1, spoken: true, now: 5 },
    ]);
    expect(kinds(asked.effects)).not.toContain('speak');
    expect(asked.state).toMatchObject({ epoch: 2, capture: 'opening' });
  });
});

describe('a question of Guardian', () => {
  it('is not to be answered by voice: it ends what is under way, drops what is heard, and a new request waits for the question', () => {
    const open = run([
      { type: 'activate', mode: 'one-shot', now: 0 },
      { type: 'micOpened', epoch: 1 },
      { type: 'captureEnded', epoch: 1, hadSpeech: true },
      { type: 'gate', open: true },
      { type: 'heard', epoch: 1, text: 'yes, allow it' },
    ]);
    expect(open.state).toMatchObject({ mode: 'idle', gated: true, turn: 'none' });
    expect(kinds(open.effects)).not.toContain('submit');
    expect(open.effects).toContainEqual({ type: 'notice', kind: 'look-at-screen' });

    const refused = voiceStep(open.state, { type: 'activate', mode: 'one-shot', now: 5 }, CONFIG);
    expect(refused.effects).toEqual([{ type: 'notice', kind: 'look-at-screen' }]);
    expect(refused.state).toBe(open.state);

    const answered = run(
      [
        { type: 'gate', open: false },
        { type: 'activate', mode: 'one-shot', now: 6 },
      ],
      open.state,
    );
    expect(answered.state).toMatchObject({ gated: false, mode: 'one-shot', capture: 'opening' });
  });
});

describe('a conversation', () => {
  const first: VoiceEvent[] = [
    { type: 'activate', mode: 'conversation', now: 1_000 },
    { type: 'micOpened', epoch: 1 },
    { type: 'speechStarted', epoch: 1 },
    { type: 'captureEnded', epoch: 1, hadSpeech: true },
    { type: 'heard', epoch: 1, text: 'what time is it' },
    { type: 'answered', epoch: 1, spoken: true, now: 3_000 },
  ];

  it('listens for the next request when the answer has been spoken, for a time of its own, and the microphone has an epoch of its own', () => {
    const { state, effects } = run([...first, { type: 'spoken', epoch: 1, now: 4_000 }]);
    expect(state).toMatchObject({
      mode: 'conversation',
      capture: 'opening',
      epoch: 2,
      followUpUntil: 9_000,
    });
    expect(effects.at(-1)).toEqual({ type: 'openMic', epoch: 2 });
    // What the first capture still has to say is not for this one.
    const late = voiceStep(state, { type: 'heard', epoch: 1, text: 'old news' }, CONFIG);
    expect(late.state).toBe(state);
    expect(late.effects).toEqual([]);
  });

  it('ends when nobody speaks in the time that it waits, with a notice, and the microphone is closed', () => {
    const waiting = run([
      ...first,
      { type: 'spoken', epoch: 1, now: 4_000 },
      { type: 'micOpened', epoch: 2 },
    ]);
    expect(voiceStep(waiting.state, { type: 'tick', now: 8_999 }, CONFIG).effects).toEqual([]);
    const lapsed = voiceStep(waiting.state, { type: 'tick', now: 9_000 }, CONFIG);
    expect(lapsed.state).toMatchObject({ mode: 'idle', capture: 'closed' });
    expect(lapsed.effects).toEqual([
      { type: 'closeMic' },
      { type: 'notice', kind: 'conversation-ended' },
    ]);
  });

  it('says that the conversation is over, and not that nothing was heard, when the end of the wait for the next request comes with no speech', () => {
    const waiting = run([
      ...first,
      { type: 'spoken', epoch: 1, now: 4_000 },
      { type: 'micOpened', epoch: 2 },
    ]);
    const over = voiceStep(
      waiting.state,
      { type: 'captureEnded', epoch: 2, hadSpeech: false },
      CONFIG,
    );
    expect(over.state.mode).toBe('idle');
    expect(over.effects).toEqual([
      { type: 'closeMic' },
      { type: 'notice', kind: 'conversation-ended' },
    ]);
  });

  it('does not run out in the middle of what the user says: speaking stops the wait for them', () => {
    const waiting = run([
      ...first,
      { type: 'spoken', epoch: 1, now: 4_000 },
      { type: 'micOpened', epoch: 2 },
    ]);
    const speaking = voiceStep(waiting.state, { type: 'speechStarted', epoch: 2 }, CONFIG);
    expect(speaking.state.followUpUntil).toBeNull();
    expect(voiceStep(speaking.state, { type: 'tick', now: 20_000 }, CONFIG).effects).toEqual([]);
  });

  it('is over at the time that was fixed when it began, whatever is said in it: each wait is cut at that time, and none begins after it', () => {
    // 60 s from 1 s: it is over at 61 s. A request answered at 59 s waits for 2 s only.
    const late = run([...first, { type: 'spoken', epoch: 1, now: 59_000 }]);
    expect(late.state.followUpUntil).toBe(61_000);
    // The answer of the next one is over after the end: the conversation ends, and the microphone is not opened.
    const ending = run(
      [
        { type: 'micOpened', epoch: 2 },
        { type: 'speechStarted', epoch: 2 },
        { type: 'captureEnded', epoch: 2, hadSpeech: true },
        { type: 'heard', epoch: 2, text: 'and another thing' },
        { type: 'answered', epoch: 2, spoken: true, now: 60_000 },
        { type: 'spoken', epoch: 2, now: 62_000 },
      ],
      late.state,
    );
    expect(ending.state).toMatchObject({ mode: 'idle', capture: 'closed' });
    expect(kinds(ending.effects)).not.toContain('openMic');
    expect(ending.effects.at(-1)).toEqual({ type: 'notice', kind: 'conversation-ended' });
  });

  it('is not cut in the middle of an answer that is given after the end: it ends when the answer has been played', () => {
    const waiting = run([
      ...first,
      { type: 'spoken', epoch: 1, now: 4_000 },
      { type: 'micOpened', epoch: 2 },
      { type: 'speechStarted', epoch: 2 },
      { type: 'captureEnded', epoch: 2, hadSpeech: true },
      { type: 'heard', epoch: 2, text: 'again' },
      { type: 'answered', epoch: 2, spoken: true, now: 50_000 },
    ]);
    expect(voiceStep(waiting.state, { type: 'tick', now: 70_000 }, CONFIG)).toEqual({
      state: waiting.state,
      effects: [],
    });
  });
});

describe('talking over an answer', () => {
  /** A conversation that was begun for it, up to the answer that is spoken (the microphone for the voice over it is asked for). */
  const speaking: readonly VoiceEvent[] = [
    { type: 'activate', mode: 'conversation', now: 0, barge: true },
    { type: 'micOpened', epoch: 1 },
    { type: 'captureEnded', epoch: 1, hadSpeech: true },
    { type: 'heard', epoch: 1, text: 'tell me about bees' },
    { type: 'answered', epoch: 1, spoken: true, now: 100 },
  ];
  /** The same, with the microphone that listens over the answer open. */
  const monitoring: readonly VoiceEvent[] = [...speaking, { type: 'micOpened', epoch: 1 }];

  it('asks for the microphone as the answer is spoken, and shows it as open from then on', () => {
    const asked = run(speaking);
    expect(asked.effects.slice(-2)).toEqual([
      { type: 'speak', epoch: 1 },
      { type: 'openMonitor', epoch: 1 },
    ]);
    expect(asked.state).toMatchObject({ capture: 'opening', turn: 'speaking', barge: 'armed' });
    expect(indicatorOf(asked.state)).toBe('opening');

    const open = run(monitoring);
    expect(open.state).toMatchObject({ capture: 'monitoring', turn: 'speaking' });
    expect(indicatorOf(open.state)).toBe('listening');
    // It listens for a voice and no more: what ends a capture, or begins a word, is nothing to it.
    expect(
      voiceStep(open.state, { type: 'captureEnded', epoch: 1, hadSpeech: true }, CONFIG).state,
    ).toBe(open.state);
    expect(voiceStep(open.state, { type: 'speechStarted', epoch: 1 }, CONFIG).state).toBe(
      open.state,
    );
  });

  it('keeps the microphone closed while an answer is spoken when the conversation was not begun for it, and in a request by voice', () => {
    /** The same walk, begun another way. */
    const begun = (start: VoiceEvent): VoiceEvent[] => [start, ...speaking.slice(1)];
    const notAsked = run(begun({ type: 'activate', mode: 'conversation', now: 0, barge: false }));
    expect(kinds(notAsked.effects)).not.toContain('openMonitor');
    expect(notAsked.state).toMatchObject({ capture: 'closed', turn: 'speaking', barge: 'off' });

    const oneShot = run(begun({ type: 'activate', mode: 'one-shot', now: 0, barge: true }));
    expect(kinds(oneShot.effects)).not.toContain('openMonitor');
    expect(oneShot.state).toMatchObject({ capture: 'closed', barge: 'off' });

    // An answer with nothing to say has nothing to talk over.
    const silent = run([
      ...speaking.slice(0, -1),
      { type: 'answered', epoch: 1, spoken: false, now: 100 },
    ]);
    expect(kinds(silent.effects)).not.toContain('openMonitor');
  });

  it('cuts the answer when a voice is heard over it, and listens for what the voice says on the same microphone', () => {
    const { state, effects } = voiceStep(
      run(monitoring).state,
      { type: 'barge', epoch: 1, now: 2_000 },
      CONFIG,
    );
    expect(effects).toEqual([{ type: 'stopSpeaking' }, { type: 'listenOnMonitor', epoch: 2 }]);
    expect(state).toMatchObject({
      epoch: 2,
      capture: 'listening',
      turn: 'none',
      barge: 'cut',
      followUpUntil: 2_000 + CONFIG.followUpMs,
    });
    // The microphone was open the whole time: it is not closed and asked for again (the effects above are all there are).
    expect(indicatorOf(state)).toBe('listening');
    // The end of the speech that was cut changes nothing: it is of an answer that is over.
    expect(voiceStep(state, { type: 'spoken', epoch: 1, now: 2_100 }, CONFIG).state).toBe(state);
  });

  it('is ignored when it is late, or when no microphone listens over an answer, or when the answer was cut once already', () => {
    const open = run(monitoring);
    expect(voiceStep(open.state, { type: 'barge', epoch: 0, now: 5 }, CONFIG).state).toBe(
      open.state,
    );
    expect(voiceStep(run(speaking).state, { type: 'barge', epoch: 1, now: 5 }, CONFIG)).toEqual({
      state: run(speaking).state,
      effects: [],
    });
    const cut = run([...monitoring, { type: 'barge', epoch: 1, now: 2_000 }]);
    expect(voiceStep(cut.state, { type: 'barge', epoch: 2, now: 2_001 }, CONFIG).state).toBe(
      cut.state,
    );
    // No answer is cut when nothing was asked for.
    const plain = run([
      { type: 'activate', mode: 'conversation', now: 0 },
      { type: 'micOpened', epoch: 1 },
      { type: 'captureEnded', epoch: 1, hadSpeech: true },
      { type: 'heard', epoch: 1, text: 'hello' },
      { type: 'answered', epoch: 1, spoken: true, now: 5 },
    ]);
    expect(voiceStep(plain.state, { type: 'barge', epoch: 1, now: 6 }, CONFIG).state).toBe(
      plain.state,
    );
  });

  it('arms again when something was said after a cut, and ends the conversation when nothing was: a cut that was no voice is not repeated', () => {
    const cut = [...monitoring, { type: 'barge', epoch: 1, now: 2_000 } as const];
    const spoke = run([
      ...cut,
      { type: 'speechStarted', epoch: 2 },
      { type: 'captureEnded', epoch: 2, hadSpeech: true },
    ]);
    expect(spoke.state).toMatchObject({ turn: 'recognizing', barge: 'armed' });

    const quiet = run([...cut, { type: 'captureEnded', epoch: 2, hadSpeech: false }]);
    expect(quiet.state).toMatchObject({ mode: 'idle', capture: 'closed', barge: 'off' });
    expect(quiet.effects.slice(-2)).toEqual([
      { type: 'closeMic' },
      { type: 'notice', kind: 'conversation-ended' },
    ]);
  });

  it('lets the answer be said to its end when nobody talks over it: the microphone that listened is let go of, and the next one is asked for', () => {
    const { state, effects } = voiceStep(
      run(monitoring).state,
      { type: 'spoken', epoch: 1, now: 3_000 },
      CONFIG,
    );
    expect(effects).toEqual([{ type: 'closeMic' }, { type: 'openMic', epoch: 2 }]);
    expect(state).toMatchObject({
      epoch: 2,
      capture: 'opening',
      turn: 'none',
      followUpUntil: 3_000 + CONFIG.followUpMs,
    });
  });

  it('is ended with the conversation, and not before the answer: the microphone goes, the speech goes on, and the conversation ends when it is said', () => {
    const open = run(monitoring);
    const capped = voiceStep(open.state, { type: 'tick', now: CONFIG.conversationMs }, CONFIG);
    expect(capped.effects).toEqual([{ type: 'closeMic' }]);
    expect(capped.state).toMatchObject({ capture: 'closed', turn: 'speaking', barge: 'off' });
    expect(voiceStep(open.state, { type: 'tick', now: 10 }, CONFIG).state).toBe(open.state);

    const over = voiceStep(
      capped.state,
      { type: 'spoken', epoch: 1, now: CONFIG.conversationMs + 5 },
      CONFIG,
    );
    expect(over.state).toMatchObject({ mode: 'idle' });
    expect(over.effects).toEqual([{ type: 'notice', kind: 'conversation-ended' }]);
  });

  it('is not asked for when the conversation is over by the time the answer comes', () => {
    const { state, effects } = run([
      ...speaking.slice(0, -1),
      { type: 'answered', epoch: 1, spoken: true, now: CONFIG.conversationMs },
    ]);
    expect(effects.at(-1)).toEqual({ type: 'speak', epoch: 1 });
    expect(kinds(effects)).not.toContain('openMonitor');
    expect(state).toMatchObject({ capture: 'closed', turn: 'speaking' });
  });

  it('cuts the answer and ends the conversation, when a voice is heard after the end of the conversation', () => {
    const { state, effects } = run([
      ...monitoring,
      { type: 'barge', epoch: 1, now: CONFIG.conversationMs + 1 },
    ]);
    expect(state).toMatchObject({ mode: 'idle', capture: 'closed', turn: 'none', epoch: 2 });
    expect(effects.slice(-3)).toEqual([
      { type: 'stopSpeaking' },
      { type: 'closeMic' },
      { type: 'notice', kind: 'conversation-ended' },
    ]);
  });

  it('gives up the microphone quietly when it cannot be opened or when what is said can no longer be told from a voice: the answer goes on', () => {
    const failed = run([...speaking, { type: 'micFailed', epoch: 1 }]);
    expect(failed.state).toMatchObject({ capture: 'closed', turn: 'speaking', barge: 'failed' });
    expect(failed.effects.slice(-2)).toEqual([
      { type: 'speak', epoch: 1 },
      { type: 'openMonitor', epoch: 1 },
    ]);
    // The conversation is not ended: the next request is listened for once the answer has been said.
    const next = voiceStep(failed.state, { type: 'spoken', epoch: 1, now: 500 }, CONFIG);
    expect(next.effects).toEqual([{ type: 'openMic', epoch: 2 }]);

    const lost = voiceStep(run(monitoring).state, { type: 'monitorLost', epoch: 1 }, CONFIG);
    expect(lost.effects).toEqual([{ type: 'closeMic' }]);
    expect(lost.state).toMatchObject({ capture: 'closed', turn: 'speaking', barge: 'off' });
    // Late, or with nothing to lose: nothing.
    expect(voiceStep(lost.state, { type: 'monitorLost', epoch: 1 }, CONFIG).state).toBe(lost.state);
    expect(
      voiceStep(run(monitoring).state, { type: 'monitorLost', epoch: 0 }, CONFIG).effects,
    ).toEqual([]);
  });

  it('is ended by a stop, and by a question of Guardian that opens: the microphone and the speech go, and a microphone that arrives late is let go of', () => {
    const stopped = voiceStep(run(monitoring).state, { type: 'stop' }, CONFIG);
    expect(stopped.effects).toEqual([{ type: 'closeMic' }, { type: 'stopSpeaking' }]);
    expect(stopped.state).toMatchObject({ mode: 'idle', capture: 'closed', barge: 'off' });

    const gated = voiceStep(run(monitoring).state, { type: 'gate', open: true }, CONFIG);
    expect(gated.effects).toEqual([
      { type: 'closeMic' },
      { type: 'stopSpeaking' },
      { type: 'notice', kind: 'look-at-screen' },
    ]);

    // Stopped while the microphone was being opened: it is let go of unread when it arrives.
    const pending = run([...speaking, { type: 'stop' }, { type: 'micOpened', epoch: 1 }]);
    expect(pending.effects.at(-1)).toEqual({ type: 'releaseLateMic' });
    expect(pending.state.capture).toBe('closed');
  });

  // c-wire 122147 F7: a voice that was lost for want of the switch or of a voice that can be listened over was lost for the whole
  // conversation, and a switch that was turned on in the middle of it did nothing; a microphone that failed was not told from it.
  describe('a conversation that is not listening over its answers', () => {
    /** The answer is over, the next request is heard (the `epoch` after `from`), and what `arm` says comes before its answer is given. */
    const round = (from: number, arm: readonly VoiceEvent[]): VoiceEvent[] => [
      { type: 'spoken', epoch: from, now: 200 * from },
      { type: 'micOpened', epoch: from + 1 },
      { type: 'captureEnded', epoch: from + 1, hadSpeech: true },
      { type: 'heard', epoch: from + 1, text: 'and what of the winter' },
      ...arm,
      { type: 'answered', epoch: from + 1, spoken: true, now: 300 * from },
    ];
    const lost: VoiceEvent = { type: 'monitorLost', epoch: 1 };
    const listenedOver = (events: readonly VoiceEvent[]): boolean =>
      kinds(run(events).effects.slice(-2)).includes('openMonitor');

    it('is armed again when listening over its answers is allowed at the next one: the switch is turned on, or the voice is one that gives what it plays', () => {
      const allowed = run([...speaking, lost, ...round(1, [{ type: 'bargeAllowed', epoch: 2 }])]);

      expect(allowed.effects.slice(-2)).toEqual([
        { type: 'speak', epoch: 2 },
        { type: 'openMonitor', epoch: 2 },
      ]);
      expect(allowed.state).toMatchObject({ barge: 'armed', capture: 'opening', turn: 'speaking' });
    });

    it('is not listened over while it is not allowed: the answer is said and no microphone is asked for', () => {
      const refused = run([...speaking, lost, ...round(1, [])]);

      // The answer is said, and what is asked for after it would be a microphone: there is none.
      expect(refused.effects.at(-1)).toEqual({ type: 'speak', epoch: 2 });
      expect(refused.state).toMatchObject({ barge: 'off', capture: 'closed', turn: 'speaking' });
    });

    it('goes on, answer after answer, as the switch is turned off and on: only the answers that are allowed are listened over', () => {
      const answers = [...speaking, lost];
      // The second answer is not allowed (the switch is off), the third is, the fourth is not, the fifth is again.
      expect(listenedOver([...answers, ...round(1, [])])).toBe(false);
      const third = [
        ...answers,
        ...round(1, []),
        ...round(2, [{ type: 'bargeAllowed', epoch: 3 }]),
      ];
      expect(listenedOver(third)).toBe(true);
      const fourth = [...third, { type: 'monitorLost', epoch: 3 } as const, ...round(3, [])];
      expect(listenedOver(fourth)).toBe(false);
      const fifth = [...fourth, ...round(4, [{ type: 'bargeAllowed', epoch: 5 }])];
      expect(listenedOver(fifth)).toBe(true);
    });

    it.each([
      [
        'could not be judged: the speed of the microphone, a judge that cannot be made, or one that gives up',
        { type: 'monitorFailed', epoch: 1 },
      ],
      ['could not be opened', { type: 'micFailed', epoch: 1 }],
    ] as Array<[string, VoiceEvent]>)(
      'stays off for the whole conversation when the microphone for it %s, whatever the switch does',
      (_why, failure) => {
        const failed = run([...speaking, failure]);
        expect(failed.state).toMatchObject({
          barge: 'failed',
          capture: 'closed',
          turn: 'speaking',
        });

        const again = run([
          ...speaking,
          failure,
          ...round(1, [{ type: 'bargeAllowed', epoch: 2 }]),
        ]);
        expect(again.state).toMatchObject({ barge: 'failed', capture: 'closed', turn: 'speaking' });
        expect(again.effects.at(-1)).toEqual({ type: 'speak', epoch: 2 });
      },
    );

    it('closes the microphone that listens when it fails, and keeps the answer: the same as a voice that was lost, but for good', () => {
      const failed = run([...monitoring, { type: 'monitorFailed', epoch: 1 }]);
      expect(failed.effects.at(-1)).toEqual({ type: 'closeMic' });
      expect(failed.state).toMatchObject({ capture: 'closed', turn: 'speaking', barge: 'failed' });

      // Late, or when nothing listens over an answer: nothing changes.
      expect(
        voiceStep(run(monitoring).state, { type: 'monitorFailed', epoch: 0 }, CONFIG).effects,
      ).toEqual([]);
      const none = run([...speaking, lost]);
      expect(voiceStep(none.state, { type: 'monitorFailed', epoch: 1 }, CONFIG).state).toBe(
        none.state,
      );
    });

    it('is allowed only to a conversation that was not listening for want of that: not a request, not one that used its arm, not a late word', () => {
      const oneShot = run([{ type: 'activate', mode: 'one-shot', now: 0 }]);
      expect(voiceStep(oneShot.state, { type: 'bargeAllowed', epoch: 1 }, CONFIG).state).toBe(
        oneShot.state,
      );
      expect(voiceStep(idleVoice(), { type: 'bargeAllowed', epoch: 0 }, CONFIG).state).toEqual(
        idleVoice(),
      );

      const cut = run([...monitoring, { type: 'barge', epoch: 1, now: 150 }]);
      expect(cut.state.barge).toBe('cut');
      expect(voiceStep(cut.state, { type: 'bargeAllowed', epoch: 2 }, CONFIG).state).toBe(
        cut.state,
      );

      const none = run([...speaking, lost]);
      expect(voiceStep(none.state, { type: 'bargeAllowed', epoch: 0 }, CONFIG).state).toBe(
        none.state,
      );
      const armed = run(speaking);
      expect(voiceStep(armed.state, { type: 'bargeAllowed', epoch: 1 }, CONFIG).state).toBe(
        armed.state,
      );
    });
  });
});

/** What the runner is, for the walk: it opens, closes, speaks and submits as the machine says, and nothing else. */
class World {
  state = idleVoice();
  now = 0;
  /** The epochs of the microphones that are being asked for. */
  pending: number[] = [];
  /** The microphones that are open, with the epoch that each was asked for. */
  open: number[] = [];
  /** The speech that is played, by the epoch of its answer. */
  speaking: number | null = null;
  /** Whether a recognizer is reading the words of a capture that is over. */
  reading = false;
  readonly submits: Array<{ epoch: number; text: string; gated: boolean }> = [];
  readonly opens: number[] = [];
  readonly seen = {
    listening: 0,
    recognizing: 0,
    answering: 0,
    speaking: 0,
    conversation: 0,
    gated: 0,
    lateMics: 0,
    staleIgnored: 0,
    capped: 0,
    ended: 0,
    monitoring: 0,
    barged: 0,
    awayKept: 0,
    rearmed: 0,
    failedMonitors: 0,
  };
  /** The end that each conversation was given when it began. */
  private cap: number | null = null;
  private oneShotOpens = 0;

  constructor(readonly config: VoiceConfig) {}

  send(event: VoiceEvent): VoiceStep {
    const before = this.state;
    const step = voiceStep(before, event, this.config);
    this.state = step.state;
    this.carryOut(event, step.effects);
    // A recognizer reads the words of a capture that is over until it answers, or is given up.
    if (step.state.turn === 'recognizing') this.reading = true;
    else if (event.type === 'heard') this.reading = false;
    this.check(before, event, step);
    return step;
  }

  private carryOut(event: VoiceEvent, effects: readonly VoiceEffect[]): void {
    // The microphone that this very event brought is the one that `releaseLateMic` lets go of.
    const arrived = event.type === 'micOpened' ? event.epoch : null;
    if (arrived !== null) this.open.push(arrived);
    for (const effect of effects) {
      switch (effect.type) {
        case 'openMic':
        case 'openMonitor':
          this.pending.push(effect.epoch);
          this.opens.push(effect.epoch);
          break;
        case 'listenOnMonitor':
          // The microphone that listened over the answer is the one that listens now: nothing is opened or closed.
          break;
        case 'closeMic':
          this.open = [];
          break;
        case 'releaseLateMic':
          this.open.pop();
          this.seen.lateMics += 1;
          break;
        case 'submit':
          this.submits.push({ epoch: effect.epoch, text: effect.text, gated: this.state.gated });
          break;
        case 'speak':
          this.speaking = effect.epoch;
          break;
        case 'stopSpeaking':
          this.speaking = null;
          break;
        case 'cancelRecognition':
          this.reading = false;
          break;
        case 'notice':
          break;
      }
    }
  }

  private check(before: VoiceState, event: VoiceEvent, step: VoiceStep): void {
    const { state, effects } = step;
    const at = `after ${JSON.stringify(event)} from ${JSON.stringify(before)}: ${JSON.stringify(effects)}`;
    const fail = (what: string): never => {
      throw new Error(`${what}, ${at}, now ${JSON.stringify(state)}`);
    };

    if (state.epoch < before.epoch) fail('the epoch went back');
    if (event.type === 'stop') {
      if (state.epoch <= before.epoch) fail('a stop did not move the epoch');
      if (state.mode !== 'idle') fail('a stop left a mode');
      if (this.open.length > 0 || this.speaking !== null)
        fail('a stop left the microphone or the speech on');
    }
    if (event.type === 'away') {
      if (before.mode === 'one-shot' && before.turn === 'answering') {
        // The request was sent: its answer is not taken back by a click away.
        if (state !== before) fail('a click away took back the answer to a request that was sent');
        this.seen.awayKept += 1;
      } else {
        if (state.epoch <= before.epoch) fail('a click away that is a stop did not move the epoch');
        if (state.mode !== 'idle') fail('a click away left a mode');
        if (this.open.length > 0 || this.speaking !== null)
          fail('a click away left the microphone or the speech on');
      }
    }
    if (event.type === 'bargeAllowed') {
      if (
        before.mode === 'conversation' &&
        before.barge === 'off' &&
        event.epoch === before.epoch
      ) {
        if (state.barge !== 'armed')
          fail('a conversation that was not listening over was not armed');
        this.seen.rearmed += 1;
      } else if (state !== before) {
        fail('a word that listening over is allowed changed more than the arm of a conversation');
      }
    }
    if (event.type === 'monitorFailed') {
      const waiting =
        event.epoch === before.epoch && before.turn === 'speaking' && before.capture !== 'closed';
      if (waiting) {
        if (state.barge !== 'failed')
          fail('a microphone that failed did not end the listening over');
        this.seen.failedMonitors += 1;
      } else if (state !== before) {
        fail('a word of a microphone that failed, when none was asked for, changed the state');
      }
    }
    // A microphone that failed is not undone by anything that is said in the conversation: only its end ends that.
    if (
      before.barge === 'failed' &&
      before.mode === 'conversation' &&
      state.mode === 'conversation'
    ) {
      if (state.barge !== 'failed')
        fail('a conversation whose microphone for a voice over it failed was armed again');
    }
    if (state.mode === 'idle') {
      if (state.capture !== 'closed' || state.turn !== 'none')
        fail('nothing is going on, but a capture or a turn is');
      if (state.followUpUntil !== null || state.endsAt !== null)
        fail('nothing is going on, but a time is kept');
    }
    if (state.gated && state.mode !== 'idle')
      fail('a Guardian question is open and voice is going on');
    if (state.gated && (this.open.length > 0 || this.speaking !== null)) {
      fail('a Guardian question is open and the microphone or the speech is on');
    }
    // The words that nobody waits for any more are not read on.
    if (this.reading && state.turn !== 'recognizing')
      fail('a recognizer is still reading words that nobody waits for');
    // The microphone that is open is the one that is listened to, and none else.
    if (
      this.open.length !== (state.capture === 'listening' || state.capture === 'monitoring' ? 1 : 0)
    )
      fail('the microphones that are open are not those of the state');
    // A voice over an answer is for a conversation that was begun for it, and the microphone that listens for it is open only
    // while the answer is said.
    if (state.barge !== 'off' && state.mode !== 'conversation')
      fail('a voice over an answer is allowed outside a conversation');
    if (state.capture === 'monitoring' && (state.turn !== 'speaking' || state.barge !== 'armed'))
      fail('a microphone listens over an answer that is not said, or that may not be cut');
    if (state.turn === 'speaking' && state.capture === 'listening')
      fail('a capture for a request listens while an answer is said');
    // The speech that is played is the one of the turn that speaks, in its epoch.
    if ((this.speaking !== null) !== (state.turn === 'speaking'))
      fail('the speech and the turn do not agree');
    if (this.speaking !== null && this.speaking !== state.epoch)
      fail('the speech is of another epoch');
    if (state.followUpUntil !== null && state.capture === 'closed')
      fail('a wait is kept for a microphone that is closed');
    if (
      state.followUpUntil !== null &&
      state.endsAt !== null &&
      state.followUpUntil > state.endsAt
    ) {
      fail('a wait goes past the end of the conversation');
    }

    for (const effect of effects) {
      if (effect.type === 'submit') {
        if (effect.epoch !== state.epoch) fail('a submit of another epoch');
        if (effect.text !== effect.text.trim() || effect.text === '')
          fail('a submit of words that are empty or not trimmed');
        if (state.gated) fail('a submit while a Guardian question is open');
        if (this.submits.filter((submit) => submit.epoch === effect.epoch).length > 1)
          fail('two submits for one capture');
      }
      if (effect.type === 'speak' && effect.epoch !== state.epoch)
        fail('a speech of another epoch');
      if (effect.type === 'openMonitor') {
        if (
          effect.epoch !== state.epoch ||
          state.capture !== 'opening' ||
          state.turn !== 'speaking'
        )
          fail('a microphone for a voice over an answer asked for when no answer is said');
        if (state.mode !== 'conversation' || state.barge !== 'armed')
          fail('a microphone for a voice over an answer asked for without the arm');
        if (state.endsAt === null || this.now >= state.endsAt)
          fail(
            'a microphone for a voice over an answer asked for after the end of the conversation',
          );
      }
      if (effect.type === 'listenOnMonitor') {
        if (effect.epoch !== state.epoch || state.capture !== 'listening')
          fail('the microphone that listened over an answer goes on as a capture that is not one');
        if (this.open.length !== 1)
          fail('a voice over an answer goes on with no microphone, or two');
        if (!effects.some((other) => other.type === 'stopSpeaking'))
          fail('a voice over an answer did not cut it');
      }
      if (effect.type === 'openMic') {
        if (effect.epoch !== state.epoch || state.capture !== 'opening')
          fail('a microphone asked for without a capture that opens');
        if (state.mode === 'conversation' && (state.endsAt === null || this.now >= state.endsAt)) {
          fail('the microphone of a conversation was asked for after its end');
        }
      }
    }

    // A conversation keeps the end that it was given when it began.
    if (
      event.type === 'activate' &&
      before.mode !== 'conversation' &&
      state.mode === 'conversation'
    ) {
      this.cap = state.endsAt;
      if (state.endsAt !== event.now + this.config.conversationMs)
        fail('a conversation was given another end');
    }
    if (state.mode === 'conversation' && state.endsAt !== this.cap)
      fail('the end of the conversation moved');
    if (state.mode === 'one-shot') {
      // A request by voice opens the microphone once; asked again while it is answered it is a request of its own.
      if (event.type === 'activate' && (before.mode === 'idle' || before.turn !== 'none'))
        this.oneShotOpens = 0;
      this.oneShotOpens += effects.filter((effect) => effect.type === 'openMic').length;
      if (this.oneShotOpens > 1) fail('a request by voice opened the microphone twice');
    }
    if (
      event.type === 'tick' &&
      state.mode === 'conversation' &&
      state.endsAt !== null &&
      event.now >= state.endsAt &&
      state.capture !== 'closed'
    ) {
      fail('the microphone stayed open past the end of the conversation');
    }

    // What came for an epoch that is over changes nothing.
    const stale = 'epoch' in event && event.epoch !== before.epoch;
    if (stale) {
      if (state !== before) fail('an event of an epoch that is over changed the state');
      const allowed = event.type === 'micOpened' ? ['releaseLateMic'] : [];
      if (effects.some((effect) => !allowed.includes(effect.type)))
        fail('an event of an epoch that is over did something');
      this.seen.staleIgnored += 1;
    }

    if (state.capture === 'monitoring') this.seen.monitoring += 1;
    if (event.type === 'barge' && state.barge === 'cut' && before.barge === 'armed')
      this.seen.barged += 1;
    if (state.capture === 'listening') this.seen.listening += 1;
    if (state.turn === 'recognizing') this.seen.recognizing += 1;
    if (state.turn === 'answering') this.seen.answering += 1;
    if (state.turn === 'speaking') this.seen.speaking += 1;
    if (state.mode === 'conversation') this.seen.conversation += 1;
    if (state.gated) this.seen.gated += 1;
    if (before.mode !== 'idle' && state.mode === 'idle') this.seen.ended += 1;
    if (event.type === 'tick' && before.capture !== 'closed' && state.capture === 'closed')
      this.seen.capped += 1;
  }
}

const TEXTS = ['open notepad', '  hello  ', '', ' \n ', 'yes, allow it', 'what time is it', 'stop'];

/** An event that the runner could send in this state, or one that is late or wrong: the epoch is the current one, or an old one. */
function nextEvent(world: World, random: Random): VoiceEvent {
  const { state } = world;
  const epoch = random.chance(0.8) ? state.epoch : random.int(0, state.epoch + 1);
  const natural = random.chance(0.65);
  if (natural) {
    if (state.capture === 'opening') {
      const asked = world.pending.length > 0 ? random.pick(world.pending) : state.epoch;
      return random.chance(0.85)
        ? { type: 'micOpened', epoch: asked }
        : { type: 'micFailed', epoch: asked };
    }
    if (state.capture === 'listening') {
      return random.chance(0.4)
        ? { type: 'speechStarted', epoch }
        : { type: 'captureEnded', epoch, hadSpeech: random.chance(0.8) };
    }
    if (state.turn === 'recognizing') return { type: 'heard', epoch, text: random.pick(TEXTS) };
    if (state.turn === 'answering')
      return { type: 'answered', epoch, spoken: random.chance(0.6), now: world.now };
    if (state.turn === 'speaking') {
      // A microphone that listens over the answer hears a voice now and then: that cuts the answer.
      if (state.capture === 'monitoring' && random.chance(0.3))
        return { type: 'barge', epoch, now: world.now };
      return { type: 'spoken', epoch, now: world.now };
    }
    if (state.mode === 'idle') {
      return {
        type: 'activate',
        mode: random.chance(0.5) ? 'conversation' : 'one-shot',
        now: world.now,
        barge: random.chance(0.7),
      };
    }
  }
  switch (random.int(0, 16)) {
    case 0:
      return {
        type: 'activate',
        mode: random.chance(0.5) ? 'conversation' : 'one-shot',
        now: world.now,
        barge: random.chance(0.7),
      };
    case 1:
      return {
        type: 'micOpened',
        epoch: world.pending.length > 0 && random.chance(0.8) ? random.pick(world.pending) : epoch,
      };
    case 2:
      return {
        type: 'micFailed',
        epoch: world.pending.length > 0 && random.chance(0.8) ? random.pick(world.pending) : epoch,
      };
    case 3:
      return { type: 'speechStarted', epoch };
    case 4:
      return { type: 'captureEnded', epoch, hadSpeech: random.chance(0.5) };
    case 5:
      return { type: 'heard', epoch, text: random.pick(TEXTS) };
    case 6:
      return { type: 'answered', epoch, spoken: random.chance(0.5), now: world.now };
    case 7:
      return { type: 'spoken', epoch, now: world.now };
    case 8:
      return { type: 'gate', open: random.chance(0.5) };
    case 9:
      return { type: 'stop' };
    case 10:
      return { type: 'barge', epoch, now: world.now };
    case 11:
      return { type: 'monitorLost', epoch };
    case 12:
      return { type: 'away' };
    case 13:
      return { type: 'bargeAllowed', epoch };
    case 14:
      return { type: 'monitorFailed', epoch };
    default:
      return { type: 'tick', now: world.now };
  }
}

/** One walk of `steps` events with the time moving on between them: slowly, or in jumps that pass a conversation by. */
function walk(random: Random, steps: number): World {
  const world = new World(CONFIG);
  for (let step = 0; step < steps; step += 1) {
    world.now += random.chance(0.9) ? random.int(0, 2_000) : random.int(5_000, 90_000);
    const event = nextEvent(world, random);
    // A microphone that arrives is no longer on its way.
    if (event.type === 'micOpened' || event.type === 'micFailed') {
      const index = world.pending.indexOf(event.epoch);
      if (index >= 0) world.pending.splice(index, 1);
    }
    // A speech that ends is no longer played.
    if (event.type === 'spoken' && world.speaking === event.epoch) world.speaking = null;
    world.send(event);
  }
  return world;
}

describe('every walk through the machine', () => {
  property(
    'keeps what must always hold: one microphone for one capture, nothing heard after a stop or during a Guardian question, one submit for one capture, a conversation that ends when it was meant to',
    (random) => {
      walk(random, 120);
    },
    { runs: 300 },
  );

  it('reaches every part of the machine, so that what it checks is checked on something', () => {
    const total = {
      listening: 0,
      recognizing: 0,
      answering: 0,
      speaking: 0,
      conversation: 0,
      gated: 0,
      lateMics: 0,
      staleIgnored: 0,
      capped: 0,
      ended: 0,
      monitoring: 0,
      barged: 0,
      awayKept: 0,
      rearmed: 0,
      failedMonitors: 0,
    };
    for (let seed = 1; seed <= 200; seed += 1) {
      const world = walk(new Random(seed), 120);
      for (const key of Object.keys(total) as Array<keyof typeof total>)
        total[key] += world.seen[key];
    }
    for (const [part, count] of Object.entries(total))
      expect([part, count > 0]).toEqual([part, true]);
  });
});
