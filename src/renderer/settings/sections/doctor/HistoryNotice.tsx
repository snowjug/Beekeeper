/**
 * A history of how busy this PC is that was to be deleted and could not be (DO-11): said on the page, whether the doctor is on or not, with a way to try again. Nothing of it is used meanwhile.
 */
import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@renderer/components/Toast';
import { useController, useView } from '../../context';
import { InlineNotice } from '../../ui/InlineNotice';
import { LinkButton } from '../../ui/LinkButton';

export function HistoryNotice() {
  const controller = useController();
  const { doctor } = useView();
  const [left, setLeft] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setLeft((await controller.bridge.invoke('doctor:history')).left);
    } catch (error) {
      controller.report('doctor:history', error);
    }
  }, [controller]);

  useEffect(() => {
    void load();
  }, [load, doctor.enabled, doctor.history]);
  useEffect(
    () => controller.bridge.on('doctor:memoryChanged', () => void load()),
    [controller, load],
  );

  const remove = async (): Promise<void> => {
    const result = await controller.run('Could not delete the history', (bridge) =>
      bridge.invoke('doctor:removeHistory'),
    );
    if (result !== undefined) {
      showToast(
        result.ok
          ? { title: 'Deleted', tone: 'success' }
          : { title: 'It could not be deleted yet', tone: 'warning' },
      );
    }
    await load();
  };

  return (
    <>
      {/* There before the warning is, so that a screen reader is told when it comes (c-ui 173820 F2). */}
      <span role="status" className="sr-only">
        {left ? 'Deleting the history did not finish.' : ''}
      </span>
      {left ? (
        <InlineNotice
          tone="warning"
          action={<LinkButton onClick={() => void remove()}>Try again</LinkButton>}
        >
          The history of how busy this PC is could not be deleted completely. Nothing of it is used
          or added to until it is; Beekeeper tries again every hour and when it starts.
        </InlineNotice>
      ) : null}
    </>
  );
}
