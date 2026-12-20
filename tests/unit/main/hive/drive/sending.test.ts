import { describe, expect, it } from 'vitest';
import { CHAT_SERVICES, sendsByKeys, sendsByTyping } from '@main/hive/drive/sending';

const window = (app: string | null, title = 'Document') => ({ app, title });
const NOTEPAD = window('notepad', 'Untitled - Notepad');
const OUTLOOK = window('outlook', 'Untitled - Message (HTML)');
const TEAMS = window('ms-teams', 'Chat | Ana | Microsoft Teams');

describe('Ctrl+Enter', () => {
  it.each([[['ctrl', 'enter']], [['ctrl', 'shift', 'enter']]])(
    'is a send wherever it is pressed, as a program that sends with it cannot be told apart: %j',
    (keys) => {
      for (const where of [NOTEPAD, OUTLOOK, TEAMS, window(null, '')]) {
        expect(sendsByKeys(keys, where), where.title).toBe(true);
      }
    },
  );
});

describe('Alt+S and F9', () => {
  it.each([
    ['outlook', 'Inbox'],
    ['OUTLOOK.EXE', 'Message'],
    ['C:\\Program Files\\Mozilla Thunderbird\\thunderbird.exe', 'Write: Hello'],
    ['olk', 'New message'],
    ['chrome', 'Compose - me@example.com - Gmail'],
    ['msedge', 'Inbox (3) - Outlook'],
  ])('send in a window for mail: %s %s', (app, title) => {
    expect(sendsByKeys(['alt', 's'], window(app, title))).toBe(true);
    expect(sendsByKeys(['f9'], window(app, title))).toBe(true);
  });

  it('do not send in a window that is not for mail', () => {
    for (const where of [NOTEPAD, TEAMS, window('chrome', 'Weather - Google Search')]) {
      expect(sendsByKeys(['alt', 's'], where), where.title).toBe(false);
      expect(sendsByKeys(['f9'], where), where.title).toBe(false);
    }
  });

  it('are only the keys that send: Alt with another key, S with another modifier', () => {
    expect(sendsByKeys(['alt', 'f'], OUTLOOK)).toBe(false);
    expect(sendsByKeys(['ctrl', 's'], OUTLOOK)).toBe(false);
    expect(sendsByKeys(['alt', 'shift', 's'], OUTLOOK)).toBe(false);
  });
});

describe('Enter', () => {
  it.each([
    ['slack', 'general'],
    ['Teams.exe', 'Microsoft Teams'],
    ['Discord', 'Discord'],
    ['whatsapp', 'WhatsApp'],
    ['telegram', 'Telegram'],
    ['chrome', 'Slack | general | Acme'],
    ['msedge', 'WhatsApp Web'],
    ['firefox', 'Discord | #general'],
    ['notepad', 'chat log.txt'],
  ])('sends in a window for talking to people: %s %s', (app, title) => {
    expect(sendsByKeys(['enter'], window(app, title))).toBe(true);
  });

  it('is a new line, or a press of a button that is not told, anywhere else: it does not send', () => {
    for (const where of [
      NOTEPAD,
      OUTLOOK,
      window('chrome', 'Weather'),
      window('code', 'index.ts'),
    ]) {
      expect(sendsByKeys(['enter'], where), where.title).toBe(false);
    }
    // Shift+Enter makes a new line in a chat, and is not a send.
    expect(sendsByKeys(['shift', 'enter'], TEAMS)).toBe(false);
    expect(sendsByKeys(['alt', 'enter'], TEAMS)).toBe(false);
  });

  it('is told by the title as a person reads it: a hidden character, a full-width letter or an accent does not hide a chat', () => {
    expect(sendsByKeys(['enter'], window('chrome', 'Sl\u200back | general'))).toBe(true);
    expect(sendsByKeys(['enter'], window('chrome', '\uff33lack | general'))).toBe(true);
    expect(sendsByKeys(['enter'], window('chrome', 'Sl\u00e1ck | general'))).toBe(true);
    expect(sendsByKeys(['enter'], window('chrome', 'Slack\u0301 | general'))).toBe(true);
  });

  it('is told by the title of a window for mail as a person reads it too: an accent does not hide Gmail or Outlook', () => {
    expect(sendsByKeys(['alt', 's'], window('chrome', 'Gm\u00e1il - Google Chrome'))).toBe(true);
    expect(sendsByKeys(['f9'], window('msedge', 'Ou\u0301tlook'))).toBe(true);
    // The words of a title with no mail in it are no mail with an accent either.
    expect(sendsByKeys(['alt', 's'], window('chrome', 'Gr\u00e9at weather - Google Search'))).toBe(
      false,
    );
  });

  it('does not take a word for a part of another: a title without the words is no chat', () => {
    expect(sendsByKeys(['enter'], window('chrome', 'Chatham House report'))).toBe(false);
    expect(sendsByKeys(['enter'], window('chrome', 'Teamsters union'))).toBe(false);
  });

  it.each([
    ['chatgpt', 'ChatGPT'],
    ['copilot', 'Microsoft Copilot'],
    ['mattermost', 'Town Square - Mattermost'],
    ['webex', 'Webex Meetings'],
    ['wechat', 'WeChat Web'],
    ['viber', 'Viber for Web'],
    ['element', 'Element | #general'],
  ])('sends in a browser page of %s as it does in its own program: %s', (program, title) => {
    expect(sendsByKeys(['enter'], window(program, title))).toBe(true);
    expect(sendsByKeys(['enter'], window('chrome.exe', title))).toBe(true);
    expect(sendsByTyping('hello\n', window('msedge', title))).toBe(true);
  });

  it('is told for every program of a service by the words that its page is called, whatever program shows it', () => {
    for (const service of CHAT_SERVICES) {
      for (const program of service.programs) {
        expect(sendsByKeys(['enter'], window(program, 'x')), program).toBe(true);
      }
      for (const word of service.title) {
        expect(sendsByKeys(['enter'], window('firefox', `${word} - home`)), word).toBe(true);
      }
    }
  });
});

describe('the other keys', () => {
  it.each([['tab'], ['escape'], ['space'], ['a'], ['alt', 'f4'], ['delete'], ['ctrl', 'v']])(
    'do not send: %j',
    (...keys) => {
      for (const where of [NOTEPAD, OUTLOOK, TEAMS]) {
        expect(sendsByKeys(keys, where), where.title).toBe(false);
      }
    },
  );
});

describe('typed text', () => {
  it('sends when it has a line break in a window for talking to people, where Enter sends', () => {
    expect(sendsByTyping('hello\n', TEAMS)).toBe(true);
    expect(sendsByTyping('hello\r\nthere', TEAMS)).toBe(true);
  });

  it('does not when it has none, or when the window is not for talking to people', () => {
    expect(sendsByTyping('hello', TEAMS)).toBe(false);
    expect(sendsByTyping('hello\n', NOTEPAD)).toBe(false);
    expect(sendsByTyping('Dear Ana,\n\nThanks.\n', OUTLOOK)).toBe(false);
  });
});
