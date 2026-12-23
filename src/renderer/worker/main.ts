import { failureForLog } from '@shared/failure';
import { getBridge } from '@renderer/lib/bridge';
import { WakeWorker } from './WakeWorker';

const bridge = getBridge('worker');
const worker = new WakeWorker(bridge);

/** What a crash tells the log: the kind of failure and where it came from, never its message or its stack. */
function report(error: Error, scope: string): void {
  void bridge
    .invoke('app:log', { level: 'error', scope, message: failureForLog(error) })
    .catch(() => undefined);
}

window.addEventListener('error', (event) =>
  report(event.error instanceof Error ? event.error : new Error(event.message), 'window.onerror'),
);
window.addEventListener('unhandledrejection', (event) =>
  report(
    event.reason instanceof Error ? event.reason : new Error(String(event.reason)),
    'unhandledrejection',
  ),
);

bridge.on('worker:config', (config) => worker.setConfig(config));
bridge.on('worker:setPaused', ({ paused }) => worker.setPaused(paused));
window.addEventListener('beforeunload', () => worker.dispose());
