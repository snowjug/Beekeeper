/**
 * The chat-completions protocol that OpenAI, Azure OpenAI and most local servers (Ollama, LM Studio, vLLM,
 * llama.cpp) speak, behind the language-model port. One adapter serves them all: what differs (the
 * address, how the key is sent, where the model is named) is configuration. Text, tool calls, pictures
 * and token usage are read from the stream; nothing the user asked is ever written to the log.
 */
import { z } from 'zod';
import type { ProviderInfo } from '@shared/ai/providers';
import { silentLogger, type Logger } from '@shared/logger';
import type {
  ChatEvent,
  ChatMessage,
  ChatProvider,
  ChatRequest,
  FinishReason,
  ToolCall,
} from './chat';
import { AiError, errorFromHttpStatus, failureMessage } from './errors';
import { MAX_ERROR_BODY_BYTES, readLimitedText } from './responseBody';
import { readSseEvents } from './sse';

type WireObject = Record<string, unknown>;

/**
 * Text, and the names, ids and arguments of tool calls, together: a server that never stops talking is cut off here. What
 * a call keeps while it is put together counts as much as what a model says in it.
 */
const MAX_STREAM_CHARS = 2_000_000;
/** What a tool call takes of that room whatever it says: calls that say nothing cannot be started by the thousand. */
const CALL_COST_CHARS = 64;
const DEFAULT_HEADER_TIMEOUT_MS = 30_000;
/** A model on this PC is loaded from disk on its first question, which can take a minute on a slow PC. */
const LOCAL_HEADER_TIMEOUT_MS = 120_000;
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

export function toWireMessages(messages: readonly ChatMessage[]): WireObject[] {
  return messages.map((message): WireObject => {
    switch (message.role) {
      case 'system':
        return { role: 'system', content: message.content };
      case 'user':
        return {
          role: 'user',
          content:
            typeof message.content === 'string'
              ? message.content
              : message.content.map((part): WireObject =>
                  part.type === 'text'
                    ? { type: 'text', text: part.text }
                    : {
                        type: 'image_url',
                        image_url: { url: `data:${part.mimeType};base64,${part.data}` },
                      },
                ),
        };
      case 'assistant': {
        const calls = message.toolCalls ?? [];
        if (calls.length === 0) return { role: 'assistant', content: message.content };
        return {
          role: 'assistant',
          content: message.content === '' ? null : message.content,
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: call.arguments },
          })),
        };
      }
      case 'tool':
        return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    }
  });
}

export interface WireBodyOptions {
  /** Newer OpenAI models want `max_completion_tokens`; most servers still use `max_tokens`. */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  /** Ask for token counts in the last chunk. A few old servers refuse the option. Default true. */
  includeUsage?: boolean;
  /** Fields every request carries, such as the model name. They cannot override the request itself. */
  extra?: WireObject;
}

export function toWireBody(request: ChatRequest, options: WireBodyOptions = {}): WireObject {
  const body: WireObject = {
    ...options.extra,
    messages: toWireMessages(request.messages),
    stream: true,
  };
  if (options.includeUsage !== false) body['stream_options'] = { include_usage: true };
  if (request.tools !== undefined && request.tools.length > 0) {
    body['tools'] = request.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    body['tool_choice'] = request.toolChoice ?? 'auto';
  }
  if (request.temperature !== undefined) body['temperature'] = request.temperature;
  if (request.maxOutputTokens !== undefined) {
    body[options.maxTokensField ?? 'max_tokens'] = request.maxOutputTokens;
  }
  return body;
}

/**
 * A count of tokens that can be used: a whole number, never negative. What is not one is left out as if it was not
 * there: a count that makes no sense must not take the rest of the frame with it, a refusal least of all.
 */
const tokenCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined);

/**
 * One piece of a tool call. A field with nothing in it may be null: some servers write `null` where others leave the
 * field out, and neither says anything.
 */
const ToolCallSchema = z.object({
  index: z.number().int().min(0).nullish(),
  id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
});

