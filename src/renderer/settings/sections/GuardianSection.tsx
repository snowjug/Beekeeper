import { AUTONOMY_LABELS, AUTONOMY_LEVELS } from '@shared/guardian/policy';
import { Button } from '@renderer/components/Button';
import {
  SelectField,
  SettingRow,
  SettingsGroup,
  StatusPill,
  ToggleRow,
} from '@renderer/components/forms';
import { More } from '@renderer/components/More';
import { showToast } from '@renderer/components/Toast';
import { useController, useSetter, useView } from '../context';
import { pluralize } from '../lib/format';
import { CAPABILITY_OPTIONS, isCapabilityMode } from '../lib/guardian';
import { ChoiceRow } from '../ui/ChoiceRow';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { AppRulesGroup } from './guardian/AppRulesGroup';
import { AuditGroup } from './guardian/AuditGroup';
import { PreviewGroup } from './guardian/PreviewGroup';
import { PrivateGroup } from './guardian/PrivateGroup';
import { RollbackGroup } from './guardian/RollbackGroup';

const LOOKS = [
  {
    key: 'screenAccess',
    label: 'Your screen',
    description: 'Windows, titles and what they show.',
  },
  {
    key: 'clipboardAccess',
    label: 'Your clipboard',
    description: 'May hold passwords.',
  },
  {
    key: 'fileAccess',
    label: 'Your files',
    description: 'Never credentials or Beekeeper’s data.',
    more: 'Reading files and folders. Beekeeper’s own data, Windows and the folders that hold credentials can never be read.',
  },
  {
    key: 'diagnosticsAccess',
    label: 'What runs on this PC',
    description: 'Sent to the model that plans the task.',
    more: 'The programs that run, the startup items, the services, the network and the error log, for the PC doctor. What a task reads goes to the model that plans it.',
  },
] as const satisfies ReadonlyArray<{
  key: 'screenAccess' | 'clipboardAccess' | 'fileAccess' | 'diagnosticsAccess';
  label: string;
  description: string;
  more?: string;
}>;

/** A warning that a stop did not end all of what it reached stays longer than a usual toast: it is about something that may still be running. */
const INCOMPLETE_STOP_TOAST_MS = 10_000;

