/**
 * What the tasks of one request share. A request is carried out by one task, or by a task and the tasks of the agents that it hands steps to (see `AgentRuntime`),
 * and Guardian keeps one `TaskTree` for all of them. What is true of the request is true of every one of them, at once, and not when a result is handed on:
 *
 * - **Taint is one flag.** Text that looked like orders, a picture whose words could not be read, memories that were given to a model: any of them taints the
 *   request, and from that moment every agent of it asks for a click before it changes anything, whichever of them read it and whichever of them acts next
 *   (also an agent that runs beside it, and one that begins later). Nothing that an agent hands to another can wash it off, in words or by reference.
 * - **Privacy is one flag.** What the user says in a private session to any part of the request makes the whole of it private for good: no word of it is kept in the
 *   audit log, by any agent, also after the session is over.
 * - **The memories that were given are known.** The first block of the memories that any model of the request was given is kept, so that every later request of every
 *   model of the tree says that what it holds was made from it (`ChatRequest.memoryDerived`) and the chat runner keeps it from the providers that may not have it.
 * - **A no is a no for the others.** What the user declined is not asked again of another agent of the request, which would only pester them, until the user says something new
 *   or says yes to it. The agent that was told no asks again if it likes, as a task always did, unless the step says what it is (`same`): then no task asks it again.
 * - **One question at a time.** Two agents never put a question to the user together: each waits for its turn, in the order in which they came, and gives it up when
 *   it is stopped.
 *
 * It holds no text of the user and no word of a model but the block of the memories (which the chat runner already holds), and it lives as long as the request.
 */

import type { SensitiveSource } from '@shared/cards';

/** How many declined effects one request remembers: more than any task asks, and a bound all the same. */
const MAX_DECLINED = 200;

/** What is between the id of a task and the part that it handed over, in the id of a bee's task. The ids of the tasks that the user starts never have it (they are made by `randomUUID`). */
const PART = '/';

/** The id of the task of a bee: that of the task that handed it the part, and the part ("scout-1"). */
export function childTaskId(parent: string, part: string): string {
  return `${parent}${PART}${part}`;
}

/** The task that the user started and that a task belongs to: the one that handed a bee its part, or the task itself when it is no bee's. */
export function rootTaskId(taskId: string): string {
  const at = taskId.indexOf(PART);
  return at <= 0 ? taskId : taskId.slice(0, at);
}

/** Whether `taskId` is `task` or the task of a bee that `task` handed a part: what a task did includes what its bees did. */
export function isWithinTask(taskId: string, task: string): boolean {
  return taskId === task || taskId.startsWith(`${task}${PART}`);
}

/** Gives the turn back. Safe to call twice. */
export type Turn = () => void;

/** Questions in turn, first come first served. */
class Turns {
  private held = false;
  private readonly queue: Array<() => void> = [];

  /** The turn, at once, when nobody has it; null when somebody does. */
  tryAcquire(): Turn | null {
    if (this.held) return null;
    this.held = true;
    return this.turn();
  }

  /** The turn when it comes, or null when `signal` was aborted while this waited. */
  wait(signal: AbortSignal): Promise<Turn | null> {
    if (signal.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const grant = (): void => {
        signal.removeEventListener('abort', giveUp);
        resolve(this.turn());
      };
      const giveUp = (): void => {
        const at = this.queue.indexOf(grant);
        if (at < 0) return;
        this.queue.splice(at, 1);
        resolve(null);
      };
      signal.addEventListener('abort', giveUp, { once: true });
      this.queue.push(grant);
    });
  }

  private turn(): Turn {
    let over = false;
    return () => {
      if (over) return;
      over = true;
      const next = this.queue.shift();
      // The turn goes to the one that has waited longest, and is held all the while; with no one waiting it is free.
      if (next === undefined) this.held = false;
      else next();
    };
  }
}

