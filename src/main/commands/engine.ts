import { failureForLog } from '@shared/failure';
import { silentLogger } from '@shared/logger';
import type { Logger } from '@shared/logger';
import { keepsSaid } from './lib/thisPc';
import { normalizeInput, readExactly } from './text';
import type { AnyCommandModule, NormalizedInput, ParseContext, ParsedIntent } from './types';

export interface CommandEngineOptions {
  modules: readonly AnyCommandModule[];
  /** Matches scoring below this are ignored. Default 0.5. */
  minScore?: number;
  /** Receives matchers that threw. Default: silent. */
  logger?: Logger;
}

export interface CommandEngine {
  readonly modules: readonly AnyCommandModule[];
  /** Picks the best command for `text`, or null when nothing matches (use the AI/web fallback). */
  parse(text: string, ctx: ParseContext): ParsedIntent | null;
}

const SCORE_EPSILON = 1e-9;
/** A score from which a command is sure of the words. */
const SURE_SCORE = 0.9;
/** Greetings before a request ("hey there, open chrome"), and "now" after it ("take a screenshot now"): read without them when no command is sure with them. */
export const GREETING = /^(?:(?:hey|hi|hello|yo|alright|all right)(?: there)?[\s,]+)+/;
export const NOW = /\s+now$/;

function beats(
  candidate: { module: AnyCommandModule; score: number },
  best: { module: AnyCommandModule; score: number },
): boolean {
  if (Math.abs(candidate.score - best.score) > SCORE_EPSILON) return candidate.score > best.score;
  const candidatePriority = candidate.module.priority ?? 0;
  const bestPriority = best.module.priority ?? 0;
  if (candidatePriority !== bestPriority) return candidatePriority > bestPriority;
  return candidate.module.number < best.module.number;
}

/**
 * Runs every command's matcher and keeps the highest score. Ties go to the higher `priority`,
 * then to the lower command number. A matcher that throws is skipped, never fatal.
 */
export function createCommandEngine(options: CommandEngineOptions): CommandEngine {
  const { modules, minScore = 0.5, logger = silentLogger } = options;

  /** The command whose question waits for words, or none. */
  const asking = (ctx: ParseContext): AnyCommandModule | undefined => {
    const turn = ctx.turns[ctx.turns.length - 1];
    return turn?.context?.['awaiting'] === undefined
      ? undefined
      : modules.find((module) => module.id === turn.commandId);
  };

  return {
    modules,
    parse(text, ctx) {
      const input = normalizeInput(text);
      // Words that are only politeness ("okay", "thank you") are no command, but they may be the words that a command asked for: it alone is given them.
      const answering =
        input.text.length === 0 && input.raw.trim() !== '' ? asking(ctx) : undefined;
      if (input.text.length === 0 && answering === undefined) return null;
      // A search of the user's own things on this PC is never taken by a command that sends words out of it.
      const local = ctx.keepWords === true || keepsSaid(input.raw);

      const read = (words: NormalizedInput) =>
        readExactly(ctx.heard === true, () => {
          let found: { module: AnyCommandModule; score: number; slots: unknown } | null = null;
          for (const module of answering === undefined ? modules : [answering]) {
            if (local && module.sendsWords === true) continue;
            try {
              const match = module.match(words, ctx);
              if (!match || !(match.score >= minScore)) continue;
              const candidate = { module, score: Math.min(1, match.score), slots: match.slots };
              if (found === null || beats(candidate, found)) found = candidate;
            } catch (error) {
              logger.warn(`Command "${module.id}" failed to match:`, failureForLog(error));
            }
          }
          return found;
        });
      let best = read(input);
      let used = input;
      if (best === null || best.score < SURE_SCORE) {
        // An answer to a question is never sure ("five"): when nothing reads the words as they are, the asking command's answer is taken.
        const waiting = best === null ? asking(ctx) : undefined;
        // Without the greeting first, and without "now" only if that is not enough: a note said after a greeting keeps its "now".
        const greeted = input.text.replace(GREETING, '');
        for (const bare of [greeted, greeted.replace(NOW, '')]) {
          if (bare === input.text || bare === '') continue;
          // Read as words of their own: what a greeting hid ("hey, said volume …") is then read as at the start.
          const plain = { ...normalizeInput(bare), raw: input.raw };
          const again = read(plain);
          if (again === null || (again.score < SURE_SCORE && again.module !== waiting)) continue;
          [best, used] = [again, plain];
          break;
        }
      }
      return best === null
        ? null
        : { command: best.module, slots: best.slots, score: best.score, input: used };
    },
  };
}
