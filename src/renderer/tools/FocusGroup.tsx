import { useEffect, useState, type FormEvent } from 'react';
import type { FocusKeeping, FocusProgramsListing, FocusView } from '@shared/hive/tools/focus/ipc';
import {
  focusKey,
  FOCUS_GROUP_TITLE,
  FOCUS_SWITCH_LABEL,
  hasLetterOrDigit,
  leftWords,
  MAX_FOCUS_APP_NAME,
  MAX_FOCUS_APPS,
} from '@shared/hive/tools/focus/model';
import { ProgramNameSchema } from '@shared/hive/tools/windows/program';
import { WINDOWS_SWITCH_LABEL } from '@shared/hive/tools/windows/words';
import { Button, IconButton } from '@renderer/components/Button';
import { SettingRow, SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useNow } from '@renderer/lib/useNow';
import { useController, useSetter, useView } from '@renderer/settings/context';
import { useToolsSwitch } from './useToolsSwitch';

const MINUTE = 60_000;

const INPUT_CLASS =
  'h-9 min-w-0 rounded-control border border-line bg-sunken px-3 text-[14px] text-fg placeholder:text-fg-faint disabled:opacity-50';

/** What focus does of the windows, in a sentence for the line that says that focus is on. */
const KEEPING_WORDS: Readonly<Record<FocusKeeping, string>> = {
  none: '',
  keeping: 'The programs that were in the list when this focus began are kept minimized.',
  'windows-off': 'Arranging windows is off, so no program is kept minimized.',
  unavailable: 'No program is kept minimized: arranging windows is not there.',
  'cannot-look':
    'The windows cannot be looked at now, so no program is kept minimized for the moment.',
  stopped: 'Keeping windows out of the way was stopped.',
};

/** Why there is no list of the programs that have a window. */
const NO_LIST: Readonly<Record<Extract<FocusProgramsListing, { ok: false }>['reason'], string>> = {
  'windows-off': `Turn on "${WINDOWS_SWITCH_LABEL}" above, so that Beekeeper can see which programs are open.`,
  unavailable: 'Beekeeper cannot look at the windows on this PC.',
  'cannot-look': 'The windows cannot be looked at now. Try again in a moment.',
  'no-windows': 'No program has a window open that can be kept out of the way.',
  stopped: 'The look at the windows was stopped. Try again.',
};

/** Where focus mode stands, as main tells it: null until it has said. A change that main tells of while the first answer is on its way is the newer one. */
function useFocusView(): [FocusView | null, (view: FocusView) => void] {
  const controller = useController();
  const [view, setView] = useState<FocusView | null>(null);
  useEffect(() => {
    let told = false;
    let live = true;
    const off = controller.bridge.on('focus:changed', (next) => {
      told = true;
      setView(next);
    });
    controller.bridge
      .invoke('focus:status')
      .then((answer) => {
        if (live && !told) setView(answer);
      })
      .catch((error: unknown) => controller.report('focus:status', error));
    return () => {
      live = false;
      off();
    };
  }, [controller]);
  return [view, setView];
}

/** The line that says that focus is on: until when, how long is left, what it does of the windows, and the button that ends it. Nothing when it is not on. */
function FocusIsOn({
  view,
  onEnded,
}: {
  view: FocusView | null;
  /** What main says of focus after it was ended: shown even if the change that it tells of is lost. */
  onEnded: (view: FocusView) => void;
}) {
  const controller = useController();
  const now = useNow(MINUTE, view?.active === true, view?.active === true ? view.endsAt : 0);
  if (view === null || !view.active) return null;
  const until = new Date(view.endsAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
  const words = [
    `Until ${until}, ${leftWords(view.endsAt - now)} left.`,
    KEEPING_WORDS[view.keeping],
  ];
  return (
    <SettingRow label="Focus is on" description={words.filter((word) => word !== '').join(' ')}>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          void controller
            .run('Could not end focus mode', (bridge) => bridge.invoke('focus:end'))
            .then((after) => {
              if (after !== undefined) onEnded(after);
            });
        }}
      >
        End focus
      </Button>
    </SettingRow>
  );
}

/** What is wrong with a name that was typed as a program to keep minimized, in words of ours, or null when it is one that can be added. */
function problemWith(
  typed: string,
  apps: readonly string[],
): { name: string } | { problem: string } {
  if (typed.trim() === '') return { problem: 'Type the name of a program.' };
  const parsed = ProgramNameSchema.safeParse(typed);
  if (!parsed.success) {
    return {
      problem:
        'That is not the name of a program: use the name of its file, for example slack, without a path.',
    };
  }
  if (!hasLetterOrDigit(parsed.data)) {
    return { problem: 'That is not the name of a program: it needs a letter or a digit.' };
  }
  if (apps.some((app) => focusKey(app) === focusKey(parsed.data))) {
    return { problem: `${parsed.data} is in the list already.` };
  }
  if (apps.length >= MAX_FOCUS_APPS) {
    return {
      problem: `The list holds ${String(MAX_FOCUS_APPS)} programs at the most. Remove one first.`,
    };
  }
  return { name: parsed.data };
}

type OpenPrograms =
  | { kind: 'closed' }
  | { kind: 'looking' }
  | { kind: 'listed'; programs: readonly string[] }
  | { kind: 'none'; message: string };

