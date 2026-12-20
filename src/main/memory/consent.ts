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

/**
 * What the runner asks of the memories for every provider that it tries (`ChatRunnerDeps.memoryAllowed`). With a block, which is about to be sent:
 * the provider may have the memories (`memoriesMayGoTo`), and the memory is still what the block was made from (`isLive`: what was forgotten, or
 * switched off, since the block was made is not sent to any model, one on this PC included). With no block, which is a conversation that holds
 * what was made from them: only the first. What the user said about the cloud is read for every question, so that turning it off holds for the
 * very next request.
 */
export function memoryFilter(deps: {
  memory: () => { readonly useWithCloud: boolean };
  isLive: (block: string) => boolean;
}): (info: Pick<ProviderInfo, 'local'>, block?: string) => boolean {
  return (info, block) =>
    memoriesMayGoTo(info, deps.memory()) && (block === undefined || deps.isLive(block));
}
