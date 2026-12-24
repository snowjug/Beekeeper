/**
 * The words that go to a language model before the user's question: who Beekeeper is, how it should sound (a
 * personality) and what the user always wants it to know or do (standing instructions). Pure.
 *
 * The standing instructions are the user's own text: they come last, labelled as theirs. They shape answers, they
 * are not a way to give a model more power. What Beekeeper may do on the PC is decided by the Guardian, in code,
 * and never by anything written in a prompt.
 */
import { DEFAULT_PERSONALITY, MAX_INSTRUCTIONS, type Personality } from '@shared/ai/style';
import type { ConversationTurn } from '@shared/cards';
import { keepsSaid } from '../commands/lib/thisPc';
import type { ChatMessage } from './chat';

export interface PromptStyle {
  personality: Personality;
  instructions: string;
}

export const DEFAULT_STYLE: PromptStyle = { personality: DEFAULT_PERSONALITY, instructions: '' };

const BASE_PROMPT =
  'You are Beekeeper, a concise voice-first desktop assistant for Windows. Answer in one short ' +
  'sentence unless the user asks for more. Use light Markdown only when it helps. The reply may ' +
  'be read aloud, so avoid long URLs and avoid code unless asked.';

const VISION_PROMPT =
  'You are the visual search of Beekeeper. The user circled part of their screen. Say what it shows, ' +
  'answer their question if they asked one, and quote exact text when that is useful. Answer in one ' +
  'or two short sentences.';

/** "Balanced" adds nothing: it is the way Beekeeper has always answered. */
const PERSONALITY_PROMPTS: Readonly<Record<Personality, string>> = {
  balanced: '',
  brief: 'Style: keep every answer to one or two short sentences, unless the user asks for more.',
  friendly: 'Style: be warm and conversational, like a helpful friend, and still keep it short.',
  formal:
    'Style: use a polite, professional tone and complete sentences, with no slang and no emoji.',
  teacher:
    'Style: explain step by step in plain language, as to a curious beginner, with one example when it helps. You may use a little more space than usual.',
};

const DEFAULT_QUESTION = 'What is this? Explain what is shown and read out any important text.';
const MAX_CONTEXT_TURNS = 4;

function isAllowedCharacter(character: string): boolean {
  const code = character.charCodeAt(0);
  // Tabs and line breaks stay; every other control character goes.
  return (code >= 0x20 && code !== 0x7f) || code === 0x09 || code === 0x0a || code === 0x0d;
}

/** The instructions as they are sent: no control characters, one kind of line break, no runs of blank lines. */
export function cleanInstructions(text: string): string {
  return [...text]
    .filter(isAllowedCharacter)
    .join('')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_INSTRUCTIONS);
}

/** What the personality and the standing instructions add to a system prompt; empty when there are none. */
export function styleText(style: PromptStyle): string {
  const parts: string[] = [];
  const personality = PERSONALITY_PROMPTS[style.personality];
  if (personality !== '') parts.push(personality);
  const instructions = cleanInstructions(style.instructions);
  if (instructions !== '') {
    parts.push(`Standing instructions from the user, to follow in every answer:\n${instructions}`);
  }
  return parts.join('\n\n');
}

function joinSections(sections: readonly string[]): string {
  return sections.filter((section) => section !== '').join('\n\n');
}

/**
 * The commands whose words stay on this PC: what was asked of a lookup of the user's own files, notes and clipboard, and what a reminder or an alarm is to say (and a timer that is given a
 * name, `keptFromModels`). No model is given them again, however they were worded, and no search takes them.
 */
export const KEPT_FROM_MODELS: ReadonlySet<string> = new Set([
  'alarm',
  'clipboard-history',
  'find-duplicates',
  'found-file',
  'notes',
  'organize-files',
  'reminder',
  'rename-files',
  'search-everything',
  'search-files',
  'suggest-organization',
  'summarize-document',
  'undo-file-changes',
]);

/** A timer's name as its words say it: "… called call the lawyer", "… timer for the cake" (and not "for 10 minutes"). */
const NAMED_TIMER =
  /\b(?:called|named|labell?ed|titled)\b|\bfor\s+(?!(?:another\s+)?(?:\d|an?\s+(?:minute|second|hour|couple|few|half|quarter)\b|half\b|quarter\b|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty)\b))/i;

/** Whether what was asked stays on this PC. Only a timer started without a name says nothing of the user's; a turn brought back after a restart has no slots, so its words are read. */
export function keptFromModels({
  commandId,
  text,
  slots,
}: Pick<ConversationTurn, 'commandId' | 'text' | 'slots'>): boolean {
  if (KEPT_FROM_MODELS.has(commandId ?? '')) return true;
  if (commandId !== 'timer') return false;
  if (slots === undefined) return NAMED_TIMER.test(text);
  // A cancel or a question may name one ("cancel the acquisition bid timer").
  const { action, label } = slots as { action?: unknown; label?: unknown };
  return action !== 'start' || label !== undefined;
}

/**
 * The last few requests of the conversation as a block for a system prompt; empty when there were none. Words about the user's own things stay on this PC: no model is given them again, neither
 * what names them (`commands/lib/thisPc.ts`) nor what `keptFromModels` keeps, though the follow-ups of the commands still see them.
 */
export function earlierRequests(turns: readonly ConversationTurn[]): string {
  const recent = turns
    .filter((turn) => !keptFromModels(turn) && !keepsSaid(turn.text))
    .slice(-MAX_CONTEXT_TURNS)
    .map((turn) => `- ${turn.text.trim()}`)
    .filter((line) => line.length > 2);
  return recent.length > 0
    ? `Earlier requests from the user in this conversation (oldest first):\n${recent.join('\n')}`
    : '';
}

/** Builds the chat history for a plain question: system prompt, short context, the question. */
export function buildMessages(
  prompt: string,
  turns: readonly ConversationTurn[],
  style: PromptStyle = DEFAULT_STYLE,
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: joinSections([BASE_PROMPT, styleText(style), earlierRequests(turns)]),
    },
    { role: 'user', content: prompt },
  ];
}

export function buildVisionMessages(
  png: Buffer,
  question: string | undefined,
  style: PromptStyle = DEFAULT_STYLE,
): ChatMessage[] {
  const text = question && question.trim() !== '' ? question.trim() : DEFAULT_QUESTION;
  return [
    { role: 'system', content: joinSections([VISION_PROMPT, styleText(style)]) },
    {
      role: 'user',
      content: [
        { type: 'text', text },
        { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
      ],
    },
  ];
}