function AddProgram({ apps, onAdd }: { apps: readonly string[]; onAdd: (name: string) => void }) {
  const controller = useController();
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<OpenPrograms>({ kind: 'closed' });

  const add = (event: FormEvent): void => {
    event.preventDefault();
    if (keep(typed)) setTyped('');
  };

  /** Adds a program to the list, or says why it cannot be: typed and picked names are held to the same rules. */
  const keep = (name: string): boolean => {
    const checked = problemWith(name, apps);
    if ('problem' in checked) {
      setProblem(checked.problem);
      return false;
    }
    setProblem(null);
    onAdd(checked.name);
    return true;
  };

  const look = async (): Promise<void> => {
    setOpen({ kind: 'looking' });
    try {
      const listing = await controller.bridge.invoke('focus:programs');
      setOpen(
        listing.ok
          ? { kind: 'listed', programs: listing.programs }
          : { kind: 'none', message: NO_LIST[listing.reason] },
      );
    } catch (error) {
      controller.report('focus:programs', error);
      setOpen({ kind: 'none', message: 'The windows could not be asked. Try again in a moment.' });
    }
  };

  const named = new Set(apps.map(focusKey));
  const offered =
    open.kind === 'listed' ? open.programs.filter((name) => !named.has(focusKey(name))) : [];

  return (
    <SettingRow
      label="Add a program"
      description="The file name without .exe, e.g. winword."
      more={
        <>
          Use the name of the program&apos;s file without .exe: slack, discord, outlook, winword for
          Word. It must be the whole name: &quot;word&quot; is not &quot;winword&quot;. A change to
          this list applies the next time that focus starts.
        </>
      }
      stacked
      below={
        <>
          {problem === null ? null : (
            <p role="alert" className="text-[12.5px] leading-[18px] text-danger">
              {problem}
            </p>
          )}
          {open.kind === 'none' ? (
            <p role="status" className="text-[12.5px] leading-[18px] text-fg-muted">
              {open.message}
            </p>
          ) : null}
          {open.kind === 'listed' && offered.length === 0 ? (
            <p role="status" className="text-[12.5px] leading-[18px] text-fg-muted">
              Every program that is open is in the list already.
            </p>
          ) : null}
          {offered.length > 0 ? (
            <div role="group" aria-label="Open programs" className="flex flex-wrap gap-2 pt-1">
              {offered.map((name) => (
                <Button
                  key={name}
                  size="sm"
                  variant="secondary"
                  icon="plus"
                  wrap
                  className="max-w-full"
                  aria-label={`Add ${name}`}
                  onClick={() => keep(name)}
                >
                  {name}
                </Button>
              ))}
            </div>
          ) : null}
        </>
      }
    >
      <form onSubmit={add} className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          aria-label="Program to keep minimized"
          placeholder="Program, e.g. slack"
          value={typed}
          maxLength={MAX_FOCUS_APP_NAME}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setTyped(event.target.value)}
          className={`${INPUT_CLASS} w-[220px]`}
        />
        <Button type="submit" size="sm" variant="primary" icon="plus">
          Add program
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={open.kind === 'looking'}
          onClick={() => void look()}
        >
          Choose from open programs
        </Button>
      </form>
    </SettingRow>
  );
}

/** Settings > Tools > Focus (TO-16): the switch of focus mode, where it stands while it is on, and the programs whose windows it keeps minimized. */
export function FocusGroup() {
  const { tools } = useView();
  const setTools = useSetter('tools');
  const start = useToolsSwitch('focus');
  const [view, setView] = useFocusView();
  const apps = tools.focusApps;

  return (
    <SettingsGroup
      title={FOCUS_GROUP_TITLE}
      more="Off until you turn it on. Focus mode keeps nothing on your disk: what it holds back is only counted and dropped, and it is over when you quit Beekeeper. The programs that you name here are saved in your settings, and nothing else of it is."
    >
      <ToggleRow
        label={FOCUS_SWITCH_LABEL}
        description="“Focus for 25 minutes”"
        more={
          'Say "focus for 25 minutes" in the bar. For that time Beekeeper holds back the notices of its own that arrive by themselves (an update that is ready, for example) ' +
          `and keeps the windows of the programs below minimized (that also needs "${WINDOWS_SWITCH_LABEL}"). ` +
          'It always ends by itself, in at most 8 hours, and "end focus" ends it at once. It does not switch on the Do Not Disturb of Windows: that is in Settings > System > Notifications. ' +
          'In a task, how long is left and the programs that are kept minimized are given to the AI model that plans the task (a model on this PC, or the one in the cloud that you chose under AI).'
        }
        checked={tools.focus}
        onChange={start.change}
        below={start.notice}
      />
      <FocusIsOn view={view} onEnded={setView} />
      {apps.length === 0 ? (
        <SettingRow label="No programs named" description="Only notices are held back." />
      ) : (
        apps.map((app) => (
          <SettingRow key={focusKey(app)} label={app}>
            <IconButton
              icon="trash-can"
              size="sm"
              label={`Remove ${app} from the list`}
              onClick={() =>
                setTools(
                  'focusApps',
                  apps.filter((one) => one !== app),
                )
              }
            />
          </SettingRow>
        ))
      )}
      <AddProgram apps={apps} onAdd={(name) => setTools('focusApps', [...apps, name])} />
    </SettingsGroup>
  );
}
