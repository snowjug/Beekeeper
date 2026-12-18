import { describe, expect, it } from 'vitest';
import { wantsAction } from '@shared/hive/intent';

describe('requests that ask for something to be done', () => {
  it.each([
    'open the Q3 report',
    'Open the Q3 report and e-mail it to Priya',
    'email the report to Priya',
    'find my tax documents',
    'send Priya the invoice',
    'please open my notes folder',
    'can you find the report for last quarter?',
    'Could you please email Sam the file',
    'hey beekeeper, set my volume to 30 and mute the mic',
    "I'd like you to open the report",
    'I want you to find the contract',
    'go ahead and delete the old screenshots',
    'write an email to Priya about the delay',
    'draft a message to my landlord',
    'create a note about the meeting',
    'make a reminder for Friday',
    'remind me to call Sam when I get home',
    'turn off the lights in the report',
    'first look at the files in Documents, then tell me which is the newest and open it',
    'copy the address from the invoice and then paste it into a note',
    'organize my downloads folder',
    'tell Priya I will be late',
  ])('is for the Queen: %s', (text) => {
    expect(wantsAction(text)).toBe(true);
  });

  it.each([
    'what is the capital of France',
    "what's the difference between a virus and a worm?",
    'who wrote Pride and Prejudice',
    'why is the sky blue',
    'how do I open the control panel?',
    'how can I find my files and then open them quicker',
    'explain how a heat pump works and then how a fridge works',
    'tell me a joke',
    'translate good morning into French',
    'is it going to rain tomorrow',
    'define serendipity',
    'write me a poem about spring',
    'make me laugh',
    'create a story about a dragon',
    'thanks',
    'hello there',
    'I am tired',
    'the report is on my desk',
    '',
    '   ',
    '???',
  ])('stays a plain answer: %j', (text) => {
    expect(wantsAction(text)).toBe(false);
  });

  it('does not take a verb in the middle of a sentence as a request, without a sequence', () => {
    expect(wantsAction('the best way to open a jar')).toBe(false);
    expect(wantsAction('my dog likes to play in the park')).toBe(false);
  });

  it('reads a request in capitals, with punctuation, and with curly quotes', () => {
    expect(wantsAction('OPEN THE REPORT!')).toBe(true);
    expect(wantsAction('“Open” the report, then E-MAIL it.')).toBe(true);
    expect(wantsAction('Beekeeper: open the report')).toBe(true);
  });

  it('does not take "draft" or "write" alone, or a thing that is only the subject, for a request', () => {
    expect(wantsAction('draft me a speech')).toBe(false);
    expect(wantsAction('write a draft')).toBe(false);
  });
});
