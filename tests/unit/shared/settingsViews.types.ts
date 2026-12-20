/**
 * Checked by the compiler, never run: a window is given a part of the settings, and what it is not given cannot be read
 * either. A line that must not compile says so with `@ts-expect-error`; if the window could read that field after all, the
 * directive would be unused and the type check would fail.
 */
import type { Bridge } from '@shared/ipc/bridge';

export async function theBarIsGivenNoKeyNoInstructionAndNoRule(
  bar: Bridge<'assistant'>,
): Promise<void> {
  const given = await bar.invoke('settings:get');
  void given.voice.ttsRate;
  void given.hotkeys.assistant;
  void given.keysSaved.speechKey;
  // @ts-expect-error the hint of a key is not given to the bar
  void given.secrets;
  // @ts-expect-error nor the standing instructions
  void given.ai.instructions;
  // @ts-expect-error nor the addresses of the models
  void given.ai.llmProviders;
  // @ts-expect-error nor the policy of Guardian
  void given.guardian;
  // @ts-expect-error nor the fields of the voice that it does not use
  void given.voice.wakePhrase;
  bar.on('settings:changed', (view) => {
    void view.voice.sttEngine;
    // @ts-expect-error what the bar is sent has no hint of a key either
    void view.secrets;
  });
}

export async function onlyTheSettingsWindowIsToldWhereTheDataOfTheUserIsKept(
  bar: Bridge<'assistant'>,
  settings: Bridge<'settings'>,
): Promise<void> {
  const told = await bar.invoke('app:info');
  void told.version;
  void told.theme;
  // @ts-expect-error the folder of the data holds the name of the user: the bar is not told it
  void told.userDataPath;
  const whole = await settings.invoke('app:info');
  void whole.userDataPath;
}

export async function theOnboardingWindowIsGivenItsVoiceAndItsHotkeys(
  onboarding: Bridge<'onboarding'>,
): Promise<void> {
  const saved = await onboarding.invoke('settings:update', { voice: { pushToTalk: true } });
  void saved.voice.micDeviceId;
  void saved.voice.wakePhrase;
  void saved.hotkeys.capture;
  // @ts-expect-error the answer to a change is the part that the window is given, as for any other question
  void saved.ai;
}

export function aWindowThatReadsNoSettingCannotAskForThemNorBeToldOfThem(
  worker: Bridge<'worker'>,
): void {
  // @ts-expect-error settings:get is a channel of the windows that read the settings, and the worker is not one
  void worker.invoke('settings:get');
  // @ts-expect-error nor is the news that they changed
  worker.on('settings:changed', () => undefined);
}

export async function theSettingsWindowIsGivenAllOfIt(settings: Bridge<'settings'>): Promise<void> {
  const whole = await settings.invoke('settings:get');
  void whole.secrets.llmKeys;
  void whole.ai.instructions;
  void whole.guardian.appRules;
  const keyed = await settings.invoke('ai:setKey', { name: 'speech', value: 'a key' });
  void keyed.secrets.speechKey;
  settings.on('settings:changed', (view) => {
    void view.secrets.openAiKey;
  });
}

export async function theOnboardingWindowSendsOnlyTheFieldsThatItsPageChanges(
  onboarding: Bridge<'onboarding'>,
  settings: Bridge<'settings'>,
): Promise<void> {
  await onboarding.invoke('settings:update', { voice: { wakeWord: true, language: 'hi' } });
  // @ts-expect-error the page does not change the microphone
  await onboarding.invoke('settings:update', { voice: { micDeviceId: 'a-microphone' } });
  // @ts-expect-error nor the phrase that wakes Beekeeper, which it only shows
  await onboarding.invoke('settings:update', { voice: { wakePhrase: 'okay hive' } });
  // @ts-expect-error nor the standing instructions
  await onboarding.invoke('settings:update', { ai: { instructions: 'be brief' } });
  // @ts-expect-error nor the policy of Guardian
  await onboarding.invoke('settings:update', { guardian: { appRules: [] } });
  await settings.invoke('settings:update', {
    ai: { instructions: 'be brief' },
    guardian: { appRules: [] },
  });
}

export async function theWelcomeWindowCannotChangeTheShortcuts(
  onboarding: Bridge<'onboarding'>,
  settings: Bridge<'settings'>,
): Promise<void> {
  // @ts-expect-error hotkeys:set is a channel of Settings alone
  await onboarding.invoke('hotkeys:set', { id: 'assistant', accelerator: 'Ctrl+Alt+K' });
  await settings.invoke('hotkeys:set', { id: 'assistant', accelerator: 'Ctrl+Alt+K' });
}