export class TaskTree {
  private tainted_ = false;
  private private_ = false;
  private memory: string | null = null;
  private exposed = false;
  private readonly sources: SensitiveSource[] = [];
  /** The effects that the user said no to, and the task that was told no. */
  private readonly declined = new Map<string, string>();
  private changed = 0;
  private readonly turns = new Turns();
  private readonly words: string[] = [];
  private replay = false;

  /** The id of the task that the request began with. */
  constructor(readonly rootId: string) {}

  /** What the user said to the request: the request first, then what they changed or answered while it ran. Never a note that a model wrote. */
  get said(): readonly string[] {
    return this.words;
  }

  hear(text: string): void {
    this.words.push(text);
  }

  /** The request runs a workflow that the user approved as a whole: it has no words of theirs to hold a tool to. */
  markReplay(): void {
    this.replay = true;
  }

  get isReplay(): boolean {
    return this.replay;
  }

  /** Something that was read, or given, makes every change of the request ask. It stays so. */
  get tainted(): boolean {
    return this.tainted_;
  }

  markTainted(): void {
    this.tainted_ = true;
  }

  /** The user said something in a private session to a part of the request: the whole of it is private from now on. */
  get isPrivate(): boolean {
    return this.private_;
  }

  markPrivate(): void {
    this.private_ = true;
  }

  /** The first block of memories that a model of the request was given, or null when none was. */
  get memoryBlock(): string | null {
    return this.memory;
  }

  giveMemory(block: string): void {
    this.memory ??= block;
  }

  /**
   * Whether any model of the request was given the memories, from the moment that one was: a model that failed after it and one whose answer another replaced were given them all the same, and so is
   * one that is still being answered while another model of the request asks for a step. A step that sends words to the internet is refused for the whole request then. It stays so.
   * (`memoryBlock` is another thing: what the conversation was made from, which is a block only once a turn that was given it was taken as an answer.)
   */
  get memoryGiven(): boolean {
    return this.exposed || this.memory !== null;
  }

  markMemoryGiven(): void {
    this.exposed = true;
  }

  /** What private things the request has read (the files of a project folder), each once: what it does next is asked about, and the card says why. It stays so. */
  get readSources(): readonly SensitiveSource[] {
    return this.sources;
  }

  markRead(source: SensitiveSource): void {
    if (!this.sources.includes(source)) this.sources.push(source);
  }

  /**
   * The user said no to this effect, to this task: no other task of the request asks for it again until `forgetDeclines`, or until the user says yes to it. `asked` is `changes` as it was
   * when the question was put: a no to a question put before the request was changed is said to the request as it was, and is not held.
   */
  decline(effect: string, taskId: string, asked = this.changes): void {
    if (asked !== this.changes) return;
    if (this.declined.size < MAX_DECLINED || this.declined.has(effect)) {
      this.declined.set(effect, taskId);
    }
  }

  /** How many times the request was changed (`forgetDeclines`): taken as a question is put. */
  get changes(): number {
    return this.changed;
  }

  /** Whether the user said no to this effect, to a task other than this one. */
  declinedByOther(effect: string, taskId: string): boolean {
    const by = this.declined.get(effect);
    return by !== undefined && by !== taskId;
  }

  /** Whether the user said no to this effect, to any task of the request. */
  isDeclined(effect: string): boolean {
    return this.declined.has(effect);
  }

  /** The user said yes to this effect: what was declined before is not held against any task. */
  forgive(effect: string): void {
    this.declined.delete(effect);
  }

  /** The user changed the request: what they said no to may be asked again. */
  forgetDeclines(): void {
    this.changed += 1;
    this.declined.clear();
  }

  /** The turn to ask the user something, at once, when nobody is asking; null when somebody is (then `waitTurn`). */
  tryTurn(): Turn | null {
    return this.turns.tryAcquire();
  }

  /** The turn when it comes, or null when `signal` was aborted while this waited for it. */
  waitTurn(signal: AbortSignal): Promise<Turn | null> {
    return this.turns.wait(signal);
  }
}
