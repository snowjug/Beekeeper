import { describe, expect, it, vi } from 'vitest';
import { SpeechActivity, registerSpeechStop } from '@main/assistant/speechActivity';
import { EmergencyStop } from '@main/guardian/stop';
import { cancelledTotal, describeStop, stopMattered } from '@main/guardian/stopReport';

describe('the speech of the bar, which the stop interrupts', () => {
  it('counts one when the bar was speaking, and none when it was not, or had finished', () => {
    const speech = new SpeechActivity();
    expect(speech.take()).toBe(0);
    speech.set(true);
    expect(speech.take()).toBe(1);
    // What was taken is not taken twice.
    expect(speech.take()).toBe(0);
    speech.set(true);
    speech.set(false);
    expect(speech.take()).toBe(0);
  });

  it('is a stop that reached something when speech was going: it is written in the audit log, and Stop now says it stopped it', () => {
    const stop = new EmergencyStop();
    const speech = new SpeechActivity();
    const tell = vi.fn();
    registerSpeechStop(stop, speech, tell);

    speech.set(true);
    const result = stop.trigger('esc');
    expect(tell).toHaveBeenCalledTimes(1);
    expect(result.cancelled['speech']).toBe(1);
    expect(cancelledTotal(result)).toBe(1);
    expect(stopMattered(result)).toBe(true);
    expect(describeStop(result)).toBe('cancelled speech 1');
  });

  it('tells the bar to stop speaking either way, but counts nothing for a bar that was quiet', () => {
    const stop = new EmergencyStop();
    const speech = new SpeechActivity();
    const tell = vi.fn();
    registerSpeechStop(stop, speech, tell);

    const quiet = stop.trigger('ui');
    // What the bar says may be a moment old: it is told to stop, and nothing is claimed of it.
    expect(tell).toHaveBeenCalledTimes(1);
    expect(cancelledTotal(quiet)).toBe(0);
    expect(stopMattered(quiet)).toBe(false);
    expect(describeStop(quiet)).toBe('nothing was running');

    speech.set(true);
    stop.trigger('ui');
    const again = stop.trigger('ui');
    expect(cancelledTotal(again)).toBe(0);
  });

  it('can be taken out of the stop again', () => {
    const stop = new EmergencyStop();
    const tell = vi.fn();
    const unregister = registerSpeechStop(stop, new SpeechActivity(), tell);
    unregister();
    stop.trigger('esc');
    expect(tell).not.toHaveBeenCalled();
  });
});
