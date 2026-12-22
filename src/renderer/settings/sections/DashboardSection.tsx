/**
 * The dashboard (UX-10): what the bees are doing, how the PC is and what Beekeeper keeps, at a glance, each card with a button that opens its page. It reads what the pages read, through the same channels and
 * behind the same switches, and no more: nothing of the memory while the memory is off (nor the words of it while it is on, only how many there are), nothing of the PC while the PC doctor is off.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { HistoryEntry } from '@shared/cards';
import { isTaskFinished } from '@shared/hive/task';
import type { FocusView } from '@shared/hive/tools/focus/ipc';
import type { MemoryState } from '@shared/memory/types';
import { ACCENT_PRESETS } from '@shared/appearance/accent';
import { clockOf, detailOf } from '@renderer/assistant/history/words';
import { Button } from '@renderer/components/Button';
import { SettingsGroup } from '@renderer/components/forms';
import { useStillThere } from '@renderer/tools/useStillThere';
import { useController, useView } from '../context';
import { useHiveActivity } from '../hooks/useHiveActivity';
import { useWorkflowsView } from '../hooks/useWorkflowsView';
import { tabId, type SettingsPage } from '../lib/nav';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { REFUSALS, tilesOf, useLiveHealth } from './doctor/HealthGroup';

/** How many of the newest requests the dashboard lists: the whole list, with its search, is in the bar. */
const RECENT = 5;

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function Card({
  title,
  open,
  children,
}: {
  title: string;
  open: { page: SettingsPage; label: string };
  children: ReactNode;
}) {
  const controller = useController();
  return (
    <SettingsGroup title={title}>
      <div className="flex flex-col items-start gap-3 px-4 py-3 text-[13px] leading-5 text-fg">
        {children}
        <Button
          size="sm"
          onClick={() => {
            controller.navigate(open.page);
            // The button goes with the dashboard: the focus goes to the tab of the page that was opened.
            document.getElementById(tabId(open.page))?.focus();
          }}
        >
          {open.label}
        </Button>
      </div>
    </SettingsGroup>
  );
}

const Muted = ({ children }: { children: ReactNode }) => (
  <p className="text-fg-muted [overflow-wrap:anywhere]">{children}</p>
);

function BeesCard() {
  const { snapshot, failed } = useHiveActivity();
  const running = snapshot?.tasks.filter((task) => !isTaskFinished(task.state)).length ?? 0;
  return (
    <Card title="Bees" open={{ page: 'hive', label: 'Open Hive' }}>
      {failed ? (
        <Muted>Beekeeper could not say what the bees are doing.</Muted>
      ) : snapshot === null ? (
        <Muted>Asking…</Muted>
      ) : (
        <div>
          <p>
            {running === 0
              ? 'No task is running.'
              : `${count(running, 'task is', 'tasks are')} running.`}
          </p>
          <Muted>
            {snapshot.private
              ? 'A private session is on: nothing is recorded.'
              : !snapshot.recording
                ? 'Nothing is recorded while “Save conversation history” is off.'
                : `${count(snapshot.kept, 'task', 'tasks')} recorded since Beekeeper started.`}
          </Muted>
        </div>
      )}
    </Card>
  );
}

