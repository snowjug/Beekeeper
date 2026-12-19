/**
 * Keys and typed text that send something. A press of Enter is only a key to the engine, and to Guardian a medium
 * step, yet in a chat window it sends the message, Ctrl+Enter sends mail in most programs that write it, and Alt+S
 * sends it in Outlook: what a key does depends on the window that has it. Beekeeper tells those from the program and the
 * title of the window, so that the step is the one that sends a message, which always asks.
 */
import { normalizeAppName } from '@shared/guardian/policy';
import { asRead } from '@shared/guardian/text';

export interface SendingWindow {
  app: string | null;
  title: string;
}

/** Programs whose job is to write and send mail: Alt+S and F9 send there. */
const MAIL_PROGRAMS: ReadonlySet<string> = new Set([
  'outlook',
  'olk',
  'hxoutlook',
  'hxmail',
  'thunderbird',
  'mailspring',
  'emclient',
  'postbox',
  'mailbird',
  'claws-mail',
  'mail',
]);

/** Programs whose job is to talk to people: Enter sends what was written. */
const CHAT_PROGRAMS: ReadonlySet<string> = new Set([
  'slack',
  'teams',
  'ms-teams',
  'msteams',
  'discord',
  'telegram',
  'whatsapp',
  'whatsapp.root',
  'signal',
  'skype',
  'lync',
  'zoom',
  'webex',
  'element',
  'mattermost',
  'wechat',
  'line',
  'viber',
  'messenger',
  'chatgpt',
  'copilot',
]);

/** The words of a title that say the window is for mail (a page of a mail service, a composer). */
const MAIL_TITLE =
  /(?:^|[^\p{L}])(?:e-?mail|mail|gmail|outlook|inbox|compose|new message)(?![\p{L}])/iu;
/** The words of a title that say the window is for talking to people. */
const CHAT_TITLE =
  /(?:^|[^\p{L}])(?:chat|conversation|slack|teams|discord|whatsapp|telegram|signal|messenger|skype|zoom)(?![\p{L}])/iu;

const programOf = (window: SendingWindow): string =>
  window.app === null ? '' : normalizeAppName(window.app);

const isMail = (window: SendingWindow): boolean =>
  MAIL_PROGRAMS.has(programOf(window)) || MAIL_TITLE.test(asRead(window.title));

const isChat = (window: SendingWindow): boolean =>
  CHAT_PROGRAMS.has(programOf(window)) || CHAT_TITLE.test(asRead(window.title));

/**
 * Whether pressing these keys sends a message. Ctrl+Enter does in every program that sends with it (mail, chat, the
 * comment of a web page), so it is taken for a send wherever it is pressed; where it is no send (a page break) it only
 * costs a question. Enter alone sends in a window for talking to people (in one for mail it is a new line), and Alt+S
 * and F9 send in one for mail.
 */
export function sendsByKeys(keys: readonly string[], window: SendingWindow): boolean {
  const set = new Set(keys);
  if (set.has('enter') && set.has('ctrl')) return true;
  if (keys.length === 1 && keys[0] === 'enter') return isChat(window);
  if (keys.length === 2 && set.has('alt') && set.has('s')) return isMail(window);
  if (keys.length === 1 && keys[0] === 'f9') return isMail(window);
  return false;
}

/** Whether typing this text sends a message: a line break is an Enter, in a window where Enter sends. */
export function sendsByTyping(text: string, window: SendingWindow): boolean {
  return /[\r\n]/.test(text) && isChat(window);
}
