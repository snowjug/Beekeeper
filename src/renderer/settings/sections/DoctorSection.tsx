import { useEffect, useState } from 'react';
import { isGuideOnly } from '@shared/guardian/policy';
import { INTERNET_CHECK_HOST } from '@shared/hive/doctor/readings';
import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useController, useSectionUpdater, useSetter, useView } from '../context';
import { hasToolModel } from '../lib/agent';
import { FeatureList, type FeatureItem } from '../ui/FeatureList';
import { InlineNotice } from '../ui/InlineNotice';
import { LinkButton } from '../ui/LinkButton';
import { SectionPage } from '../ui/SectionPage';
import { HealthGroup } from './doctor/HealthGroup';
import { HistoryNotice } from './doctor/HistoryNotice';
import { RememberedGroup } from './doctor/RememberedGroup';

const WHAT_IT_DOES: readonly FeatureItem[] = [
  {
    icon: 'cpu',
    title: 'What it reads',
    text: 'Numbers and names, not your documents or screen.',
    more: 'How busy the processor is, how much of the memory is in use, your drives, how busy they and the graphics processor are, which programs use the most (of the graphics processor too), how this PC is connected to the network (which adapters are up, what Windows says that the connection reaches, whether a proxy is set) and, when you ask why it restarted or crashed, how many times each of a short list of known events was recorded in the System log of Windows in the last 7 days (a shutdown without warning, a blue screen and its stop code, errors of a drive, and so on) and, when you ask what starts with Windows or why it is slow to start, which programs start when you sign in (the name of each, the program that it starts and whether it is turned on) and, when you ask why Windows Update, the sound, a printer or Bluetooth does not work, or which services failed, whether each of a short list of about thirty services of Windows is running, how it is set to start and how many times in the last 7 days Windows recorded that it did not start or ended unexpectedly, and, when you ask why a program keeps crashing or freezing or which programs crashed, the name of each program that crashed or stopped responding in the last 7 days, how often and the code of each crash, from the Application log of Windows (the log of every program and account of this PC), and, when you ask what runs in the background, which programs without a window use much, and whether one runs from a Temp folder or your Downloads folder and has a signature inside its file. It does not read your files, your screen, your browsing, the name of your network, your addresses or anything that you type (of a program without a window that runs from Temp or Downloads, it does look whether its file has a signature inside it). Of the logs it reads only counts, times and, of a crash, the name of the program and the code, never the text of a record, of the startup entries never the command or the path, and of the services never what one runs, the account that it runs as or any service that is not on that list. When you paste or say an error code and ask what it means, it also says so in plain words from a table inside Beekeeper, and reads nothing of your PC for that.',
  },
  {
    icon: 'shield',
    title: 'What it asks first',
    text: 'Before it closes or turns off anything.',
    more: 'Looking at your PC is asked once at the start of a task (Guardian: What runs on this PC), and closing a program, or turning off one of the entries of your own startup list, is always asked, with what it would do and what it may cost you.',
  },
  {
    icon: 'check',
    title: 'How it checks',
    text: 'Measures again after a fix.',
    more: 'After a fix it measures again and says whether the figures moved. When it did not help, or it cannot tell, it says that and does not claim a result. Turning off a startup entry cannot be measured now, so it says only what it read back, and that the next sign-in was not measured.',
  },
  {
    icon: 'lock',
    title: 'What it never touches',
    text: 'Windows, security software and Beekeeper.',
    more: 'Windows itself (including File Explorer and the desktop), security software and Beekeeper. A program is asked to close first, the way its own window does; ending one by force is a separate question. Of what starts with Windows it can only turn off, with the switch that Task Manager has, an entry of your own list for a short list of programs that you open yourself (Spotify, Steam and the like): nothing is deleted, and the entries of all accounts are never changed.',
  },
  {
    icon: 'sparkle',
    title: 'Where what it finds goes',
    text: 'To the model that plans the task.',
    more: 'To the language model that plans the task: with a model in the cloud it leaves this PC, with one on this PC it does not. What it finds is forgotten when the task ends, when you switch the doctor off, and half an hour after it was found, and a task that goes on after that does not give it to a model again. What the answer of the task says of it stays with the finished task, in memory only (the last ten tasks, and none in a private session), until Beekeeper ends. A diagnostic report is written only when you ask for one, to Documents\\Beekeeper\\Reports, and stays there until you delete it.',
  },
  {
    icon: 'wifi',
    title: 'What it asks on the internet',
    text: 'Nothing, unless you turn it on.',
    more: `Nothing, unless you switch on “Let the check test the internet too”: then, when you say that the internet does not work, the check asks your router to answer and one address of Microsoft, the one that Windows itself uses to tell whether you are online (${INTERNET_CHECK_HOST}), for its name and a small page. It sends nothing of yours, and no other address is ever asked.`,
  },
];