/**
 * One choice of a frame: which alternative of the answer it is, what is new in it, and why it stopped when it did. The last delta
 * may be null. The index is a whole number from 0 on, as a server that numbers its choices writes it, or nothing: a choice that is
 * not numbered is the first. One that is numbered with anything else cannot be read, and is not guessed at, and neither are two
 * choices of one frame that are the same alternative (see `distinctAlternatives`).
 */
const ChoiceSchema = z.object({
  index: z.number().int().min(0).nullish(),
  delta: z
    .object({
      content: z.string().nullish(),
      // Read to count the words of a refusal, which are written and billed like any others (what makes a refusal is in
      // `RefusalSchema`): anything in this place that is not words is nothing, and does not make the choice unreadable.
      refusal: z.string().nullish().catch(undefined),
      tool_calls: z.array(ToolCallSchema).nullish(),
    })
    .nullish(),
  finish_reason: z.string().nullish(),
});

type Choice = z.infer<typeof ChoiceSchema>;

/**
 * The alternative that is the answer. A request asks for one answer (it has no `n`), and a server that gives more than one anyway
 * numbers them from 0: the first is the one that was asked for, and it is the answer. What the others hold is no part of it and no
 * other answer to be shown, but output that was billed all the same.
 */
const ANSWER = 0;

/** The alternative that a choice is of: one that is not numbered is the first. */
const alternativeOf = (choice: Choice): number => choice.index ?? ANSWER;

/**
 * Whether the choices of a frame are all different alternatives, as they are when a server says which is which. Two that are the
 * same (numbered alike, or both without a number, which makes both of them the first) do not say which of them goes on from which:
 * the name of a call that one wrote and the arguments that the other wrote would be put together as one call that no model made.
 * They are not told apart by guessing, and a frame that holds them is not read (see `frame`).
 */
function distinctAlternatives(choices: readonly Choice[]): boolean {
  return new Set(choices.map(alternativeOf)).size === choices.length;
}

/** One piece of a tool call, as a choice holds it. */
type ToolCallPiece = NonNullable<NonNullable<Choice['delta']>['tool_calls']>[number];

/** What pieces of calls wrote in words: their names and their arguments, each piece for what it says. */
function writtenByCalls(calls: readonly ToolCallPiece[]): number {
  let written = 0;
  for (const call of calls) {
    written += (call.function?.name?.length ?? 0) + (call.function?.arguments?.length ?? 0);
  }
  return written;
}

/** All that a choice wrote in words: what it said, what it refused with, and the names and the arguments of its calls. */
function writtenInChoice(choice: Choice): number {
  const delta = choice.delta;
  return (
    (delta?.content?.length ?? 0) +
    (delta?.refusal?.length ?? 0) +
    writtenByCalls(delta?.tool_calls ?? [])
  );
}

/**
 * One piece of a tool call, as far as it can be read: each field on its own, so that one that is broken (an index that is no
 * number, arguments that are no text) takes none of the others with it. What cannot be read at all is a piece that says nothing.
 */
const WrittenToolCallSchema = z
  .object({
    index: z.number().int().min(0).nullish().catch(undefined),
    id: z.string().nullish().catch(undefined),
    function: z
      .object({
        name: z.string().nullish().catch(undefined),
        arguments: z.string().nullish().catch(undefined),
      })
      .nullish()
      .catch(undefined),
  })
  .catch({});

/**
 * What a choice wrote, as far as it can be read, field by field: `ChoiceSchema` takes the whole choice when one field of it is
 * broken, and its words go with it. This is for counting what an answer wrote and does not hand over (what comes with a
 * refusal, and a frame that is lost), where the words were billed whether or not the rest of their frame is well made, and a
 * server that wants them left out of the count has only to break a field beside them. It is never for what is handed over or run.
 */
const WrittenChoiceSchema = z
  .object({
    index: z.number().int().min(0).nullish().catch(undefined),
    delta: z
      .object({
        content: z.string().nullish().catch(undefined),
        refusal: z.string().nullish().catch(undefined),
        tool_calls: z.array(WrittenToolCallSchema).nullish().catch(undefined),
      })
      .nullish()
      .catch(undefined),
  })
  .catch({});

