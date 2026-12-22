/**
 * `app.ts` is where a live conversation (LV-02) is made and told to end, and no test runs it: so what it must do is read
 * from the file as it is, and a line that is taken out stops the test. The service itself is run by `live.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const app = readFileSync(
  join(resolve(__dirname, '..', '..', '..', '..', '..'), 'src/main/app.ts'),
  'utf8',
).replace(/\s+/gu, ' ');

describe('what the application does with a live conversation', () => {
  it.each([
    ['offers it to the bar', 'registerLiveHandlers(router, live);'],
    ['uses the platform socket', 'connect: connectRealtimeSocket,'],
    [
      'starts only with the bar shown and the screen unlocked',
      'present: () => assistant.isVisible() && !screenLocked,',
    ],
    ['ends it when the bar goes', "if (!visible) live.end('hidden');"],
    ['ends it when the window is lost', "if (role === 'assistant') live.end('hidden');"],
    [
      'ends it on the emergency stop',
      "stop.register({ id: STOP_OPERATIONS.live, cancel: () => (live.end('switched-off') ? 1 : 0) });",
    ],
    [
      'ends it when a private session starts or ends',
      "privateSession.onChange(() => live.end('switched-off'));",
    ],
    ['ends it when the screen locks', "screenLocked = true; live.end('hidden');"],
    ['ends it on sleep', "powerMonitor.on('suspend', () => live.end('hidden'));"],
    [
      'turns the switch off when the sound would go elsewhere',
      'if (liveConsentMoved(next, previous, azureEnv)) { queueMicrotask(() => settings.update({ voice: { liveConversation: false } })); } live.settingsChanged();',
    ],
  ])('%s', (_name, line) => {
    expect(app).toContain(line);
  });
});
