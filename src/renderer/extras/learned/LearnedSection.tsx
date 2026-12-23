import { useState, type ReactNode } from 'react';
import { Button } from '@renderer/components/Button';
import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useController, useSettingsStore, useView } from '@renderer/settings/context';
import { patchOf } from '@renderer/settings/lib/patch';
import { InlineNotice } from '@renderer/settings/ui/InlineNotice';
import { LearnedBody } from './LearnedBody';
import { EXPIRE_DAYS } from './words';

/** One switch of what is learned: it shows what the app has, and says next to the switch when the change could not be saved to the disk. */
function useLearnSwitch(field: 'learn' | 'suggestions'): {
  change: (on: boolean) => void;
  notice: ReactNode;
} {
  const controller = useController();
  const problem = useSettingsStore((state) => state.saveFailures[`memory.${field}`]);
  return {
    change: (on) => {
      void controller.save(patchOf('memory', field, on));
    },
    notice:
      problem === undefined ? undefined : <InlineNotice tone="danger">{problem}</InlineNotice>,
  };
}

/** The list, or (while learning is off) that it is off, with a way to look at what was kept: it is not read before the user asks. */
function LearnedList() {
  const { memory } = useView();
  const [looking, setLooking] = useState(false);
  if (memory.learn || looking) return <LearnedBody off={!memory.learn} focusOnMount={looking} />;
  return (
    <section
      aria-label="What Beekeeper learned"
      className="bk-glass-card flex flex-col gap-3 rounded-card px-4 py-3"
    >
      <p className="text-[13px] leading-5 text-fg-muted">
        Learning is off, and this page does not read what was kept.
      </p>
      <div>
        <Button size="sm" onClick={() => setLooking(true)}>
          Show what was learned
        </Button>
      </div>
    </section>
  );
}

/**
 * What Beekeeper learns from how it is used (Settings > Memory): the switch, which is off until it is turned on, and what was learned, which can be looked at and forgotten also
 * while the switch is off. It is kept apart for each state of the switch, so that each change of it begins afresh.
 */
export function LearnedSection() {
  const { memory } = useView();
  const learn = useLearnSwitch('learn');
  const suggest = useLearnSwitch('suggestions');
  return (
    <>
      <SettingsGroup>
        <ToggleRow
          label="Learn from how I use Beekeeper"
          description="How tasks went and what you open. Stays on this PC."
          more={`Beekeeper keeps a short record of how each task ended (the kinds of work, the steps, whether it worked and how long it took), counts how often you open each app, which app you pick when it asks which one you meant and which of your folders hold the files that it opens for you. Once a day it folds the records of old tasks into totals for their month and forgets the counts of apps and folders that you used more than ${EXPIRE_DAYS} days before the latest thing that it counted, and it lists what it did. It never keeps what you asked or what anything said, and none of it leaves this PC.`}
          checked={memory.learn}
          onChange={learn.change}
          below={learn.notice}
        />
        <ToggleRow
          label="Suggest things based on what Beekeeper learned"
          description="At most one hint a day."
          more="Now and then, when the bar is open and you are not doing anything, Beekeeper says that it noticed something about how you open apps, and where you decide what to do with it. It says nothing of what it noticed (no app, no word, no number), keeps no word of it and changes nothing by itself. It comes at most once a day, never while a task runs, in a private session or in read-only mode, and not at all while learning is off."
          checked={memory.suggestions}
          onChange={suggest.change}
          below={suggest.notice}
        />
      </SettingsGroup>
      <LearnedList key={memory.learn ? 'on' : 'off'} />
    </>
  );
}
