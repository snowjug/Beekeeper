/**
 * What an agent may ask the gate for, and nothing more: the limits that Guardian holds one agent of a request to. They come from the role of the agent (a table in
 * code, or a custom agent that the user approved), are made by the main process only, and are never changed after the task of the agent has begun. They can only
 * narrow what the user's own settings and the policy allow: the policy decides every step that these limits let through, as it does for the Queen.
 */
import { riskRank, type ActionKind, type Capability, type Risk } from './actions';

export interface AgentLimits {
  /** What the questions of this agent call it. Fixed words from the table of the roles, or the name of a custom agent as the user wrote it, shown as a custom agent's. */
  readonly name: string;
  /** The highest risk at which a step of this agent may be decided: what the policy would allow or ask about above it is refused, and nobody is asked. */
  readonly ceiling: Risk;
  /** The kinds of step that the agent may ask for at all, or null for any that the catalogue has (what its tools and the policy limit then). */
  readonly kinds: readonly ActionKind[] | null;
  /** What it may look at or use: a step whose kind needs a capability that is not in this list is refused, whatever the user's settings say. */
  readonly capabilities: readonly Capability[];
  /** It may send words that were written for it to a service on the internet (the kinds that say `network`). */
  readonly network: boolean;
}

/** The limits as a copy that nothing can change: the arrays are copied and frozen, so that what the main process handed over cannot be widened afterwards. */
export function freezeLimits(limits: AgentLimits): AgentLimits {
  return Object.freeze({
    name: limits.name,
    ceiling: limits.ceiling,
    kinds: limits.kinds === null ? null : Object.freeze([...limits.kinds]),
    capabilities: Object.freeze([...limits.capabilities]),
    network: limits.network,
  });
}

/**
 * What an agent may do under limits that are its own and under the limits of the agent that handed it the work: the lower ceiling, the kinds that both allow (null is
 * "any"), the capabilities that both have, and a network only where both have it. Never more than either: this is the one way that limits are combined.
 */
export function narrowLimits(own: AgentLimits, bound: Omit<AgentLimits, 'name'>): AgentLimits {
  const kinds =
    own.kinds === null
      ? bound.kinds
      : bound.kinds === null
        ? own.kinds
        : own.kinds.filter((kind) => bound.kinds?.includes(kind) === true);
  return freezeLimits({
    name: own.name,
    ceiling: riskRank(own.ceiling) <= riskRank(bound.ceiling) ? own.ceiling : bound.ceiling,
    kinds,
    capabilities: own.capabilities.filter((capability) => bound.capabilities.includes(capability)),
    network: own.network && bound.network,
  });
}
