import { rmSync } from 'node:fs';
import { expect, test } from './fixtures';

interface GlowHooks {
  __beekeeper: {
    services: { system: { takeScreenshot: () => Promise<{ path: string }> } };
    ctx: {
      edgeGlow: {
        show: (display: unknown) => void;
        hide: () => void;
        snapshot: () => {
          active: boolean;
          visible: boolean;
          focusable: boolean;
          clickThrough: boolean;
        };
      };
      trayState: { setMicActive: (active: boolean, holder: string) => void; state: string };
      windows: {
        get: (role: string) => { webContents: { forcefullyCrashRenderer: () => void } } | undefined;
        ensure: (role: string) => unknown;
        destroy: (role: string) => void;
      };
    };
  };
}

test('the edge glow is a click-through overlay that fades in and out', async ({ launched }) => {
  // What the glow page shows, read by the main process: the window is made when it is first shown, and Playwright can miss one made while it runs (its load events and its scripts).
  const glowing = () =>
    launched.app.evaluate(async ({ BrowserWindow }) => {
      const glow = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().includes('/edge-glow/index.html'),
      );
      if (glow === undefined || glow.webContents.isLoading()) return null;
      return (await glow.webContents.executeJavaScript(
        "document.getElementById('frame')?.dataset.active ?? null",
      )) as string | null;
    });

  await launched.app.evaluate(({ screen }) => {
    const hooks = globalThis as unknown as GlowHooks;
    hooks.__beekeeper.ctx.edgeGlow.show(screen.getPrimaryDisplay());
  });
  await expect.poll(glowing, { timeout: 20_000 }).toBe('true');

  const snapshot = () =>
    launched.app.evaluate(() =>
      (globalThis as unknown as GlowHooks).__beekeeper.ctx.edgeGlow.snapshot(),
    );
  const shown = await snapshot();
  expect(shown).toEqual({ active: true, visible: true, focusable: false, clickThrough: true });

  // A screenshot takes the glow off for the picture, and it is back after it (GU-02). The picture is removed: this test leaves nothing on the PC.
  const picture = await launched.app.evaluate(() =>
    (globalThis as unknown as GlowHooks).__beekeeper.services.system.takeScreenshot(),
  );
  rmSync(picture.path, { force: true });
  await expect.poll(snapshot).toMatchObject({ active: true, visible: true });
  await expect.poll(glowing).toBe('true');

  await launched.app.evaluate(() => {
    (globalThis as unknown as GlowHooks).__beekeeper.ctx.edgeGlow.hide();
  });
  await expect.poll(glowing).toBe('false');
  await expect.poll(async () => (await snapshot()).visible, { timeout: 3_000 }).toBe(false);

  // The page of the wake word going is no end of the assistant's listening.
  await launched.app.evaluate(() => {
    const { ctx } = (globalThis as unknown as GlowHooks).__beekeeper;
    ctx.trayState.setMicActive(true, 'window');
    ctx.windows.ensure('worker');
    ctx.windows.destroy('worker');
  });
  await expect
    .poll(() =>
      launched.app.evaluate(
        () =>
          (globalThis as unknown as GlowHooks).__beekeeper.ctx.windows.get('worker') === undefined,
      ),
    )
    .toBe(true);
  expect(
    await launched.app.evaluate(
      () => (globalThis as unknown as GlowHooks).__beekeeper.ctx.trayState.state,
    ),
  ).toBe('listening');

  // A page that is gone cannot turn its indicators off: they are turned off for it.
  await launched.app.evaluate(({ screen }) => {
    const { ctx } = (globalThis as unknown as GlowHooks).__beekeeper;
    ctx.edgeGlow.show(screen.getPrimaryDisplay());
    ctx.trayState.setMicActive(true, 'window');
    ctx.windows.get('assistant')?.webContents.forcefullyCrashRenderer();
  });
  await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ active: false, visible: false });
  expect(
    await launched.app.evaluate(
      () => (globalThis as unknown as GlowHooks).__beekeeper.ctx.trayState.state,
    ),
  ).not.toBe('listening');
});
