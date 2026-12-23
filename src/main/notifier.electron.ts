/**
 * The notifier over the notices of the PC (Electron's `Notification`): silent, as every notice of Beekeeper is. This is the one place that makes one (a test fails for any other); everything else sends its
 * notices through `Notifier.notify` with a kind (see `notifier.ts`).
 */
import { Notification } from 'electron';
import type { Logger } from '@shared/logger';
import { createNotifier, type Notifier } from './notifier';

/** How many notices that can be clicked are kept: Electron may collect one that nothing holds, and a click on it, from the notification centre later, would be lost. */
const KEPT_NOTICES = 32;

export function createElectronNotifier(logger?: Logger): Notifier {
  const clickable: Notification[] = [];
  return createNotifier({
    supported: () => Notification.isSupported(),
    show: ({ title, body, onClick }) => {
      const notification = new Notification({ title, body, silent: true });
      if (onClick !== undefined) {
        notification.on('click', onClick);
        clickable.push(notification);
        if (clickable.length > KEPT_NOTICES) clickable.shift();
      }
      notification.show();
    },
    ...(logger === undefined ? {} : { logger }),
  });
}