/**
 * What every frame may carry, read before the answer in it is: what the server used, and what it says of itself. Neither
 * depends on the choices being readable. The choices are read after them, one at a time (see `readChoices`).
 */
const FrameSchema = z.object({
  choices: z.unknown().optional(),
  usage: z
    .object({ prompt_tokens: tokenCount, completion_tokens: tokenCount })
    .nullish()
    .catch(undefined),
  // Anything but nothing in this place is a server that failed: what it says of itself is only looked at for the one
  // refusal that is told as an error, and a message that cannot be read does not make the failure go unnoticed.
  error: z.unknown().optional(),
});

/**
 * What a choice says when the answer was declined: that it stopped because a filter declined it, or that it holds a refusal of
 * the model (the field is `null` in every ordinary answer, and nothing but words is one). Read from the choice as it is, so that
 * it stands whatever else in the choice or the frame is broken.
 */
const RefusalSchema = z.union([
  z.object({ finish_reason: z.literal('content_filter') }),
  z.object({ delta: z.object({ refusal: z.string().min(1) }) }),
]);

/**
 * The choices of a frame. None, or null, is a frame with no answer in it (the one that only counts tokens). Anything
 * else that cannot be read is said so: the choices that can be read are kept, and what cannot is not passed over.
 */
function readChoices(raw: unknown): { list: Choice[]; unreadable: boolean } {
  if (raw === undefined || raw === null) return { list: [], unreadable: false };
  const items = z.array(z.unknown()).safeParse(raw);
  if (!items.success) return { list: [], unreadable: true };
  const list: Choice[] = [];
  let unreadable = false;
  for (const item of items.data) {
    const choice = ChoiceSchema.safeParse(item);
    if (choice.success) list.push(choice.data);
    else unreadable = true;
  }
  return { list, unreadable };
}

/**
 * What the choices of a frame wrote, each as far as it can be read (see `WrittenChoiceSchema`): the words, the refusal and the
 * pieces of calls of a choice that `readChoices` would not give, too. What is not a list of choices wrote nothing that can be read.
 */
function writtenIn(raw: unknown): Choice[] {
  const items = z.array(z.unknown()).safeParse(raw);
  return items.success ? items.data.map((item) => WrittenChoiceSchema.parse(item)) : [];
}

/**
 * Whether anything in a frame says that the answer was declined: a filter that says so as an error (how Azure refuses a
 * prompt), a choice that stopped because a filter declined it, or one that holds a refusal of the model. Every choice is
 * looked at, whether it can be read or not, and the whole frame before any of it is handed over: a refusal is the answer,
 * and nothing else in the same frame can take it back or be shown before it.
 */
function declined(chunk: { choices?: unknown; error?: unknown }): boolean {
  if (errorCodeOf(chunk.error) === 'content_filter') return true;
  const items = z.array(z.unknown()).safeParse(chunk.choices);
  return items.success && items.data.some((item) => RefusalSchema.safeParse(item).success);
}

/** The code that a server gives an error, when it gives one that can be read. */
function errorCodeOf(failure: unknown): string | number | undefined {
  if (typeof failure !== 'object' || failure === null || Array.isArray(failure)) return undefined;
  const code = (failure as { code?: unknown }).code;
  return typeof code === 'string' || typeof code === 'number' ? code : undefined;
}

interface PendingCall {
  id: string;
  name: string;
  args: string;
}

function finishReasonOf(reason: string, hasToolCalls: boolean): FinishReason {
  if (reason === 'length') return 'length';
  if (reason === 'content_filter') return 'filtered';
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool-calls';
  // Some servers say "stop" even when the model asked for a tool.
  return hasToolCalls ? 'tool-calls' : 'stop';
}