function LiveFigures() {
  const live = useLiveHealth();
  if (live === null) return <Muted>Reading…</Muted>;
  if (!live.ok) return <Muted>{REFUSALS[live.reason]}</Muted>;
  return (
    <dl className="grid w-full grid-cols-2 gap-x-3 gap-y-2">
      {tilesOf(live.health).map((tile) => (
        <div key={tile.label}>
          <dt className="text-[12px] text-fg-muted">{tile.label}</dt>
          <dd className="font-medium [overflow-wrap:anywhere]">{tile.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function HealthCard() {
  const { doctor } = useView();
  return (
    <Card title="PC health" open={{ page: 'doctor', label: 'Open Doctor' }}>
      {doctor.enabled ? <LiveFigures /> : <Muted>The PC doctor is off.</Muted>}
    </Card>
  );
}

/** How many things the memory holds, and nothing of what they are. */
function MemoryCount() {
  const controller = useController();
  const [held, setHeld] = useState<{ state: MemoryState; items: number } | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    let told = false;
    const off = controller.bridge.on('memory:changed', (view) => {
      told = true;
      setHeld({ state: view.state, items: view.items.length });
    });
    controller.bridge
      .invoke('memory:view')
      .then((view) => {
        if (live && !told) setHeld({ state: view.state, items: view.items.length });
      })
      .catch((error: unknown) => {
        controller.report('memory:view', error);
        if (live) setHeld('failed');
      });
    return () => {
      live = false;
      off();
    };
  }, [controller]);
  if (held === null) return <Muted>Reading…</Muted>;
  if (held === 'failed' || (held.state !== 'ready' && held.state !== 'absent')) {
    return <Muted>The memory cannot be read now.</Muted>;
  }
  return <p>{count(held.items, 'thing', 'things')} remembered.</p>;
}

function MemoryCard() {
  const { memory } = useView();
  return (
    <Card title="Memory" open={{ page: 'memory', label: 'Open Memory' }}>
      {memory.enabled ? <MemoryCount /> : <Muted>The memory is off.</Muted>}
    </Card>
  );
}

function WorkflowCount() {
  const { view, failed } = useWorkflowsView();
  if (failed) return <Muted>The workflows cannot be read now.</Muted>;
  if (view === null) return <Muted>Reading…</Muted>;
  if (view.state !== 'ready') return <Muted>The workflows cannot be read now.</Muted>;
  return <p>{count(view.workflows.length, 'workflow', 'workflows')} kept.</p>;
}

function WorkflowsCard() {
  const { workflows } = useView();
  return (
    <Card title="Workflows" open={{ page: 'workflows', label: 'Open Workflows' }}>
      {workflows.enabled ? <WorkflowCount /> : <Muted>Workflows are off.</Muted>}
    </Card>
  );
}

function FocusLine() {
  const controller = useController();
  const [focus, setFocus] = useState<FocusView | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const { watch, stillThere } = useStillThere();
  const answer = useRef<HTMLParagraphElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    let live = true;
    let told = false;
    const off = controller.bridge.on('focus:changed', (next) => {
      told = true;
      setFocus(next);
    });
    controller.bridge
      .invoke('focus:status')
      .then((next) => {
        if (live && !told) setFocus(next);
      })
      .catch((error: unknown) => {
        controller.report('focus:status', error);
        if (live && !told) setFocus('failed');
      })
      .finally(() => {
        if (live) setRetrying(false);
      });
    return () => {
      live = false;
      off();
    };
  }, [controller, attempt]);
  // "Try again" goes with the failure: the focus goes to the answer, when the person is still at the button.
  useEffect(() => {
    if (!pressed.current || focus === null || focus === 'failed') return;
    pressed.current = false;
    if (stillThere()) answer.current?.focus();
  }, [focus, stillThere]);

  if (focus === null) return <Muted>Asking…</Muted>;
  if (focus === 'failed') {
    return (
      <InlineNotice
        tone="danger"
        action={
          <Button
            size="sm"
            icon="refresh"
            aria-disabled={retrying ? true : undefined}
            onClick={(event) => {
              if (retrying) return;
              watch(event.currentTarget);
              pressed.current = true;
              setRetrying(true);
              setAttempt((n) => n + 1);
            }}
          >
            {retrying ? 'Trying again...' : 'Try again'}
          </Button>
        }
      >
        Beekeeper could not say whether focus is on.
      </InlineNotice>
    );
  }
  return (
    <p ref={answer} tabIndex={-1}>
      {focus.active ? `Focus is on until ${clockOf(focus.endsAt)}.` : 'Focus is not on.'}
    </p>
  );
}

function FocusCard() {
  const { tools } = useView();
  return (
    <Card title="Focus" open={{ page: 'tools', label: 'Open Tools' }}>
      {tools.focus ? <FocusLine /> : <Muted>Focus mode is off.</Muted>}
    </Card>
  );
}

/** The newest saved requests, read again when they change (a clear, a delete, a task that is over) and when the window is looked at again (a new request is not told). */
function useRecent(): { entries: HistoryEntry[]; total: number } | 'failed' | null {
  const controller = useController();
  const [recent, setRecent] = useState<
    { entries: HistoryEntry[]; total: number } | 'failed' | null
  >(null);
  useEffect(() => {
    let live = true;
    let asks = 0;
    const read = (): void => {
      const ask = (asks += 1);
      controller.bridge
        .invoke('assistant:history', { limit: RECENT })
        .then((list) => {
          // An answer that a newer question overtook is of what was.
          if (live && ask === asks) setRecent(list);
        })
        .catch((error: unknown) => {
          controller.report('assistant:history', error);
          if (live && ask === asks) setRecent('failed');
        });
    };
    const off = controller.bridge.on('assistant:historyChanged', read);
    read();
    window.addEventListener('focus', read);
    return () => {
      live = false;
      off();
      window.removeEventListener('focus', read);
    };
  }, [controller]);
  return recent;
}

function RecentCard() {
  const { privacy } = useView();
  const recent = useRecent();
  return (
    <Card title="Recent requests" open={{ page: 'privacy', label: 'Open Privacy' }}>
      {recent === null ? (
        <Muted>Reading…</Muted>
      ) : recent === 'failed' ? (
        <Muted>The saved requests cannot be read now.</Muted>
      ) : (
        <>
          {recent.entries.length === 0 ? (
            <Muted>No saved requests.</Muted>
          ) : (
            <ul className="w-full space-y-1.5" aria-label="Recent requests">
              {recent.entries.map((entry) => (
                <li key={entry.id} className="min-w-0">
                  <p className="truncate font-medium">{entry.text}</p>
                  <p className="truncate text-[12px] text-fg-muted">
                    {[clockOf(entry.at), detailOf(entry)].filter(Boolean).join(' · ')}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <Muted>
            {count(recent.total, 'request', 'requests')} saved. The whole list, with its search, is
            under the History button of the bar.
          </Muted>
        </>
      )}
      {privacy.saveHistory ? null : (
        <Muted>Nothing new is saved while “Save conversation history” is off.</Muted>
      )}
    </Card>
  );
}

const THEMES = { system: 'Follows Windows', light: 'Light', dark: 'Dark' } as const;

function AppearanceCard() {
  const { general } = useView();
  const accent =
    general.accent === 'custom' ? general.accentCustom : ACCENT_PRESETS[general.accent].label;
  return (
    <Card title="Appearance" open={{ page: 'general', label: 'Open General' }}>
      <p>
        Theme: {THEMES[general.theme]}. Accent color: {accent}.
      </p>
    </Card>
  );
}

export function DashboardSection() {
  return (
    <SectionPage section="dashboard">
      <div className="grid items-start gap-5 [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))]">
        <BeesCard />
        <HealthCard />
        <RecentCard />
        <MemoryCard />
        <WorkflowsCard />
        <FocusCard />
        <AppearanceCard />
      </div>
    </SectionPage>
  );
}
