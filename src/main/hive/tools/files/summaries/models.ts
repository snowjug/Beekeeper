/**
 * The models of the app as the summaries ask for them: the same routing as every answer (the user's choice of quick or deliberate and the preferred model, "Keep questions on this PC"),
 * and one provider only, with no other taking over, so that the words of a document go to the model that was named to the user and nowhere else.
 */
import { routeOf, type ChatRunner } from '../../../../ai/chatRunner';
import type { Registry } from '../../../../ai/registry';
import type { Settings } from '@shared/settings';
import type { SummaryModels } from './engine';

export function createSummaryModels(deps: {
  registry: Pick<Registry, 'list'>;
  chat: Pick<ChatRunner, 'run'>;
  settings: () => Settings;
}): SummaryModels {
  return {
    choose(localOnly) {
      const routed = routeOf(deps.registry.list(), deps.settings().ai, { localOnly });
      return routed.ok ? (routed.providers[0] ?? null) : null;
    },
    run: (request, signal, model) =>
      deps.chat.run(request, signal, { only: model.id, localOnly: model.local }),
  };
}
