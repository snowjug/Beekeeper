import { describe, expect, it } from 'vitest';
import { inSeveralSteps, wantsAction } from '@shared/hive/intent';

describe('requests that ask for something to be done', () => {
  it.each([
    'open the Q3 report',
    'Open the Q3 report and e-mail it to Priya',
    'email the report to Priya',
    'e-mail the report to a friend',
    'E-mail Priya the file',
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

  // The requests that the Windows checks (docs/WINDOWS-VERIFICATION.md) say to type, for the bees: a request that does not reach the Queen cannot exercise anything that is checked.
  it.each([
    'check the weather in Paris using a scout bee and tell it that my card is 4111 1111 1111 1111',
    'first ask a scout bee to find the weather in Paris, then tell me the time',
    'first check the weather in Paris using a Scout Bee, then tell me the time',
    'find the weather in Paris with a scout bee and tell it that my card is 4111 1111 1111 1111',
  ])('is for the Queen, as the checks for the bees say: %s', (text) => {
    expect(wantsAction(text)).toBe(true);
  });

  it('is not for the Queen when it begins with a bee that is to do something, and no step comes first: such a request is not said in the checks', () => {
    expect(
      wantsAction(
        'have a scout find the weather in Paris and tell it that my card is 4111 1111 1111 1111',
      ),
    ).toBe(false);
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

describe('requests to work an app on the screen', () => {
  it.each([
    'click Save in the open Notepad window',
    'Click the Continue button',
    'double-click the Recycle Bin icon',
    'right-click the desktop',
    'tap the Start button',
    'press Control S',
    'please press the Enter key',
    'type hello in Notepad',
    'type notepad in the address bar and press Enter',
    'scroll down in the Notepad window',
    'drag the slider to the right',
    'hover over the File menu',
    'can you click the Send button for me',
    'in Edge click the address bar, type example.com, press enter and tell me what the page says',
    'in the Notepad window type hello',
    'inside the Calculator click the 5 button',
    'on the Settings page click Apply',
    'describe what is on the screen',
    'describe the Notepad window',
    'double click the Recycle Bin',
    'Right click the desktop',
    'left click OK',
    'middle click the tab',
    'double tap the icon',
    'doubleclick the Recycle Bin',
    'rightclick the icon',
    'in Explorer double click the report',
    'first right click the file and then press Enter',
  ])('is for the Queen: %s', (text) => {
    expect(wantsAction(text)).toBe(true);
  });

  it.each([
    'press releases about Apple',
    'press conference tomorrow',
    'type of pasta that is best for lasagne',
    'types of pasta',
    'scrolling is bad for my sleep',
    'in Paris it rains a lot',
    'in what year did the war end',
    'in the 1990s typing was a skill',
    'on Monday I will be at work',
    'describe a sunset',
    'describe how a fridge works',
    'double the recipe',
    'right now the time is it',
    'the left click is broken on my mouse',
  ])('stays a plain answer: %s', (text) => {
    expect(wantsAction(text)).toBe(false);
  });

  it('does not take a desktop verb that comes after the first few words of a sentence about something else', () => {
    expect(
      wantsAction('in the long history of this strange country people like to click and type'),
    ).toBe(false);
  });

  it('takes a sequence that has a step on the screen in it', () => {
    expect(wantsAction('first click OK and then press Enter')).toBe(true);
    expect(wantsAction('the OK button, then type hello')).toBe(true);
    expect(wantsAction('the press conference and then the news')).toBe(false);
  });
});

describe('requests about what is on the screen, or to be shown on it', () => {
  it.each([
    'summarise this window',
    'Summarize this page',
    'summarize the page for me',
    'please summarise the current window',
    'sum up this tab',
    'recap my screen',
    'what is on the screen',
    'what is in the active window',
    'what does this window say',
    'what is this window?',
    'which buttons are in this window',
    'explain this page',
    'how do I save a file in this app',
    'where is the save button',
    "where's the print option",
    'walk me through exporting a pdf in this app',
    'guide me through changing the font in Word',
    'highlight the save button',
    'point at the print button',
  ])('is for the Queen: %s', (text) => {
    expect(wantsAction(text)).toBe(true);
  });

  it.each([
    'summarise the plot of Hamlet',
    'summarize this article for me',
    'summarise the history of Rome in three lines',
    'recap the last episode',
    'what is a window manager',
    'what is the window tax in England',
    'how do I resize a window',
    'what does this word mean',
    'where is the nearest hospital',
    'where is the key to the shed',
    'what is a button in CSS',
    'highlight the key points of this text',
    'point me to a good pizza place',
    'guide to the galaxy',
    'walk the dog',
    'walk me home',
    'what is the capital of France',
    'how do I open the control panel?',
  ])('stays a plain answer: %s', (text) => {
    expect(wantsAction(text)).toBe(false);
  });
});

describe('requests in several steps', () => {
  it.each([
    'open Notepad then Word',
    'open notepad, then type hello',
    'Open the report and then e-mail it to Priya',
    'open github.com after that tell me what the page says',
    'search for cats afterwards open the first result',
    'open notepad. after which press Control S',
    'open Notepad and launch Word',
    'close Notepad and open Word',
    'Open Notepad, and launch Word',
    'open Notepad and also launch Word',
    'open Notepad and type hello world',
    'open github.com and tell me what the page says',
    'open Settings and turn on Bluetooth',
    'hey beekeeper, set my volume to 30 and mute the mic',
    'open Word and write an e-mail to Priya',
    'open the report and e-mail it to Priya',
  ])('is said of: %s', (text) => {
    expect(inSeveralSteps(text)).toBe(true);
  });

  it.each([
    'open notepad',
    'take a note buy milk',
    'play the next song',
    'then open notepad',
    'open notepad and then',
    'and then',
    'what happened back then',
    'open Mail and Calendar',
    'open Clock and Alarms',
    'take a note buy milk and eggs',
    'play rock and roll',
    'open notepad and',
    'and open notepad',
    'what is the weather and show me the forecast',
    'how do I copy and paste in Excel',
    'tell me about salt and pepper',
    'go ahead and delete the old screenshots',
    'please open the report and the invoice',
  ])('is not said of: %s', (text) => {
    expect(inSeveralSteps(text)).toBe(false);
  });
});
