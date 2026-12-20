import { failureForLog } from '@shared/failure';
import type { Bridge } from '@shared/ipc/bridge';

export type OnboardingBridge = Bridge<'onboarding'>;

/**
 * Forwards renderer crashes to the main-process log as the kind of failure they were and where they came from, never
 * with their message or their stack: the log stays on the disk. Logging itself must never throw or reject.
 */
export function createErrorReporter(
  bridge: OnboardingBridge,
): (error: Error, scope: string) => void {
  return (error, scope) => {
    void bridge
      .invoke('app:log', { level: 'error', scope, message: failureForLog(error) })
      .catch(() => undefined);
  };
}

/** Records a non-fatal IPC failure (the UI already shows its own friendly message): which action, and what kind of failure. */
export function logFailure(bridge: OnboardingBridge, action: string, error: unknown): void {
  void bridge
    .invoke('app:log', {
      level: 'warn',
      scope: 'onboarding',
      message: `${action}: ${failureForLog(error)}`,
    })
    .catch(() => undefined);
}
