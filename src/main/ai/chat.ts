/** The language-model port: what Beekeeper asks of a model and what comes back, whoever provides it. */
import type { ProviderInfo } from '@shared/ai/providers';

export interface ChatText {
  type: 'text';
  text: string;
}

export interface ChatImage {
  type: 'image';
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  /** Base64 of the picture, without a "data:" prefix. */
  data: string;
}

export type ChatPart = ChatText | ChatImage;

export interface ToolCall {
  id: string;
  name: string;
  /** The arguments as JSON text, exactly as the model wrote them: validate before use. */
  arguments: string;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | readonly ChatPart[] }
  | { role: 'assistant'; content: string; toolCalls?: readonly ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export interface ToolSpec {
  /** Letters, digits, "_" and "-", at most 64 characters (what every provider accepts). */
  name: string;
  description: string;
  /** JSON Schema of the arguments: an object schema. */
  parameters: Record<string, unknown>;
}

export type ToolChoice = 'auto' | 'none' | 'required';

export interface ChatRequest {
  messages: readonly ChatMessage[];
  tools?: readonly ToolSpec[];
  toolChoice?: ToolChoice;
  temperature?: number;
  maxOutputTokens?: number;
  /**
   * The memories that may be given to the provider that is asked, made into one block already (`memoryBlock`), so that
   * nothing here builds or reads its words. The runner decides for each provider whether the block goes with the request, and
   * then it goes as a system message of its own: providers never see this field.
   */
  memory?: string;
  /**
   * The conversation holds what was made from the memories: a model that was given them has said or asked something that may
   * carry them, and that is in `messages` now. This is the first block that a model of the conversation was given (`memoryBlock`),
   * which is what the conversation was made from: it goes only where the memories may go, whether a block goes with it or not, and
   * only while the memory is still what that block was made from (what the user forgot, or switched off, since is not used again,
   * by any model). The filter is asked about every provider with this block, and a provider that it says no to is kept out of the
   * run, as one that a spending limit keeps out is. Providers never see this field.
   */
  memoryDerived?: string;
  /**
   * The messages as they may be sent now, asked for before each provider that the request is tried on: what was forgotten since the request was made (a provider failed after it) is
   * not sent to the next one. Given only when the conversation holds something that expires. Providers never see this field.
   */
  refresh?: () => readonly ChatMessage[];
}

export type FinishReason = 'stop' | 'tool-calls' | 'length' | 'filtered';

/** What a streamed answer is made of. A tool call is only emitted once it is complete. */
export type ChatEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool-call'; call: ToolCall }
  /** What the provider says it used. Either count may be missing: the meter estimates what is not said. */
  | { type: 'usage'; inputTokens?: number; outputTokens?: number }
  /**
   * Output the model produced and that is not handed over (a tool call that was cut off, what a content filter
   * declined). It was still produced, and billed, so it still counts; its text is never shown or run.
   */
  | { type: 'withheld'; characters: number }
  | { type: 'done'; reason: FinishReason };

export interface ChatProvider {
  readonly info: ProviderInfo;
  /**
   * Streams the answer. Failures are thrown as `AiError` (never a raw network error), and an aborted
   * `signal` ends the stream at once with an `aborted` error.
   */
  stream(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent>;
}