/** Turns the chunks of one streamed answer into events, tool calls whole and `done` only if it was said. */
class Assembler {
  /** The calls of the answer. What another alternative writes is never put here: see `discard`. */
  private readonly calls = new Map<number, PendingCall>();
  private lastIndex = -1;
  private finish: FinishReason | null = null;
  private flushed = false;
  private filtered = false;
  private settled = false;
  private readonly handedOver = new Set<number>();
  private characters = 0;
  /** A choice of the answer was read, and a choice of another alternative was: an answer that is only the second is none. */
  private answered = false;
  private others = false;
  /** The answer went past the limit of the stream: `count` threw, and what the frame went on to write is counted (see `holdBackRest`). */
  private crossed = false;
  /**
   * What the answer wrote in words and never handed over, which was written and billed all the same: its refusal, what came
   * after it, what could be read in a frame that was lost or that told of an error, what came for a call that had been handed
   * over, everything that the other alternatives wrote, and what the frame that crossed the limit of the stream wrote from the
   * piece that crossed it on.
   */
  private heldBackChars = 0;

  constructor(private readonly label: string) {}

  /** The server said that a filter declined the answer: that is what the answer is, whatever follows it. */
  get refused(): boolean {
    return this.filtered;
  }

  /**
   * One event of the stream. The standard lets a frame be spread over the data lines of its event, and those lines, put
   * together with a line feed between them, are one frame. When what they make is not JSON they are what each was before
   * events were read: a record of its own, so that a server that left out the blank line between two frames is read as it
   * always was, a frame in every line, a keep-alive passed over, and a damaged line the end of the answer.
   */
  *push(data: string): Generator<ChatEvent> {
    let whole: unknown;
    try {
      whole = JSON.parse(data);
    } catch {
      for (const line of data.split('\n')) yield* this.line(line);
      return;
    }
    yield* this.frame(whole);
  }

  /** One line of data, which is a frame by itself. */
  private *line(payload: string): Generator<ChatEvent> {
    // A line that does not begin as an object is a keep-alive or a banner (a comment never gets this far), and is not for us:
    // it is not read at all, so that the many lines of an event that is not JSON together cost no more than a look each. One
    // that begins as an object and is none is a frame that was cut or spoilt, and what was in it is lost: a piece of a call
    // (which would be put together across the gap and be another call than the model's), the reason why the answer stopped, a
    // refusal, an error or the count. It is no more passed over than a choice that cannot be read.
    if (!payload.startsWith('{')) return;
    let json: unknown;
    try {
      json = JSON.parse(payload);
    } catch {
      throw new AiError('server', failureMessage('server', this.label));
    }
    yield* this.frame(json);
  }

  /** What a frame that was read says. */
  private *frame(json: unknown): Generator<ChatEvent> {
    const parsed = FrameSchema.safeParse(json);
    if (!parsed.success) return; // not an object: nothing in it is for us
    const chunk = parsed.data;

    // What the provider says it used is read first, from whatever frame it comes in: the same one as a refusal, or
    // the one after it, or the one that carries an error, is still a request that was made and billed.
    const usage = chunk.usage;
    if (usage !== null && usage !== undefined) {
      const { prompt_tokens: inputTokens, completion_tokens: outputTokens } = usage;
      if (inputTokens !== undefined || outputTokens !== undefined) {
        yield {
          type: 'usage',
          ...(inputTokens === undefined ? {} : { inputTokens }),
          ...(outputTokens === undefined ? {} : { outputTokens }),
        };
      }
    }

    // A refused answer is over: whatever the server goes on to say is not handed over, and no error of it is a failure. What
    // it goes on to write was written, and billed, all the same: how much of it is counted, and nothing else of it is told.
    if (this.filtered) {
      this.decline(chunk.choices);
      return;
    }

    // Whether the frame says that the answer was declined is settled before anything else in it is looked at: its words and
    // its calls are not handed over, and an error that comes with the refusal is the refusal, which nobody else is asked to
    // take back. The refusal is raised when the stream ends, so that the count that may still follow it is read.
    if (declined(chunk)) {
      this.decline(chunk.choices);
      return;
    }

    if (chunk.error !== undefined && chunk.error !== null) {
      // What the frame wrote beside its error was written, and billed, all the same: it is counted, and handed over to no one.
      this.account(writtenIn(chunk.choices));
      throw new AiError('server', failureMessage('server', this.label));
    }

    // What cannot be read is not passed over: a piece that is lost may be one of a call, or the reason why the answer
    // stopped. (A refusal has been taken out of the frame by now, so nothing in it is a refusal that cannot be read.) Nor are
    // choices that cannot be told apart, and that is settled before any choice is put together with anything: a call made of what
    // two choices wrote is a call that no model made. What can be read in a frame that is lost was written all the same, and is
    // counted.
    const choices = readChoices(chunk.choices);
    if (choices.unreadable || !distinctAlternatives(choices.list)) {
      this.account(writtenIn(chunk.choices));
      throw new AiError('server', failureMessage('server', this.label));
    }

    for (const [position, choice] of choices.list.entries()) {
      // The calls of this choice that the stream had not got to when it crossed its limit in it: see `holdBackRest`.
      let calls: readonly ToolCallPiece[] = [];
      let taken = 0;
      try {
        // Only the answer is put together and handed over, and only it says when the answer ends: the other alternatives are
        // counted, and no more of them is looked at.
        if (alternativeOf(choice) !== ANSWER) {
          this.discard(choice);
          continue;
        }
        this.answered = true;
        const delta = choice.delta;
        calls = delta?.tool_calls ?? [];
        if (delta?.content) {
          this.count(delta.content.length, delta.content.length);
          yield { type: 'text', delta: delta.content };
        }
        for (const call of calls) {
          taken += 1;
          this.addToolCall(call);
        }
        if (choice.finish_reason) {
          this.finish = finishReasonOf(choice.finish_reason, this.calls.size > 0);
          // A call that was cut off is not complete, whatever it looks like (no arguments are `{}`): only an answer
          // that ended in its calls has calls to hand over.
          if (this.finish !== 'length') yield* this.flushCalls();
        }
      } catch (error) {
        if (this.crossed) this.holdBackRest(choices.list, position, calls.slice(taken));
        throw error;
      }
    }
  }