/** The PC doctor: whether tasks may check this PC for what slows it down, and say what to do about it. */
export function DoctorSection() {
  const controller = useController();
  const { doctor, ai, guardian } = useView();
  const setDoctor = useSetter('doctor');
  const updateDoctor = useSectionUpdater('doctor');
  // Counts the forgettings on this page: what a check showed before one goes with what was forgotten.
  const [forgotten, setForgotten] = useState(0);
  // Counts the turns of what deletes a check: the switches, and Never for what runs on this PC, as the store is told them, since two told at once leave no trace in what is drawn (c-adv 202553 F2).
  const [turns, setTurns] = useState(0);
  useEffect(
    () =>
      controller.store.subscribe((state, previous) => {
        const [now, before] = [state.view?.doctor, previous.view?.doctor];
        const never = (view: typeof state.view): boolean =>
          view?.guardian.diagnosticsAccess === 'deny';
        if (
          now?.enabled !== before?.enabled ||
          now?.history !== before?.history ||
          now?.remember !== before?.remember ||
          never(state.view) !== never(previous.view)
        ) {
          setTurns((count) => count + 1);
        }
      }),
    [controller],
  );

  return (
    <SectionPage section="doctor">
      <SettingsGroup
        title="PC doctor"
        footer="Everything it does goes through Guardian. Esc stops it."
        more="Every look that a task takes at your PC, every program that it closes and every startup entry that it turns off goes through Guardian: the questions, read-only mode, the apps that you never want touched and the audit log all apply, and Esc stops everything. It is off until you turn it on."
      >
        <ToggleRow
          label="Let tasks check this PC"
          description="“My PC is slow”: it finds why, and asks first."
          more="When you say that your PC is slow, or that the internet does not work, a task can look at how busy the PC is and which programs use the most, or at how it is connected, tell you what looks wrong with the figures that it stands on, and offer to close a program that is using a lot, or to turn off a program that you do not need in your own startup list. It changes nothing of your network. Off, tasks have no such tools."
          checked={doctor.enabled}
          onChange={(on) => setDoctor('enabled', on)}
          below={
            doctor.enabled ? (
              <>
                {!ai.agentEnabled ? (
                  <InlineNotice
                    tone="warning"
                    action={
                      <LinkButton onClick={() => controller.navigate('ai')}>Open AI</LinkButton>
                    }
                  >
                    Tasks are off, so this does nothing yet. Turn on “Plan tasks” under AI.
                  </InlineNotice>
                ) : !hasToolModel(ai) ? (
                  <InlineNotice
                    tone="warning"
                    action={
                      <LinkButton onClick={() => controller.navigate('ai')}>Open AI</LinkButton>
                    }
                  >
                    No model that can use tools is switched on (AI &gt; Language models).
                  </InlineNotice>
                ) : null}
                {guardian.diagnosticsAccess === 'deny' ? (
                  <InlineNotice
                    tone="warning"
                    action={
                      <LinkButton onClick={() => controller.navigate('guardian')}>
                        Open Guardian
                      </LinkButton>
                    }
                  >
                    Guardian is set to Never for “What runs on this PC”, so a task cannot look at
                    your PC.
                  </InlineNotice>
                ) : null}
                {isGuideOnly(guardian) ? (
                  <InlineNotice icon="info">
                    {guardian.autonomy === 'suggest'
                      ? '“Suggest only” is on in Guardian'
                      : 'Read-only mode is on in Guardian'}
                    , so it will not close anything for you.
                  </InlineNotice>
                ) : null}
              </>
            ) : undefined
          }
        />
        {doctor.enabled ? (
          <ToggleRow
            label="Let the check test the internet too"
            description="Pings your router and one Microsoft address."
            more={`When you say that the internet does not work, the check can also ask your router to answer, look up the name of ${INTERNET_CHECK_HOST} (the address that Windows itself uses to tell whether you are online) and fetch a small page from it. Microsoft sees this PC’s internet address and the time, as it does for Windows itself; nothing of yours is sent. Off, the check only reads what Windows already knows and sends nothing.`}
            checked={doctor.internetChecks}
            onChange={(on) => setDoctor('internetChecks', on)}
          />
        ) : null}
        {doctor.enabled ? (
          <ToggleRow
            label="Remember what the doctor finds"
            description="Notices when a problem comes back."
            more="On this PC, sealed for your Windows account, Beekeeper notes which kinds of problem your checks found and on what day (never a figure), and, when closing a program was measured to help, that program’s name; it says when a problem comes back, and what helped before. What is said of it goes with the rest of what a check found to the model that plans the task, a model in the cloud too. Nothing is noted or said in a private session."
            checked={doctor.remember}
            onChange={(on) => setDoctor('remember', on)}
          />
        ) : null}
        {doctor.enabled ? (
          <ToggleRow
            label="Tell me when something needs attention"
            description="At most one silent notice a day."
            more="While Beekeeper runs, it looks once a minute at how busy the processor is, how much memory is in use and how much room the drive of Windows has (no program and no file), and shows a silent notice when one of them has been at the level of a problem for a few minutes: at most one a day, and one of each kind a week. No model takes part and nothing is sent. Not in a private session, while what runs on this PC is set to Never, or while focus mode asks for quiet."
            checked={doctor.monitor && doctor.notify}
            onChange={(on) => updateDoctor({ monitor: on, notify: on })}
          />
        ) : null}
        {doctor.enabled ? (
          <ToggleRow
            label="Keep a history of how busy this PC is"
            description={`Keeps only a few numbers, for ${doctor.historyDays.toString()} days.`}
            more={`While Beekeeper runs, it looks once a minute at how busy the processor is, how much memory is in use and how much room the drive of Windows has (no program and no file), and keeps only those numbers, ten minutes at a time, on this PC and sealed for your Windows account, for ${doctor.historyDays.toString()} days. A check of your PC then says what kept happening, such as memory that was often almost full, and that goes with the rest of what a check found to the model that plans the task, a model in the cloud too. Turning this or the doctor off deletes the history. Nothing is looked at while the screen is locked, in a private session or while what runs on this PC is set to Never.`}
            checked={doctor.history}
            onChange={(on) => setDoctor('history', on)}
          />
        ) : null}
        <HistoryNotice />
      </SettingsGroup>

      {doctor.enabled ? (
        <HealthGroup
          // A turn of a switch, Never or a forgetting begins the check anew: what was found before, or is still being found, is let go (c-cor 192159 F1).
          generation={`${turns.toString()} ${forgotten.toString()}`}
        />
      ) : null}

      <RememberedGroup
        on={doctor.enabled && doctor.remember}
        onForget={() => setForgotten((count) => count + 1)}
      />

      <SettingsGroup title="What it does and does not do">
        <FeatureList items={WHAT_IT_DOES} />
      </SettingsGroup>
    </SectionPage>
  );
}
