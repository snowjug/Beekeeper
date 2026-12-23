/**
 * The words of focus mode (TO-16): "focus for 25 minutes", "start focus mode", "do not disturb for an hour", "extend focus by 10 minutes", "how long is left in focus mode", "end focus". They are narrow on purpose: "focus
 * on notepad", "focus the window" and "bring chrome into focus" are about something else, and so is a time that is no time.
 */
import { describe, expect, it } from 'vitest';
import { parseFocus } from '@main/commands/tools/focusWords';
import { normalizeInput } from '@shared/assistant/normalize';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('words that start focus', () => {
  it.each([
    ['focus for 25 minutes', { action: 'start', durationMs: 25 * MINUTE }],
    ['focus for an hour', { action: 'start', durationMs: HOUR }],
    ['focus for half an hour', { action: 'start', durationMs: 30 * MINUTE }],
    ['focus for 1 hour and 30 minutes', { action: 'start', durationMs: 90 * MINUTE }],
    ['start focus mode', { action: 'start' }],
    ['start focus mode for 45 minutes', { action: 'start', durationMs: 45 * MINUTE }],
    ['turn on focus mode', { action: 'start' }],
    ['enable focus mode for two hours', { action: 'start', durationMs: 2 * HOUR }],
    ['focus mode on', { action: 'start' }],
    ['focus mode', { action: 'start' }],
    ['focus mode for 20 minutes', { action: 'start', durationMs: 20 * MINUTE }],
    ['go into focus mode', { action: 'start' }],
    ['begin a focus session', { action: 'start' }],
    ['start a focus session for 50 minutes', { action: 'start', durationMs: 50 * MINUTE }],
    ['start a 25 minute focus session', { action: 'start', durationMs: 25 * MINUTE }],
    ['start a 25-minute focus session', { action: 'start', durationMs: 25 * MINUTE }],
    ['start my focus time for 40 minutes', { action: 'start', durationMs: 40 * MINUTE }],
    ['do not disturb for an hour', { action: 'start', durationMs: HOUR, doNotDisturb: true }],
    [
      'do not disturb me for 30 minutes',
      { action: 'start', durationMs: 30 * MINUTE, doNotDisturb: true },
    ],
    [
      "don't disturb me for 30 minutes",
      { action: 'start', durationMs: 30 * MINUTE, doNotDisturb: true },
    ],
    ['turn on do not disturb', { action: 'start', doNotDisturb: true }],
    [
      'enable do not disturb for 2 hours',
      { action: 'start', durationMs: 2 * HOUR, doNotDisturb: true },
    ],
  ])('"%s"', (words, expected) => {
    expect(parseFocus(words)).toEqual(expected);
  });
});

describe('words that end focus, or ask about it, or put it off', () => {
  it.each([
    ['end focus', { action: 'end' }],
    ['end focus mode', { action: 'end' }],
    ['stop focus', { action: 'end' }],
    ['stop focus mode', { action: 'end' }],
    ['turn off focus mode', { action: 'end' }],
    ['switch off my focus session', { action: 'end' }],
    ['leave focus mode', { action: 'end' }],
    ['cancel the focus session', { action: 'end' }],
    ['focus mode off', { action: 'end' }],
    ["i'm done focusing", { action: 'end' }],
    ['i am done with focus mode', { action: 'end' }],
    ['turn off do not disturb', { action: 'end', doNotDisturb: true }],
    ['stop do not disturb', { action: 'end', doNotDisturb: true }],
    ['how long is left in focus mode', { action: 'status' }],
    ['how long is left in my focus session', { action: 'status' }],
    ['how much time is left of my focus', { action: 'status' }],
    ['how much focus time is left', { action: 'status' }],
    ['is focus mode on', { action: 'status' }],
    ['am i in focus mode', { action: 'status' }],
    ['focus status', { action: 'status' }],
    ['extend focus by 10 minutes', { action: 'extend', durationMs: 10 * MINUTE }],
    ['extend focus for 10 minutes', { action: 'extend', durationMs: 10 * MINUTE }],
    ['extend focus with 10 minutes', { action: 'extend', durationMs: 10 * MINUTE }],
    ['prolong my focus by 20 minutes', { action: 'extend', durationMs: 20 * MINUTE }],
    ['lengthen focus mode by an hour', { action: 'extend', durationMs: 60 * MINUTE }],
    ['extend my focus session by half an hour', { action: 'extend', durationMs: 30 * MINUTE }],
    ['add 15 minutes to focus mode', { action: 'extend', durationMs: 15 * MINUTE }],
    ['add 5 minutes to my focus', { action: 'extend', durationMs: 5 * MINUTE }],
  ])('"%s"', (words, expected) => {
    expect(parseFocus(words)).toEqual(expected);
  });
});

