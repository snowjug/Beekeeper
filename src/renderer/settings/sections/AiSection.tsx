import { useSettingsStore, useView } from '../context';
import { aiGroupsShown } from '../lib/routing';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { AgentCard } from './ai/AgentCard';
import { AzureOpenAiCard } from './ai/AzureOpenAiCard';
import { AzureSpeechCard } from './ai/AzureSpeechCard';
import { CustomBeesCard } from './ai/CustomBeesCard';
import { DriveCard } from './ai/DriveCard';
import { LanguageModelsCard } from './ai/LanguageModelsCard';
import { PersonalityCard } from './ai/PersonalityCard';
import { RoutingCard } from './ai/RoutingCard';
import { SpendingCard } from './ai/SpendingCard';

export function AiSection() {
  const { ai } = useView();
  const engine = useSettingsStore((store) => store.drive);
  const engineError = useSettingsStore((store) => store.driveError);
  // The screen engine may be on this PC: it is known to be, or its state could not be read, and then only its card
  // says so and offers to try again.
  const engineKept = engine === null ? engineError !== null : engine.state !== 'missing';
  // The words of a change of the bees that was refused are said on their card, so the card stays while they are there (a bee that was removed may be back at the next start).
  const beesFailed = useSettingsStore((store) => store.saveFailures['ai.customBees'] !== undefined);
  const shown = aiGroupsShown(ai, engineKept, beesFailed);
  return (
    <SectionPage section="ai">
      <InlineNotice icon="lock">
        Keys are stored encrypted on this PC (Windows DPAPI via Electron safeStorage) and never
        leave Beekeeper&apos;s main process. Everything works offline without them.
      </InlineNotice>
      <AzureSpeechCard />
      <AzureOpenAiCard />
      <LanguageModelsCard />
      {shown.routing ? <RoutingCard /> : null}
      {shown.personality ? <PersonalityCard /> : null}
      {shown.agent ? <AgentCard /> : null}
      {shown.bees ? <CustomBeesCard /> : null}
      {shown.drive ? <DriveCard /> : null}
      <SpendingCard />
    </SectionPage>
  );
}
