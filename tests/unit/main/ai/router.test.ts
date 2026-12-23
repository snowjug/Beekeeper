import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { routeModels, type RouteRequest, type RouteResult } from '@main/ai/router';

function provider(id: string, overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id,
    label: id,
    kind: 'openai-compatible',
    model: `${id}-model`,
    local: false,
    tier: 'balanced',
    capabilities: ['tools'],
    price: { inputPerMillion: 1, outputPerMillion: 4 },
    ...overrides,
  };
}

function ids(result: RouteResult): string[] {
  if (!result.ok) throw new Error(`Expected a route, got: ${result.message}`);
  return result.providers.map((info) => info.id);
}

const SMALL = provider('small', {
  tier: 'fast',
  price: { inputPerMillion: 0.1, outputPerMillion: 0.4 },
});
const MID = provider('mid', { tier: 'balanced' });
const BIG = provider('big', {
  tier: 'deliberate',
  capabilities: ['tools', 'vision'],
  price: { inputPerMillion: 10, outputPerMillion: 40 },
});
const FLEET = [MID, BIG, SMALL];

describe('choosing by reasoning mode', () => {
  it('puts the quick model first for a quick answer, then the next best', () => {
    expect(ids(routeModels(FLEET, { mode: 'fast' }))).toEqual(['small', 'mid', 'big']);
  });

  it('puts the careful model first for a deliberate answer, then the next best', () => {
    expect(ids(routeModels(FLEET, { mode: 'deliberate' }))).toEqual(['big', 'mid', 'small']);
  });

  it('keeps every allowed model in the answer, because they are the fallbacks', () => {
    expect(ids(routeModels(FLEET, { mode: 'fast' }))).toHaveLength(FLEET.length);
  });

  it('uses the only model there is for either mode', () => {
    expect(ids(routeModels([MID], { mode: 'fast' }))).toEqual(['mid']);
    expect(ids(routeModels([MID], { mode: 'deliberate' }))).toEqual(['mid']);
  });
});

describe('choosing by cost', () => {
  it('puts the cheaper model first among models of the same tier', () => {
    const cheap = provider('cheap', { price: { inputPerMillion: 0.2, outputPerMillion: 0.8 } });
    const dear = provider('dear', { price: { inputPerMillion: 5, outputPerMillion: 15 } });
    expect(ids(routeModels([dear, cheap], { mode: 'fast' }))).toEqual(['cheap', 'dear']);
    expect(ids(routeModels([dear, cheap], { mode: 'deliberate' }))).toEqual(['cheap', 'dear']);
  });

  it('puts a model on this PC before a cloud model of the same tier, and a model with no price last', () => {
    const local = provider('local', { local: true, price: null });
    const unknown = provider('unknown', { price: null });
    const known = provider('known');
    expect(ids(routeModels([unknown, known, local], { mode: 'fast' }))).toEqual([
      'local',
      'known',
      'unknown',
    ]);
  });

  it('lets the tier win over the cost: a quick expensive model still comes before a careful cheap one', () => {
    const quickDear = provider('quick-dear', {
      tier: 'fast',
      price: { inputPerMillion: 50, outputPerMillion: 50 },
    });
    const carefulCheap = provider('careful-cheap', {
      tier: 'deliberate',
      price: { inputPerMillion: 0.1, outputPerMillion: 0.1 },
    });
    expect(ids(routeModels([carefulCheap, quickDear], { mode: 'fast' }))).toEqual([
      'quick-dear',
      'careful-cheap',
    ]);
  });

  it('keeps the order the user configured when nothing else tells two models apart', () => {
    const a = provider('a');
    const b = provider('b');
    const c = provider('c', { price: null });
    const d = provider('d', { price: null });
    expect(ids(routeModels([b, a, d, c], { mode: 'fast' }))).toEqual(['b', 'a', 'd', 'c']);
  });
});