export function GuardianSection() {
  const controller = useController();
  const { guardian, voice } = useView();
  const setGuardian = useSetter('guardian');
  const setVoice = useSetter('voice');
  const hasAllowRule = guardian.appRules.some((rule) => rule.access === 'allow');

  const stopNow = async (): Promise<void> => {
    const result = await controller.run('Could not stop', (bridge) =>
      bridge.invoke('guardian:stop'),
    );
    if (result === undefined) return;
    if (result.incomplete) {
      // What the stop reached was asked to stop, and some of it could not be wound down (the programs of the screen engine, when what they started
      // could not be ended): it may run still, which is not a success, and the next stop tries it again.
      const reached =
        result.cancelled > 0
          ? `${pluralize(result.cancelled, 'thing')} cancelled in ${result.durationMs} ms, but something may still be running.`
          : 'Something may still be running.';
      showToast({
        title: 'Not everything could be stopped',
        message: `${reached} Press Stop now again, and if it stays, restart Beekeeper.`,
        tone: 'warning',
        durationMs: INCOMPLETE_STOP_TOAST_MS,
      });
      return;
    }
    showToast({
      title:
        result.cancelled > 0
          ? `Stopped: ${pluralize(result.cancelled, 'thing')} cancelled in ${result.durationMs} ms`
          : 'Nothing was running',
      tone: 'success',
    });
  };

  return (
    <SectionPage section="guardian">
      <InlineNotice icon="lock">
        Every step an agent takes goes through Guardian.
        <More about="Guardian">
          Guardian sits in front of every step an agent takes on your PC. It is code, not a prompt:
          a model can ask, only Guardian can allow. The agent features in Settings &gt; AI (planning
          tasks, using the screen) start off; these settings decide what they may do, and &ldquo;Try
          it&rdquo; below shows what Guardian would do.
        </More>
      </InlineNotice>

      <SettingsGroup
        title="How much Beekeeper may do on its own"
        footer="Sending, deleting and paying always ask first."
        more="Whatever you pick, a step that sends, deletes, pays or powers off always asks first."
      >
        {AUTONOMY_LEVELS.map((level) => (
          <ChoiceRow
            key={level}
            title={AUTONOMY_LABELS[level].label}
            description={AUTONOMY_LABELS[level].description}
            badge={level === 'ask' ? <StatusPill tone="info">Default</StatusPill> : undefined}
            choice={{
              group: 'guardian-autonomy',
              value: level,
              selected: guardian.autonomy === level,
              onSelect: () => setGuardian('autonomy', level),
            }}
          >
            {level === 'allow-list' && guardian.autonomy === level && !hasAllowRule ? (
              <InlineNotice tone="warning">
                No program is allowed yet, so every step still asks. Allow one under Apps below.
              </InlineNotice>
            ) : null}
          </ChoiceRow>
        ))}
      </SettingsGroup>

      <SettingsGroup title="Read-only mode">
        <ToggleRow
          label="Observe and answer, never act"
          description="Agents answer but change nothing."
          more="Agents can look (within the permissions below) and answer, but every step that would change something is refused. The commands you speak or type follow the same rule: those that only look or answer (the time, a calculation, your notes) still work, and those that change something (opening or closing an app, a timer or a note, the volume, a web search) are refused."
          checked={guardian.readOnly}
          onChange={(on) => setGuardian('readOnly', on)}
        />
      </SettingsGroup>

      <SettingsGroup title="Microphone">
        <ToggleRow
          label="Allow the microphone"
          description="Off: nothing opens it."
          more="The wake word, push to talk, dictation and the microphone tests use it. Off, Beekeeper does not open the microphone at all and lets go of what it has open. Reading answers aloud still works."
          checked={voice.microphoneAllowed}
          onChange={(on) => setVoice('microphoneAllowed', on)}
        />
      </SettingsGroup>

      <SettingsGroup
        title="What agents may look at"
        more="“Ask for each task” asks once at the start of a task and remembers the answer for that task only."
      >
        {LOOKS.map((look) => (
          <SettingRow
            key={look.key}
            label={look.label}
            description={look.description}
            more={'more' in look ? look.more : undefined}
          >
            <SelectField
              label={`${look.label}: what agents may do`}
              value={guardian[look.key]}
              options={CAPABILITY_OPTIONS}
              onChange={(value) => {
                if (isCapabilityMode(value)) setGuardian(look.key, value);
              }}
            />
          </SettingRow>
        ))}
      </SettingsGroup>

      <SettingsGroup title="What agents read">
        <ToggleRow
          label="Hide passwords and card numbers from tasks"
          description="Hidden before any model sees them."
          more="What a task reads (the words on your screen, a file, a note, what another bee found) has its passwords, card numbers, keys and ID numbers replaced by a label such as “[card number hidden]” before any language model sees it. Your screen and your files are not changed, and e-mail addresses and phone numbers are left as they are. On a picture of the screen that a task takes, the lines where one was read are painted over before the picture is sent, and a picture that cannot be checked is not sent; what the reading misses or misreads stays on it. Off, a task reads everything as it always did."
          checked={guardian.hideSecrets}
          onChange={(on) => setGuardian('hideSecrets', on)}
        />
      </SettingsGroup>

      <SettingsGroup title="Pictures you take">
        <ToggleRow
          label="Black out sensitive programs"
          description="Covers password managers and terminals."
          more="Screenshots, Capture Studio and Circle to Search paint over the windows of the programs that are never touched: password managers and terminals, and those that your rules below say never. Such a window is blacked out whole, also where another window lies over it (that one may be see-through). If Windows cannot say which windows are open, no picture is taken. Tasks never see these windows, with this switch or without it."
          checked={guardian.coverInCaptures}
          onChange={(on) => setGuardian('coverInCaptures', on)}
        />
      </SettingsGroup>

      <AppRulesGroup />

      <PreviewGroup />

      <SettingsGroup
        title="Emergency stop"
        more="Esc and the stop command do the same: they end everything that is running for you, at once, without asking a model."
      >
        <SettingRow label="Stop everything now" description="Esc does the same.">
          <Button size="sm" variant="danger" icon="stop" onClick={() => void stopNow()}>
            Stop now
          </Button>
        </SettingRow>
      </SettingsGroup>

      <PrivateGroup />

      <RollbackGroup />

      <AuditGroup />
    </SectionPage>
  );
}
