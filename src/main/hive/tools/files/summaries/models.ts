/**
 * The models of the app as the summaries ask for them: the same routing as every answer (the user's choice of quick or deliberate and the preferred model, "Keep questions on this PC"),
 * and one provider only, with no other taking over, so that the words of a document go to the model that was named to the user and nowhere else.
 */
import type { ChatRunner } from '../../../../ai/chatRunner';
import type { SummaryModels } from './engine';

export function createSummaryModels(deps: {
  chat: Pick<ChatRunner, 'first' | 'run'>;
}): SummaryModels {
  return {
    choose: (localOnly) => deps.chat.first({ localOnly }),
    run: (request, signal, model) =>
      deps.chat.run(request, signal, { only: model.id, localOnly: model.local }),
  };
}