describe('choosing by what the task needs', () => {
  it('leaves out a model that cannot do what the task needs', () => {
    expect(ids(routeModels(FLEET, { mode: 'fast', needs: ['vision'] }))).toEqual(['big']);
  });

  it('needs every capability that was asked for in one model', () => {
    const toolsOnly = provider('tools-only', { capabilities: ['tools'] });
    const visionOnly = provider('vision-only', { capabilities: ['vision'] });
    const both = provider('both', { capabilities: ['tools', 'vision'] });
    expect(
      ids(routeModels([toolsOnly, visionOnly, both], { mode: 'fast', needs: ['tools', 'vision'] })),
    ).toEqual(['both']);
  });

  it('says which capability is missing when no model has it', () => {
    const result = routeModels([MID], { mode: 'fast', needs: ['vision'] });
    expect(result).toEqual({
      ok: false,
      reason: 'missing-capability',
      message: 'No model can look at pictures. Add one in Settings > AI.',
    });
  });

  it('says so when each need is met by some model but not by one model', () => {
    const toolsOnly = provider('tools-only', { capabilities: ['tools'] });
    const visionOnly = provider('vision-only', { capabilities: ['vision'] });
    expect(
      routeModels([toolsOnly, visionOnly], { mode: 'fast', needs: ['tools', 'vision'] }),
    ).toEqual({
      ok: false,
      reason: 'missing-capability',
      message: 'No single model can use tools and look at pictures. Add one in Settings > AI.',
    });
  });
});

describe('a task that has to stay on this PC', () => {
  const local = provider('local', {
    local: true,
    price: null,
    tier: 'fast',
    capabilities: ['tools'],
  });

  it('considers only the models on this PC, and never a cloud one as a fallback', () => {
    expect(ids(routeModels([BIG, local, MID], { mode: 'deliberate', localOnly: true }))).toEqual([
      'local',
    ]);
  });

  it('says so when there is no model on this PC', () => {
    expect(routeModels(FLEET, { mode: 'fast', localOnly: true })).toEqual({
      ok: false,
      reason: 'no-local-model',
      message:
        'This task has to stay on this PC, and no language model on this PC is set up. Add one in Settings > AI.',
    });
  });

  it('asks for the capability among the models on this PC only', () => {
    const result = routeModels([BIG, local], { mode: 'fast', localOnly: true, needs: ['vision'] });
    expect(result).toEqual({
      ok: false,
      reason: 'missing-capability',
      message: 'No model on this PC can look at pictures. Add one in Settings > AI.',
    });
  });
});

describe('the user’s own pick', () => {
  it('goes first for its mode, and the others keep their order behind it', () => {
    const request: RouteRequest = { mode: 'fast', preferred: { fast: 'big' } };
    expect(ids(routeModels(FLEET, request))).toEqual(['big', 'small', 'mid']);
  });

  it('counts only for the mode it was made for', () => {
    expect(ids(routeModels(FLEET, { mode: 'deliberate', preferred: { fast: 'mid' } }))).toEqual([
      'big',
      'mid',
      'small',
    ]);
  });

  it('is ignored when that model cannot do what the task needs or may not be used for it', () => {
    expect(
      ids(routeModels(FLEET, { mode: 'fast', needs: ['vision'], preferred: { fast: 'small' } })),
    ).toEqual(['big']);
    const local = provider('local', { local: true });
    expect(
      ids(routeModels([local, BIG], { mode: 'fast', localOnly: true, preferred: { fast: 'big' } })),
    ).toEqual(['local']);
  });

  it('is ignored when it names a model that is not there any more', () => {
    expect(ids(routeModels(FLEET, { mode: 'fast', preferred: { fast: 'gone' } }))).toEqual([
      'small',
      'mid',
      'big',
    ]);
  });
});

describe('the answer', () => {
  it('says that nothing is set up, before anything else', () => {
    expect(routeModels([], { mode: 'fast', localOnly: true, needs: ['vision'] })).toEqual({
      ok: false,
      reason: 'none-configured',
      message: 'No language model is set up. Add one in Settings > AI.',
    });
  });

  it('does not change the list it was given, and gives the same answer twice', () => {
    const before = FLEET.map((info) => info.id);
    const first = ids(routeModels(FLEET, { mode: 'fast' }));
    const second = ids(routeModels(FLEET, { mode: 'fast' }));
    expect(FLEET.map((info) => info.id)).toEqual(before);
    expect(second).toEqual(first);
  });
});
