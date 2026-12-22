/**
 * The notifier over the notices of the PC (Electron's `Notification`): silent, as every notice of Beekeeper is. This is the one place that makes one (a test fails for any other); everything else sends its
 * notices through `Notifier.notify` with a kind (see `notifier.ts`).
 */
import { Notification } from 'electron';
import type { Logger } from '@shared/logger';
import { createNotifier, type Notifier } from './notifier';

export function createElectronNotifier(logger?: Logger): Notifier {
  return createNotifier({
    supported: () => Notification.isSupported(),
    show: ({ title, body, onClick }) => {
      const notification = new Notification({ title, body, silent: true });
      if (onClick !== undefined) notification.on('click', onClick);
      notification.show();
    },
    ...(logger === undefined ? {} : { logger }),
  });
}
