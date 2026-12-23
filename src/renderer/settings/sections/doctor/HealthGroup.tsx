/**
 * The health of this PC on the Doctor page (UX-14, DO-01): figures that are read every few seconds while the page is open and shown, and one check when the user asks for it.
 * Nothing is sent and nothing is offered: to do something about what it says, the user asks in the bar. The figures are not kept, and a check only in memory, for half an hour.
 */
import { useEffect, useRef, useState } from 'react';
import { SEVERITY_WORDS } from '@shared/hive/doctor/describe';
import type {
  HealthCheck,
  HealthRefusal,
  LiveAnswer,
  LiveHealth,
} from '@shared/hive/doctor/health';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { Button } from '@renderer/components/Button';
import { SettingRow, SettingsGroup } from '@renderer/components/forms';
import { formatBytes, formatUptime } from '@renderer/lib/format';
import { useController } from '../../context';
import { InlineNotice } from '../../ui/InlineNotice';

export const LIVE_EVERY_MS = 2000;

export const REFUSALS: Record<HealthRefusal, string> = {
  off: 'The PC doctor is off.',
  'not-allowed': 'Guardian is set to Never for “What runs on this PC”, so nothing is read.',
  busy: 'A check is already running.',
  stopped: 'The check was stopped.',
  failed: 'Your PC could not be read just now.',
};

export function tilesOf(health: LiveHealth): Array<{ label: string; value: string }> {
  const { memory, systemDrive } = health;
  const percent = memory.totalBytes > 0 ? (memory.usedBytes / memory.totalBytes) * 100 : 0;
  return [
    {
      label: 'Processor',
      value: health.cpuPercent === null ? '–' : `${health.cpuPercent.toString()}%`,
    },
    {
      label: 'Memory',
      value: `${Math.round(percent).toString()}% (${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes)})`,
    },
    ...(systemDrive === null
      ? []
      : [
          {
            label: `Drive ${systemDrive.name}`,
            value: `${formatBytes(systemDrive.freeBytes)} free of ${formatBytes(systemDrive.totalBytes)}`,
          },
        ]),
    { label: 'Since start', value: formatUptime(health.uptimeSeconds) },
  ];
}

/** The figures, read again every few seconds while the page is shown; one question at a time. */
export function useLiveHealth(): LiveAnswer | null {
  const controller = useController();
  const [live, setLive] = useState<LiveAnswer | null>(null);
  useEffect(() => {
    let over = false;
    let waiting = false;
    let failing = false;
    const read = async (): Promise<void> => {
      if (waiting || document.visibilityState === 'hidden') return;
      waiting = true;
      try {
        const answer = await controller.bridge.invoke('doctor:live');
        failing = false;
        if (!over) setLive(answer);
      } catch (error) {
        if (!failing) controller.report('doctor:live', error);
        failing = true;
        if (!over) setLive({ ok: false, reason: 'failed' });
      } finally {
        waiting = false;
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), LIVE_EVERY_MS);
    return () => {
      over = true;
      window.clearInterval(timer);
    };
  }, [controller]);
  return live;
}