describe('words that are about something else', () => {
  it.each([
    'focus',
    'focus on notepad',
    'focus the window',
    'focus notepad',
    'bring chrome into focus',
    'focus for chrome',
    'focus for a while',
    'focus for 25',
    'start focus',
    'open focus',
    'set focus',
    'start a timer for 25 minutes',
    'set a timer for 25 minutes',
    'stop',
    'stop the music',
    'stop the timer',
    'end task',
    'how long is left',
    'how long is the timer',
    'how much time is left on my timer',
    'what is the focus of this document',
    'do not disturb the cat',
    'do not disturb',
    'turn on the focus assist',
    'extend the timer by 10 minutes',
    'add 10 minutes to the timer',
    'add 10 minutes',
    'focus mode is great',
    'is the camera in focus',
    '25 minute focus session',
    'a 25 minute focus session',
  ])('"%s"', (words) => {
    expect(parseFocus(words)).toBeNull();
  });

  it('takes no time that is no time, and none that cannot be a time of focus is made into a start', () => {
    expect(parseFocus('focus for chrome')).toBeNull();
    expect(parseFocus('extend focus by a bit')).toBeNull();
    expect(parseFocus('do not disturb for lunch')).toBeNull();
  });

  it.each([
    'focus for -25 minutes',
    'extend focus by -10 minutes',
    'start focus mode for -5 minutes',
    'start a -25 minute focus session',
    'do not disturb for -1 hour',
    'focus for - 25 minutes',
    'focus for about -25 minutes',
    'focus for \u221225 minutes',
    'focus for \u201325 minutes',
    'focus for \u201425 minutes',
    'add -10 minutes to focus',
    'focus for 25 - 30 minutes',
  ])('does not turn a time with a sign in front of it into the time without it: "%s"', (words) => {
    expect(parseFocus(words)).toBeNull();
  });

  it('still reads a hyphen between a number and its unit as a space, as in "25-minute", and in "twenty-five minutes"', () => {
    expect(parseFocus('start a 25-minute focus session')).toEqual({
      action: 'start',
      durationMs: 25 * MINUTE,
    });
    expect(parseFocus('extend focus by 10-minutes')).toEqual({
      action: 'extend',
      durationMs: 10 * MINUTE,
    });
    expect(parseFocus('focus for twenty-five minutes')).toEqual({
      action: 'start',
      durationMs: 25 * MINUTE,
    });
    expect(parseFocus('focus for a half-hour')).toEqual({
      action: 'start',
      durationMs: 30 * MINUTE,
    });
    expect(parseFocus('focus for .5 hours')).toEqual({
      action: 'start',
      durationMs: 30 * MINUTE,
    });
  });

  // c-adv F5, c-cor F3: a sign in front of a fraction, of a number in brackets or of a number in words was taken out, and the time was read without it.
  it.each([
    'focus for -.5 hours',
    'extend focus by -.5 hours',
    'start a -.5 hour focus session',
    'focus for (-25) minutes',
    'do not disturb for (-1) hour',
    'focus for -half an hour',
    'focus for -twenty-five minutes',
    'focus for (\u221225) minutes',
    // A hyphen in front of a number joins nothing, whatever is before it: the dash of "1 hour-30" may as well be a minus.
    'focus for 1 hour-30 minutes',
  ])('takes "%s" for no time, as the bar hears it', (words) => {
    expect(parseFocus(normalizeInput(words).text)).toBeNull();
  });
});