  /**
   * The answer was declined, or goes on after it was: what a frame wrote is counted as written and handed over to no one (no
   * word of it, no refusal, no call of it), and the answer is a refusal from here on. What is counted is how much was
   * written, up to the same bound as any answer: a server that goes on after a refusal does not go on for ever. The frame is
   * read as far as it can be (see `writtenIn`): a field of it that is broken does not take the words beside it out of the count.
   */
  private decline(choices: unknown): void {
    this.filtered = true;
    this.account(writtenIn(choices));
  }

  /**
   * Counts what choices wrote, and hands none of it over: not a word, not a refusal, not a call. Only the first choice of the answer
   * in the frame goes on from the calls that were begun: a second one is another completion, and is counted by itself, as the choices
   * of the other alternatives are, so that what it wrote is not counted as if it was more of the first.
   */
  private account(choices: readonly Choice[]): void {
    let answerSeen = false;
    for (const [position, choice] of choices.entries()) {
      // The calls of this choice that the stream had not got to when it crossed its limit in it: see `holdBackRest`.
      let calls: readonly ToolCallPiece[] = [];
      let taken = 0;
      try {
        if (alternativeOf(choice) !== ANSWER || answerSeen) {
          this.discard(choice);
          continue;
        }
        answerSeen = true;
        calls = choice.delta?.tool_calls ?? [];
        const written = (choice.delta?.content?.length ?? 0) + (choice.delta?.refusal?.length ?? 0);
        this.heldBackChars += written;
        this.count(written);
        for (const call of calls) {
          taken += 1;
          this.addToolCall(call);
        }
      } catch (error) {
        if (this.crossed) this.holdBackRest(choices, position, calls.slice(taken));
        throw error;
      }
    }
  }

  /**
   * The stream went past its limit in the middle of a frame: what the frame goes on to write after the piece that crossed it (the
   * calls that come after that piece in its choice, and the choices that come after that choice) was written and billed all the same,
   * and is counted with what is withheld, once, and handed over to no one. The piece that crossed was counted when it did, and
   * what came before it was taken up. A frame is no longer than a million characters, so this counts no more than that.
   */
  private holdBackRest(
    choices: readonly Choice[],
    position: number,
    calls: readonly ToolCallPiece[],
  ): void {
    let rest = writtenByCalls(calls);
    for (const choice of choices.slice(position + 1)) rest += writtenInChoice(choice);
    this.heldBackChars += rest;
  }

