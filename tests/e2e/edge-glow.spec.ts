import { expect, test } from './fixtures';

interface GlowHooks {
  __beekeeper: {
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

  const shown = await launched.app.evaluate(() =>
    (globalThis as unknown as GlowHooks).__beekeeper.ctx.edgeGlow.snapshot(),
  );
  expect(shown).toEqual({ active: true, visible: true, focusable: false, clickThrough: true });

  await launched.app.evaluate(() => {
    (globalThis as unknown as GlowHooks).__beekeeper.ctx.edgeGlow.hide();
  });
  await expect.poll(glowing).toBe('false');
  await expect
    .poll(
      () =>
        launched.app.evaluate(
          () => (globalThis as unknown as GlowHooks).__beekeeper.ctx.edgeGlow.snapshot().visible,
        ),
      { timeout: 3_000 },
    )
    .toBe(false);
});
