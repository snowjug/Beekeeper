import type { ProviderInfo } from '@shared/ai/providers';

/**
 * Whether the memories of a request may be given to a provider: a model on this PC is given them (nothing leaves the PC), and a model in
 * the cloud only when the user turned on "Use my memories when a task is planned in the cloud" (`memory.useWithCloud`, off until they
 * do). The runner asks this for every provider that it tries, so that a fallback from a model on this PC to one in the cloud is held to
 * the same answer, and the switch is read at that moment: turning it off holds for the very next request.
 */
export function memoriesMayGoTo(
  info: Pick<ProviderInfo, 'local'>,
  memory: { readonly useWithCloud: boolean },
): boolean {
  return info.local || memory.useWithCloud;
}