  /**
   * What an alternative that is not the answer wrote (or a second choice of the answer in a frame that is not read: see `account`).
   * It was billed all the same, so it is counted as written, and it is handed over to no one: not its words, and not its calls,
   * which are not put together at all (they are not the calls of the answer, and a piece that has no index does not continue one of
   * them), nor does it say when the answer ends. A server that repeats the name of a call in each of its pieces is counted for it
   * each time: what is not handed over is counted on the side of the limit, up to the same bound as any answer.
   */
  private discard(choice: Choice): void {
    this.others = true;
    const held = writtenInChoice(choice);
    let room = held;
    for (const call of choice.delta?.tool_calls ?? []) {
      room += (call.id?.length ?? 0) + CALL_COST_CHARS;
    }
    this.heldBackChars += held;
    this.count(room);
  }

  /**
   * The end of the stream: what was written and not handed over is counted, a refusal is raised, and `done` is only
   * said when the server said why it stopped. An answer that is only other alternatives is no answer to the request.
   */
  *end(): Generator<ChatEvent> {
    yield* this.withhold();
    if (this.filtered) {
      throw new AiError('content-filter', failureMessage('content-filter', this.label));
    }
    if (this.others && !this.answered) {
      throw new AiError('server', failureMessage('server', this.label));
    }
    if (this.finish !== null) yield { type: 'done', reason: this.finish };
  }

  /**
   * Says how much the model wrote that was never handed over: calls that were cut off, what came for a call that had been
   * handed over, the words and the calls of an answer that was declined (its refusal, and what came after it, included), of a
   * frame that was lost or that told of an error, and of the alternatives that are not the answer, and what the frame that
   * crossed the limit of the stream wrote from the piece that crossed it on. It was produced and billed all the same. Nothing is
   * said when there is nothing to say, except for a refusal, which is a request that was answered.
   */
  *withhold(): Generator<ChatEvent> {
    if (this.settled) return;
    this.settled = true;
    let characters = this.heldBackChars;
    for (const [index, pending] of this.calls) {
      if (!this.handedOver.has(index)) characters += pending.name.length + pending.args.length;
    }
    if (characters > 0 || this.filtered) yield { type: 'withheld', characters };
  }

  /**
   * Counts what the answer wrote towards its bound. What crosses the bound was written, and billed, all the same, and is handed over
   * to no one (not said, not put on a call, not run: the answer is refused there), so `written` of it, the words or the pieces of a
   * call that were not taken, is counted with what is withheld before it is refused, and what the same frame goes on to write is
   * counted by whoever was taking it up (see `holdBackRest`). The rest is only what holding a call costs.
   */
  private count(characters: number, written = 0): void {
    this.characters += characters;
    if (this.characters > MAX_STREAM_CHARS) {
      this.heldBackChars += written;
      this.crossed = true;
      throw new AiError('server', failureMessage('server', this.label));
    }
  }

  private addToolCall(call: {
    index?: number | null | undefined;
    id?: string | null | undefined;
    function?:
      | { name?: string | null | undefined; arguments?: string | null | undefined }
      | null
      | undefined;
  }): void {
    // A call without an index continues the last one, unless it brings an id of its own.
    const index = call.index ?? (call.id ? this.lastIndex + 1 : Math.max(this.lastIndex, 0));
    this.lastIndex = index;
    const known = this.calls.get(index);
    const pending = known ?? { id: '', name: '', args: '' };
    // The name comes whole in the first piece; some servers repeat it in every piece, so the first one wins.
    const name = call.function?.name && pending.name === '' ? call.function.name : '';
    const piece = call.function?.arguments ?? '';
    // If the bound is crossed on the way to what this piece writes, all of it was written all the same, and is counted as withheld.
    const written = name.length + piece.length;
    if (known === undefined) this.count(CALL_COST_CHARS, written);
    // Some servers repeat the id in every piece: it is kept once, so it is counted once.
    if (call.id && call.id !== pending.id) {
      this.count(call.id.length, written);
      pending.id = call.id;
    }
    if (name !== '') {
      this.count(name.length, written);
      pending.name = name;
    }
    // Kept before its arguments are counted, so that a call that the bound cuts off in them is counted with its name.
    this.calls.set(index, pending);
    if (piece !== '') {
      this.count(piece.length, piece.length);
      // A call that was handed over takes nothing more. What comes for it was written, and billed, all the same: it is counted with
      // what is withheld, and is not put on the call, which nobody takes up again.
      if (this.handedOver.has(index)) this.heldBackChars += piece.length;
      else pending.args += piece;
    }
  }

