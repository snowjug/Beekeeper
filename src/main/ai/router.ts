/**
 * Picks the language models for a task. Pure: it gets the configured providers and what the task needs, and
 * answers with every provider that may be used, best first. The first one is tried first and the rest are
 * the fallbacks, so the order is the whole decision.
 */
import {
  unitCost,
  type ModelCapability,
  type ProviderInfo,
  type ReasoningTier,
} from '@shared/ai/providers';

/** Quick answers, or careful reasoning (the user's per-task choice). */
export type ReasoningMode = 'fast' | 'deliberate';

export interface RouteRequest {
  mode: ReasoningMode;
  /** What the task cannot do without (tool calls, pictures). */
  needs?: readonly ModelCapability[];
  /** The task may not leave this PC: only local models are considered. */
  localOnly?: boolean;
  /** The user's own pick for a mode: it goes first when it is allowed for this task. */
  preferred?: Partial<Record<ReasoningMode, string>>;
}

export type RouteFailure = 'none-configured' | 'no-local-model' | 'missing-capability';

export type RouteResult =
  { ok: true; providers: ProviderInfo[] } | { ok: false; reason: RouteFailure; message: string };

/** Which tier suits a mode best, then next best. */
const TIER_PREFERENCE: Readonly<Record<ReasoningMode, readonly ReasoningTier[]>> = {
  fast: ['fast', 'balanced', 'deliberate'],
  deliberate: ['deliberate', 'balanced', 'fast'],
};

const CAPABILITY_PHRASES: Readonly<Record<ModelCapability, string>> = {
  tools: 'use tools',
  vision: 'look at pictures',
};

function missingCapability(
  candidates: readonly ProviderInfo[],
  needs: readonly ModelCapability[],
  where: string,
): RouteResult {
  const unmet = needs.find((need) => !candidates.some((info) => info.capabilities.includes(need)));
  // Each need may be met by some model and still not by one model that meets them all.
  const subject = unmet === undefined ? 'No single model' : 'No model';
  const what = (unmet === undefined ? needs : [unmet])
    .map((need) => CAPABILITY_PHRASES[need])
    .join(' and ');
  return {
    ok: false,
    reason: 'missing-capability',
    message: `${subject} ${where}can ${what}. Add one in Settings > AI.`,
  };
}

export function routeModels(
  providers: readonly ProviderInfo[],
  request: RouteRequest,
): RouteResult {
  if (providers.length === 0) {
    return {
      ok: false,
      reason: 'none-configured',
      message: 'No language model is set up. Add one in Settings > AI.',
    };
  }

  const allowed = request.localOnly === true ? providers.filter((info) => info.local) : providers;
  if (allowed.length === 0) {
    return {
      ok: false,
      reason: 'no-local-model',
      message:
        'This task has to stay on this PC, and no language model on this PC is set up. Add one in Settings > AI.',
    };
  }

  const needs = request.needs ?? [];
  const where = request.localOnly === true ? 'on this PC ' : '';
  const capable = allowed.filter((info) => needs.every((need) => info.capabilities.includes(need)));
  if (capable.length === 0) return missingCapability(allowed, needs, where);

  const preference = TIER_PREFERENCE[request.mode];
  const ranked = capable
    .map((info, index) => ({ info, index }))
    .sort(
      (a, b) =>
        preference.indexOf(a.info.tier) - preference.indexOf(b.info.tier) ||
        compareCost(unitCost(a.info), unitCost(b.info)) ||
        a.index - b.index,
    )
    .map(({ info }) => info);

  const pick = request.preferred?.[request.mode];
  const pinned = pick === undefined ? undefined : ranked.find((info) => info.id === pick);
  return {
    ok: true,
    providers:
      pinned === undefined ? ranked : [pinned, ...ranked.filter((info) => info !== pinned)],
  };
}

/** Cheaper first; equal costs (including two unknown prices) tie, so the configured order decides. */
function compareCost(a: number, b: number): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
