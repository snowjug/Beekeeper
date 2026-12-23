import { describe, expect, it } from 'vitest';
import { wantsAction } from '@shared/hive/intent';
import { allCommands } from '@main/commands';
import { createCommandEngine } from '@main/commands/engine';
import { parseContext } from '../../commands/helpers';

const engine = createCommandEngine({ modules: allCommands });

/**
 * The requests that the checks of docs/WINDOWS-VERIFICATION.md ask a person to type as tasks of the Queen. A request
 * only reaches her when no command claims it and it asks for something to be done: a check that cannot be done as it is
 * written is no check, so each of them is held to both.
 */
const TASKS = [
  'open the report, then e-mail it to Priya',
  'scroll down in the Notepad window',
  'press Control S',
  'press the Windows key',
  'press Alt F4',
  'press delete',
  'press Control Enter',
  'press Control V',
  'click the 5 button in the Calculator window',
  'click the Continue button',
  'click the Paste button',
  'type notepad in the address bar of the Explorer window and press Enter',
  'in Edge click the address bar, type example.com, press enter and tell me what the page says',
  'press Control Shift S and tell me which dialog is open',
  'click the empty part of the Notepad title bar',
  'click the File menu in Notepad',
  'type hello',
  'describe what is on the screen',
  'show me where the File menu is in Notepad',
  'click the empty part of the Notepad title bar and keep trying until something happens',
  'move the pointer to the Start button',
  'click in the Notepad window and type hello',
  'type hello in Notepad and save it as hello.txt on the Desktop',
  'look at the screen and tell me what is on each monitor',
  'show me how to save this document in Notepad',
  'click the Reveal button',
  'look at the screen and tell me what is open',
  'open github.com and then tell me what the page says',
  'open youtube and then tell me what the page says',
  'open alias.txt and then tell me what it says',
  'write an e-mail to Priya about the report',
  'email the report to a friend',
  'e-mail the report to a friend',
  'open command and then tell me what is open',
  'open notes helper and then tell me what is open',
  'open registry and then tell me what you see',
  'open device and then tell me what you see',
  'summarise this window',
  'summarise this page',
  'summarize this page',
  'which buttons are in this window',
  'where is the save button in this window',
  'walk me through saving a file in this app',
  'walk me through changing the font size in Notepad',
  'walk me through saving this file as a PDF',
  'highlight the Save button',
  // VI-12: the check of the program that was in front.
  'check which program I was just in and say it in one word, without looking at the screen',
] as const;

describe('the requests of the Windows checks that are tasks', () => {
  it.each(TASKS)('"%s" is claimed by no command', (phrase) => {
    expect(engine.parse(phrase, parseContext())?.command.id ?? null, phrase).toBeNull();
  });

  it.each(TASKS)('"%s" asks for something to be done, so the Queen takes it', (phrase) => {
    expect(wantsAction(phrase), phrase).toBe(true);
  });
});