function CheckResult({ check }: { check: HealthCheck }) {
  if (!check.ok) {
    return <InlineNotice tone="warning">{REFUSALS[check.reason]}</InlineNotice>;
  }
  return (
    <div className="px-4 py-3 text-[13px] leading-5 text-fg [overflow-wrap:anywhere]">
      <p className="font-semibold">
        {check.headline}. Checked at {new Date(check.takenAt).toLocaleTimeString()}.
      </p>
      {check.findings.length > 0 ? (
        <ul className="mt-2 space-y-1.5">
          {check.findings.map((finding) => (
            <li key={finding.title}>
              <span className="font-medium">
                {SEVERITY_WORDS[finding.severity]}: {finding.title}.
              </span>{' '}
              <span className="text-fg-muted">{finding.summary}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {check.figures.length > 0 ? (
        <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-1">
          {check.figures.map((figure) => (
            <div key={figure.label} className="contents">
              <dt className="text-fg-muted [overflow-wrap:anywhere]">{figure.label}</dt>
              <dd className="[overflow-wrap:anywhere]">{figure.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {check.unread.length > 0 ? (
        <p className="mt-2 text-fg-muted">Could not read: {check.unread.join('; ')}.</p>
      ) : null}
      <p className="mt-2 text-fg-muted">
        To do something about it, ask Beekeeper in the bar, for example “my PC is slow”.
      </p>
    </div>
  );
}

/**
 * One check on request. What it found may hold what kept happening and what is remembered, so it is dropped when a private session begins or ends, and one asked for before is not
 * taken after (c-sec 141535 F2, c-adv 144934 F3, c-cor 003640 F1); the page begins this anew when a switch of either turns or the memory is forgotten (c-cor 192159 F1). The main
 * process runs one check at a time, and goes on when the page is left or the window closed: one under way is waited for, and the last one is shown to the page that comes back
 * (c-cor 200833 F1, c-wire 211304 F2, c-cor 215416 F1, c-adv 221155 F2).
 */
function useCheck() {
  const controller = useController();
  // Counts the starts and ends of private sessions that the page was told of.
  const sessions = useRef(0);
  const [check, setCheck] = useState<HealthCheck | null>(null);
  const [checking, setChecking] = useState(false);

  // The state is told only when a private session begins or ends.
  useEffect(
    () =>
      controller.bridge.on('guardian:state', () => {
        sessions.current += 1;
        setCheck(null);
      }),
    [controller],
  );

  useEffect(() => {
    const showWhatWasChecked = async (): Promise<void> => {
      const asked = sessions.current;
      // Under way: the button is busy until it ends. What ended while the page was away is shown too (c-cor 225536 F1).
      const underWay = await controller.bridge.invoke('doctor:checkUnderWay');
      if (underWay) setChecking(true);
      try {
        const result = await controller.bridge.invoke('doctor:pendingCheck');
        // One that was asked for on this page meanwhile is newer.
        if (result !== null && sessions.current === asked) {
          setCheck((current) => current ?? result);
        }
      } finally {
        if (underWay) setChecking(false);
      }
    };
    showWhatWasChecked().catch((error: unknown) => controller.report('doctor:pendingCheck', error));
  }, [controller]);

  // Kept on the page no longer than the main process keeps it, also one that the page was given back (c-ui 000740 F1).
  useEffect(() => {
    if (check === null || !check.ok) return;
    const timer = window.setTimeout(
      () => setCheck(null),
      check.takenAt + THRESHOLDS.offerMs - Date.now(),
    );
    return () => window.clearTimeout(timer);
  }, [check]);

  const run = async (): Promise<void> => {
    const asked = sessions.current;
    setChecking(true);
    let result: HealthCheck | null;
    try {
      result = await controller.bridge.invoke('doctor:check');
      // One is under way that the page did not know of yet: this click waits for that one (c-cor 234035 F1).
      if (!result.ok && result.reason === 'busy') {
        result = await controller.bridge.invoke('doctor:pendingCheck');
      }
    } catch (error) {
      controller.report('doctor:check', error);
      result = { ok: false, reason: 'failed' };
    }
    if (result !== null && sessions.current === asked) setCheck(result);
    setChecking(false);
  };

  return { check, checking, run };
}

/** What a screen reader is told of the check that was asked for, whatever came of it (c-ui 100918 F3). */
function saidOf(result: HealthCheck | null): string {
  if (result === null) return '';
  if (result.ok) return `${result.headline}.`;
  // A refusal of what may be shown is written out above already: what is said of it is short.
  return result.reason === 'off' || result.reason === 'not-allowed'
    ? 'Nothing was read.'
    : REFUSALS[result.reason];
}

/** The button of one check and what it found. */
function OneCheck({ refused }: { refused: boolean }) {
  const { check, checking, run } = useCheck();
  return (
    <>
      <span role="status" className="sr-only">
        {saidOf(checking ? null : check)}
      </span>
      <SettingRow
        label="Check this PC"
        description="Reads the processors, the memory, the drives and the programs that use the most, and says what looks wrong."
      >
        <Button size="sm" disabled={checking} onClick={() => void run()}>
          {checking ? 'Checking…' : 'Check now'}
        </Button>
      </SettingRow>
      {check === null || refused ? null : <CheckResult check={check} />}
    </>
  );
}

/** `generation` changes at a turn of a switch or a forgetting: the check begins anew then, and the figures stay. */
export function HealthGroup({ generation }: { generation: string }) {
  const live = useLiveHealth();
  // Once nothing may be shown (the doctor off, Guardian set to Never), what was found before is not shown either.
  const refused =
    live !== null && !live.ok && (live.reason === 'off' || live.reason === 'not-allowed');

  return (
    <SettingsGroup
      title="Health now"
      footer="The figures are read from this PC while this page is open and are not kept or sent anywhere. What a check found stays in memory for half an hour, so that this page shows it when you come back. Looking here is your own doing, so Guardian asks nothing and records nothing; its Never for “What runs on this PC” holds here too."
    >
      {live === null || live.ok ? (
        <dl className="grid grid-cols-2 gap-3 px-4 py-3">
          {(live === null ? [] : tilesOf(live.health)).map((tile) => (
            <div key={tile.label}>
              <dt className="text-[12px] text-fg-muted">{tile.label}</dt>
              <dd className="text-[14px] font-medium text-fg [overflow-wrap:anywhere]">
                {tile.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <InlineNotice tone="warning">{REFUSALS[live.reason]}</InlineNotice>
      )}
      <OneCheck key={generation} refused={refused} />
    </SettingsGroup>
  );
}