  private *flushCalls(): Generator<ChatEvent> {
    if (this.flushed) return;
    this.flushed = true;
    for (const [index, pending] of [...this.calls].sort(([a], [b]) => a - b)) {
      if (pending.name === '') continue;
      const call: ToolCall = {
        id: pending.id === '' ? `call_${index}` : pending.id,
        name: pending.name,
        arguments: pending.args === '' ? '{}' : pending.args,
      };
      this.handedOver.add(index);
      yield { type: 'tool-call', call };
    }
  }
}

export interface WireProviderConfig {
  info: ProviderInfo;
  /** The full address of the chat-completions endpoint, query string included. */
  url: string;
  /** Headers that carry the credentials, read when a request is made so a changed key counts at once. */
  headers: () => Record<string, string>;
  body?: WireBodyOptions;
  fetch: typeof fetch;
  logger?: Logger;
  /** Time allowed until the response starts. Default 30 s, or 2 minutes for a model on this PC. */
  headerTimeoutMs?: number;
  /** Time allowed between two pieces of the answer. Default 60 s. */
  idleTimeoutMs?: number;
}

/** Whether a signal was aborted by a clock that ran out (`AbortSignal.timeout`), and not by somebody who cancelled. */
function ranOutOfTime(signal: AbortSignal): boolean {
  const reason: unknown = signal.reason;
  return reason instanceof Error && reason.name === 'TimeoutError';
}

/**
 * What the stacks that can carry a request say when the provider did not take it. Either the connection could not be made at
 * all, so that nothing was sent: no address for the host, nobody listening, no way to the host or the network, a connection that
 * was not made in time, a certificate that is not accepted, or an address that is no address (Node gives the code of the error,
 * or of what caused it, and the network stack of the app gives the name of the error in its message). Or the provider answered
 * with a redirect, which is refused (see `redirect` of the request) and is no answer to it.
 */
const NOT_TAKEN = [
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'ERR_INVALID_URL',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'net::ERR_NAME_NOT_RESOLVED',
  'net::ERR_INTERNET_DISCONNECTED',
  'net::ERR_CONNECTION_REFUSED',
  'net::ERR_ADDRESS_UNREACHABLE',
  'net::ERR_CONNECTION_TIMED_OUT',
  'net::ERR_PROXY_CONNECTION_FAILED',
  'net::ERR_TUNNEL_CONNECTION_FAILED',
  'net::ERR_CERT_',
  'Invalid URL',
  'unexpected redirect',
] as const;

/**
 * Whether the provider did not take a request that `fetch` rejected: the connection could not be made, or the answer was a
 * redirect, which is refused. Nothing was processed, so nothing can be billed. A failure that is not known to be one of those
 * (a connection that was reset or cut, one that went quiet) may have come after the provider had the request, and is not taken
 * for one.
 */
function notTaken(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const { message, code, cause } = current as {
      message?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    const said = [message, code]
      .filter((part): part is string => typeof part === 'string')
      .join(' ');
    if (NOT_TAKEN.some((token) => said.includes(token))) return true;
    current = cause;
  }
  return false;
}

