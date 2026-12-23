import { useState, type ReactNode } from 'react';
import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useController, useSettingsStore, useView } from '../context';
import { patchOf } from '../lib/patch';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { LearnedSection } from '@renderer/extras/learned/LearnedSection';
import { MemoryBody } from './memory/MemoryBody';
import { MemoryOff } from './memory/MemoryOff';

/**
 * One switch of the memory. It shows what the app has; when the change could not be saved to the disk it is still what the app has
 * (until Beekeeper is started again), and the page says so next to the switch, in place of a toast. The words are kept by the window
 * (see `saveFailures`), so that they are there again when the user comes back from another page.
 */
function useMemorySwitch(key: 'enabled' | 'useWithCloud'): {
  change: (on: boolean) => void;
  notice: ReactNode;
} {
  const controller = useController();
  const problem = useSettingsStore((state) => state.saveFailures[`memory.${key}`]);

  return {
    change: (on) => {
      void controller.save(patchOf('memory', key, on));
    },
    notice:
      problem === undefined ? undefined : <InlineNotice tone="danger">{problem}</InlineNotice>,
  };
}

/** The list, or (while the memory is off) that it is off. It is kept apart for each state of the switch, so that each change of it begins afresh. */
function MemoryList() {
  const { memory } = useView();
  const [looking, setLooking] = useState(false);

  return memory.enabled || looking ? (
    <MemoryBody off={!memory.enabled} focusOnMount={looking} />
  ) : (
    <MemoryOff onShow={() => setLooking(true)} />
  );
}

/** What Beekeeper remembers when it is asked to: the switches (off until the user turns them on), the list, and forgetting. */
export function MemorySection() {
  const { memory, guardian } = useView();
  const remember = useMemorySwitch('enabled');
  const cloud = useMemorySwitch('useWithCloud');

  return (
    <SectionPage section="memory">
      <SettingsGroup>
        <ToggleRow
          label="Remember what I ask Beekeeper to remember"
          description="For example “remember that I like tea”."
          more="Beekeeper keeps only what you ask it to, in your own words. Say “remember that” and then what to remember."
          checked={memory.enabled}
          onChange={remember.change}
          below={remember.notice}
        />
        <ToggleRow
          label="Use my memories when a task is planned in the cloud"
          description="Matching memories go to your cloud model."
          more="When this is on, the memories that fit what you ask are sent with the request to the cloud provider you chose under AI. When it is off, none of them leaves this PC; a model that runs on this PC still gets them."
          checked={memory.useWithCloud}
          onChange={cloud.change}
          below={cloud.notice}
        />
      </SettingsGroup>

      {memory.enabled && guardian.readOnly ? (
        <InlineNotice icon="lock">
          Read-only mode is on in Guardian: nothing new is remembered, but you can forget.
        </InlineNotice>
      ) : null}

      <MemoryList key={memory.enabled ? 'on' : 'off'} />

      <LearnedSection />
    </SectionPage>
  );
}
