import { useView } from '../context';
import { hasModels } from '../lib/routing';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { AgentCard } from './ai/AgentCard';
import { AzureOpenAiCard } from './ai/AzureOpenAiCard';
import { AzureSpeechCard } from './ai/AzureSpeechCard';
import { DriveCard } from './ai/DriveCard';
import { LanguageModelsCard } from './ai/LanguageModelsCard';
import { PersonalityCard } from './ai/PersonalityCard';
import { RoutingCard } from './ai/RoutingCard';
import { SpendingCard } from './ai/SpendingCard';

export function AiSection() {
  const { ai } = useView();
  return (
    <SectionPage section="ai">
      <InlineNotice icon="lock">
        Keys are stored encrypted on this PC (Windows DPAPI via Electron safeStorage) and never
        leave Beekeeper&apos;s main process. Everything works offline without them.
      </InlineNotice>
      <AzureSpeechCard />
      <AzureOpenAiCard />
      <LanguageModelsCard />
      {hasModels(ai) ? (
        <>
          <RoutingCard />
          <PersonalityCard />
          <AgentCard />
          <DriveCard />
          <SpendingCard />
        </>
      ) : null}
    </SectionPage>
  );
}
