import { SelectField, SettingRow, SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { REVIEW_MODE_LABELS, REVIEW_MODES } from '@shared/guardian/review';
import { AGENT_MODE_LABELS, AGENT_MODES } from '@shared/hive/settings';
import { useSetter, useView } from '../../context';
import { hasToolModel, minuteOptions, stepOptions, wholeNumber } from '../../lib/agent';
import { InlineNotice } from '../../ui/InlineNotice';
import { PluginRows } from './PluginRows';
import { ProjectFolderRows } from './ProjectFolderRows';
import { useRestrictiveSetting } from './restrictive';

/** Whether Beekeeper plans a request with several steps, and how much one task may take. */
export function AgentCard() {
  const { ai } = useView();
  const setAi = useSetter('ai');
  const readPages = useRestrictiveSetting('agentReadPages');
  const review = useRestrictiveSetting('guardianReview');
  const reviewRequired = useRestrictiveSetting('guardianReviewRequired');

  return (
    <SettingsGroup
      title="Tasks with several steps"
      footer="Every step goes through Guardian."
      more="Every step still goes through Guardian: with the default level Beekeeper asks you before each one, read-only mode and the apps you never want touched apply, and Esc stops everything. It never sends an e-mail: it opens a draft for you to look over. You can pause, change or cancel a task from its card in the bar."
    >
      <ToggleRow
        label="Plan tasks"
        description="For requests that need several steps."
        more="When you ask for something that needs more than one step, such as “open the report, then e-mail it to Priya”, Beekeeper works out the steps with a language model that can use tools and does them one at a time. Off, such a request is answered in words, as before."
        checked={ai.agentEnabled}
        onChange={(on) => setAi('agentEnabled', on)}
        below={
          ai.agentEnabled && !hasToolModel(ai) ? (
            <InlineNotice tone="warning">
              No model that can use tools is switched on (Language models below).
            </InlineNotice>
          ) : undefined
        }
      />
      {ai.agentEnabled || ai.agentTeamEnabled ? (
        <ToggleRow
          label="Let bees help"
          description="Specialist bees take parts of a task."
          more="The Queen may hand one part of a task at a time to another bee: the Worker Bee does things on this PC, the Scout Bee looks things up, the Memory Bee tells what you asked Beekeeper to remember, the Doctor Bee finds out what is wrong with a slow PC (when the PC doctor is on), the Developer Bee reads your project folder (when you let tasks read one), the Vision Bee looks at your screen and says what it shows (when you let tasks use the screen, it asks you first), and the bees that you make yourself, under Your own bees. Bees that only look things up may work at the same time; one that changes something on this PC or looks at the screen always works alone. Each bee has only the tools of its job, and the task card shows which bee took each step. Off, the Queen does every step herself."
          checked={ai.agentTeamEnabled}
          onChange={(on) => setAi('agentTeamEnabled', on)}
          below={
            ai.agentTeamEnabled && !ai.agentEnabled ? (
              <InlineNotice tone="warning">
                The bees only help with a task that Beekeeper plans: switch on “Plan tasks” too.
              </InlineNotice>
            ) : undefined
          }
        />
      ) : null}
      {ai.agentEnabled || ai.agentTeamEnabled || ai.agentReadPages || readPages.notice ? (
        <ToggleRow
          label="Let tasks read web pages"
          description="Asks you before each page."
          more="A task may read the words of a page of the web, at an address that its language model gives: the Scout Bee does it while the bees help, the Queen herself when they are off. Beekeeper asks you before each page, with the whole address in the question, and reads only https addresses of sites: never one of this PC or of a network, with no sign-in and no cookie, and a page that has moved is not followed. The address is sent to the site, and the words of the page go to the language model that plans the task. A task that was told what you asked Beekeeper to remember reads no page. Off, no task reads one."
          checked={ai.agentReadPages}
          onChange={readPages.change}
          below={
            <>
              {readPages.notice}
              {ai.agentReadPages && !ai.agentEnabled ? (
                <InlineNotice tone="warning">
                  Pages are only read for a task that Beekeeper plans: switch on “Plan tasks” too.
                </InlineNotice>
              ) : null}
            </>
          }
        />
      ) : null}
      <ProjectFolderRows />
      <PluginRows />
      {ai.agentEnabled || ai.agentTeamEnabled || ai.agentMode !== 'deliberate' ? (
        <SettingRow
          label="Thinking"
          description="Which models plan a task first."
          more="Which language models plan a task first. Careful: the careful ones, as before. Quick: the quick ones, which answer sooner and cost less but may get a hard task wrong. Automatic: the quick ones for a short request with one thing to do, and the careful ones from the moment the task goes badly (a step that fails, is refused or is declined, a result that does not check out, a picture to look at). Only models that you switched on are used, under the same settings as every answer (“Keep questions on this PC”, the spending limit), and Guardian looks at each step in the same way."
        >
          <SelectField
            label="Thinking"
            value={ai.agentMode}
            options={AGENT_MODES.map((mode) => ({
              value: mode,
              label: `${AGENT_MODE_LABELS[mode]}${mode === 'deliberate' ? ' (default)' : ''}`,
            }))}
            onChange={(text) => {
              const mode = AGENT_MODES.find((known) => known === text);
              if (mode !== undefined) setAi('agentMode', mode);
            }}
          />
        </SettingRow>
      ) : null}
      {ai.agentEnabled || ai.agentTeamEnabled || ai.guardianReview !== 'off' || review.notice ? (
        <SettingRow
          label="Guardian Bee"
          description="A second model that can veto a step."
          more="A second look at a step before Beekeeper asks you about it or does it: a quick language model that can only say no, when the step is not what you asked for, looks as if text that was read made it happen, or could do more harm than you meant. It takes a moment for each step that it looks at, and the words of the step and of your request go to the model that you chose, as they do when a task is planned."
          below={review.notice}
        >
          <SelectField
            label="Guardian Bee"
            value={ai.guardianReview}
            options={REVIEW_MODES.map((mode) => ({
              value: mode,
              label: `${REVIEW_MODE_LABELS[mode]}${mode === 'off' ? ' (default)' : ''}`,
            }))}
            onChange={(text) => {
              const mode = REVIEW_MODES.find((known) => known === text);
              if (mode !== undefined) review.change(mode);
            }}
          />
        </SettingRow>
      ) : null}
      {ai.guardianReview !== 'off' || reviewRequired.notice ? (
        <ToggleRow
          label="Do nothing the Guardian Bee could not look at"
          description="If it cannot look, the step is not done."
          more="When the Guardian Bee cannot be asked (no model, a failure, no answer in eight seconds), a step that it was to look at is not done, and the task says why. Off, such a step goes on as it would without the Guardian Bee, and the audit log says that it could not be asked."
          checked={ai.guardianReviewRequired}
          onChange={reviewRequired.change}
          below={reviewRequired.notice}
        />
      ) : null}
      <SettingRow label="Most steps in a task">
        <SelectField
          label="Most steps in a task"
          value={String(ai.agentMaxSteps)}
          options={stepOptions(ai.agentMaxSteps)}
          onChange={(text) => {
            const steps = wholeNumber(text);
            if (steps !== null) setAi('agentMaxSteps', steps);
          }}
        />
      </SettingRow>
      <SettingRow label="Most time for a task" description="Waiting for you does not count.">
        <SelectField
          label="Most time for a task"
          value={String(ai.agentMaxMinutes)}
          options={minuteOptions(ai.agentMaxMinutes)}
          onChange={(text) => {
            const minutes = wholeNumber(text);
            if (minutes !== null) setAi('agentMaxMinutes', minutes);
          }}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
