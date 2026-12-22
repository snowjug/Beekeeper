import { useCallback, useEffect, useState } from 'react';
import { useController } from '../context';

/**
 * Whether the window of Settings is in full screen, as the main process says it (asked for when the page opens, and told of every change after, however it was made: the button, Esc, F11 or Windows), and the
 * way to change it (UX-10). Esc leaves full screen, unless what it was pressed on took it.
 */
export function useFullScreen(): { fullScreen: boolean; setFullScreen: (on: boolean) => void } {
  const controller = useController();
  const [fullScreen, setState] = useState(false);

  useEffect(() => {
    let told = false;
    let live = true;
    const off = controller.bridge.on('window:fullScreenChanged', (next) => {
      told = true;
      setState(next.fullScreen);
    });
    controller.bridge
      .invoke('window:fullScreen', {})
      .then((answer) => {
        if (live && !told) setState(answer.fullScreen);
      })
      .catch((error: unknown) => controller.report('window:fullScreen', error));
    return () => {
      live = false;
      off();
    };
  }, [controller]);

  const setFullScreen = useCallback(
    (on: boolean): void => {
      controller.bridge
        .invoke('window:fullScreen', { on })
        .then((answer) => setState(answer.fullScreen))
        .catch((error: unknown) => controller.report('window:fullScreen', error));
    },
    [controller],
  );

  useEffect(() => {
    if (!fullScreen) return;
    const pressed = (event: globalThis.KeyboardEvent): void => {
      const { key, isComposing, ctrlKey, altKey, metaKey, shiftKey } = event;
      if (key !== 'Escape' || isComposing || ctrlKey || altKey || metaKey || shiftKey) return;
      // What else takes Esc (a question on the page, the put-back of a workflow) says so on the event, in whichever order the listeners run: it is looked at once all of them have had it.
      window.setTimeout(() => {
        if (!event.defaultPrevented) setFullScreen(false);
      }, 0);
    };
    window.addEventListener('keydown', pressed);
    return () => window.removeEventListener('keydown', pressed);
  }, [fullScreen, setFullScreen]);

  return { fullScreen, setFullScreen };
}