export function createWireProvider(config: WireProviderConfig): ChatProvider {
  const { info } = config;
  const logger = config.logger ?? silentLogger;
  const headerTimeoutMs =
    config.headerTimeoutMs ?? (info.local ? LOCAL_HEADER_TIMEOUT_MS : DEFAULT_HEADER_TIMEOUT_MS);
  const idleTimeoutMs = config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;

  return {
    info,
    async *stream(request, signal): AsyncGenerator<ChatEvent> {
      const controller = new AbortController();
      const stopOnCancel = (): void => controller.abort();
      // The caller stopped the request: somebody cancelled it, or a clock of its own ran out (a connection test has one).
      const stopped = (): AiError =>
        ranOutOfTime(signal)
          ? new AiError('timeout', failureMessage('timeout', info.label, info.local))
          : new AiError('aborted', failureMessage('aborted', info.label));
      if (signal.aborted) throw stopped();
      signal.addEventListener('abort', stopOnCancel, { once: true });

      let timer: ReturnType<typeof setTimeout> | null = null;
      let timedOut = false;
      // The request went out, and the provider has not said that it refused it: a failure from here on is one that it may bill
      // for, whatever comes of the answer (see `AiError.billable`).
      let mayBeBilled = false;
      const disarm = (): void => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
      };
      const arm = (ms: number): void => {
        disarm();
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, ms);
      };
      const classify = (error: unknown): AiError => {
        if (error instanceof AiError) return error;
        if (signal.aborted) return stopped();
        if (timedOut) {
          return new AiError('timeout', failureMessage('timeout', info.label, info.local));
        }
        const name = error instanceof Error ? error.name : '';
        return name === 'AbortError'
          ? new AiError('aborted', failureMessage('aborted', info.label))
          : new AiError('network', failureMessage('network', info.label, info.local));
      };

      try {
        arm(headerTimeoutMs);
        let response: Response;
        try {
          const init: RequestInit = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...config.headers() },
            body: JSON.stringify(toWireBody(request, config.body)),
            // The question and the key go to the address that was set up, and nowhere else: a server that answers
            // with a redirect does not get to send them on, past the checks of where a request may go.
            redirect: 'error',
            signal: controller.signal,
          };
          mayBeBilled = true;
          response = await config.fetch(config.url, init);
        } catch (error) {
          // A connection that could not be made, or a redirect that is refused, took nothing: the provider did not take the request.
          if (notTaken(error)) mayBeBilled = false;
          throw classify(error);
        }
        // The headers are here: from now on only silence between pieces counts, not the length of the answer.
        arm(idleTimeoutMs);
        if (!response.ok) {
          // A status below 500 says that the provider does not take the request, and it is not billed for it. A status of 500
          // or more does not say so: a gateway can answer 502, 503 or 504 after what is behind it took the request and went on.
          if (response.status < 500) mayBeBilled = false;
          const text = await readLimitedText(response.body, MAX_ERROR_BODY_BYTES).catch(() => '');
          logger.warn(`Language model "${info.id}" answered HTTP ${response.status}`);
          throw errorFromHttpStatus(response.status, text, info.label);
        }
        if (response.body === null) {
          throw new AiError('server', failureMessage('server', info.label));
        }

        const assembler = new Assembler(info.label);
        // The answer is read in pieces and one piece holds many events, so much of it can be waiting when the caller
        // cancels: none of that is handed over after the cancel.
        const unlessStopped = function* (events: Iterable<ChatEvent>): Generator<ChatEvent> {
          for (const item of events) {
            if (signal.aborted) throw stopped();
            yield item;
          }
        };
        try {
          for await (const data of readSseEvents(response.body, info.label)) {
            if (signal.aborted) throw stopped();
            arm(idleTimeoutMs);
            yield* unlessStopped(assembler.push(data));
          }
          if (signal.aborted) throw stopped();
        } catch (error) {
          // What the model had written in calls that will never be handed over was still produced.
          yield* assembler.withhold();
          const failure = classify(error);
          // A refusal that the server already gave is the answer, whatever went wrong after it: a request that was
          // refused is not asked of anybody else. Only a cancel is still a cancel.
          if (assembler.refused && failure.kind !== 'aborted') {
            throw new AiError('content-filter', failureMessage('content-filter', info.label));
          }
          throw failure;
        }
        yield* unlessStopped(assembler.end());
      } catch (error) {
        // A failure of a request that went out, and that the provider did not refuse, is one that it may bill for.
        if (mayBeBilled && error instanceof AiError) error.billable = true;
        throw error;
      } finally {
        disarm();
        signal.removeEventListener('abort', stopOnCancel);
        // If the caller stopped reading early, the request must not go on in the background.
        controller.abort();
      }
    },
  };
}
