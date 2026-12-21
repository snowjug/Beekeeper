import { SelectField, SettingRow, SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useSetter, useView } from '../../context';
import { hasToolModel, minuteOptions, stepOptions, wholeNumber } from '../../lib/agent';
import { InlineNotice } from '../../ui/InlineNotice';

/** Whether Beekeeper plans a request with several steps, and how much one task may take. */
export function AgentCard() {
  const { ai } = useView();
  const setAi = useSetter('ai');

  return (
    <SettingsGroup
      title="Tasks with several steps"
      footer="Every step still goes through Guardian: with the default level Beekeeper asks you before each one, read-only mode and the apps you never want touched apply, and Esc stops everything. It never sends an e-mail: it opens a draft for you to look over. You can pause, change or cancel a task from its card in the bar."
    >
      <ToggleRow
        label="Plan tasks"
        description="When you ask for something that needs more than one step, such as “open the report, then e-mail it to Priya”, Beekeeper works out the steps with a language model that can use tools and does them one at a time. Off, such a request is answered in words, as before."
        checked={ai.agentEnabled}
        onChange={(on) => setAi('agentEnabled', on)}
        below={
          ai.agentEnabled && !hasToolModel(ai) ? (
            <InlineNotice tone="warning">
              No model that can use tools is switched on, so a request like that is answered in
              words. Turn on a model with “Can use tools” under Language models.
            </InlineNotice>
          ) : undefined
        }
      />
      {ai.agentEnabled || ai.agentTeamEnabled ? (
        <ToggleRow
          label="Let bees help"
          description="The Queen may hand one part of a task at a time to another bee: the Worker Bee does things on this PC, the Scout Bee looks things up, the Memory Bee tells what you asked Beekeeper to remember, the Doctor Bee finds out what is wrong with a slow PC (when the PC doctor is on). Each bee has only the tools of its job, and the task card shows which bee took each step. Off, the Queen does every step herself."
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
      <SettingRow
        label="Most steps in a task"
        description="A task stops with a message when it needs more steps than this."
      >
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
      <SettingRow
        label="Most time for a task"
        description="Time spent waiting for you, or while the task is paused, is not counted."
      >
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
