import { describe, expect, it } from 'vitest';
import { stopCommand } from '@main/commands/assistant/stop';
import { createFakeServices, matchOf, runContext } from '../helpers';

describe('stop: phrases', () => {
  // The words that stop what Beekeeper does ("stop", "cancel"): they are an emergency stop in every sense.
  it.each([
    'stop',
    'Stop',
    'cancel',
    'stop talking',
    'stop listening',
    'stop speaking',
    'stop it',
    'stop that',
    'stop now',
    'cancel that',
    'cancel it',
    'Hey Beekeeper, stop please',
  ])('%s', (text) => {
    expect(matchOf(stopCommand, text)).toEqual({ slots: {}, score: 0.98 });
  });

  // The words that close the bar or quiet it. They stop everything that is under way, as they always did, and say so: what works in the background for the person's own purpose (focus mode keeping windows out of
  // the way) is not what they are said to.
  it.each([
    'never mind',
    'nevermind',
    'nvm',
    'forget it',
    'forget about it',
    'be quiet',
    'quiet',
    "that's all",
    'that will be all',
    "that's enough",
    'enough',
    'dismiss',
    'close',
    'close that',
    'hush',
    'Okay, never mind!',
  ])('%s', (text) => {
    expect(matchOf(stopCommand, text)).toEqual({ slots: { dismissal: true }, score: 0.98 });
  });

  it.each([
    'stop the timer',
    'cancel my timer',
    'cancel the reminder',
    'close notepad',
    'close the window',
    'stop the music',
    'stop playing',
    'stop recording',
    'stopwatch',
    'cancel all timers',
    'dismiss the notification',
    "that's all folks",
    'never mind the weather',
    'what time is it',
    '',
  ])('does not take over %j', (text) => {
    expect(matchOf(stopCommand, text)).toBeNull();
  });

  it('outranks a bare "close" for the close-app command', () => {
    expect(stopCommand.priority).toBeGreaterThan(0);
  });

  it('matches every example it advertises', () => {
    expect(stopCommand.examples.length).toBeGreaterThanOrEqual(3);
    for (const example of stopCommand.examples) {
      expect(matchOf(stopCommand, example), example).not.toBeNull();
    }
  });
});

describe('stop: answers', () => {
  it('silences speech, cancels pending work and closes the bar without a word', async () => {
    const services = createFakeServices();
    const result = await stopCommand.run({}, runContext({ services }));
    expect(services.ui.stopSpeaking).toHaveBeenCalledTimes(1);
    expect(services.ui.cancelPending).toHaveBeenCalledTimes(1);
    expect(services.ui.cancelPending).toHaveBeenCalledWith();
    expect(result).toEqual({ cards: [], closeNow: true });
  });

  it('says that it is a dismissal when the words only close the bar or quiet it, and does the same besides', async () => {
    const services = createFakeServices();
    const result = await stopCommand.run({ dismissal: true }, runContext({ services }));
    expect(services.ui.stopSpeaking).toHaveBeenCalledTimes(1);
    expect(services.ui.cancelPending).toHaveBeenCalledTimes(1);
    expect(services.ui.cancelPending).toHaveBeenCalledWith({ dismissal: true });
    expect(result).toEqual({ cards: [], closeNow: true });
  });
});
