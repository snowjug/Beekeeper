import { describe, expect, it, vi } from 'vitest';
import { windowControlCommand } from '@main/commands/tools/windowControl';
import type { ToolsServices } from '@main/hive/tools/services';
import type { WindowArranger } from '@main/hive/tools/windows/service';
import { createFakeServices, parseContext, runContext } from '../helpers';

const run = async (action: 'close' | 'switch', outcome: unknown) => {
  const windows = {
    close: vi.fn(() => Promise.resolve(outcome)),
    switchTo: vi.fn(() => Promise.resolve(outcome)),
  } as unknown as WindowArranger;
  const slots = action === 'close' ? { action } : { action, name: 'chrome' };
  const context = runContext({
    services: createFakeServices([], { tools: { files: {} as ToolsServices['files'], windows } }),
  });
  return windowControlCommand.run(slots, context);
};

describe('the answers to "close this window" and "switch to"', () => {
  it('puts the bar away at once when it went to the window, so that nothing is taken back from it', async () => {
    expect(await run('switch', { ok: true, app: 'chrome' })).toMatchObject({ closeNow: true });
  });

  it('says what is closed, and why nothing was', async () => {
    expect(await run('close', { ok: true, app: 'notepad' })).toMatchObject({
      speech: 'Closing notepad',
    });
    const refused = await run('switch', { ok: false, reason: 'refused' });
    expect(refused).toMatchObject({ failed: true, speech: 'Windows did not allow it.' });
    expect(refused.closeNow).toBeUndefined();
  });

  it('is what "switch to chrome" is', () => {
    const intent = windowControlCommand.match(
      { raw: 'switch to chrome', text: 'switch to chrome', tokens: ['switch', 'to', 'chrome'] },
      parseContext(),
    );
    expect(intent?.slots).toEqual({ action: 'switch', name: 'chrome' });
  });
});
