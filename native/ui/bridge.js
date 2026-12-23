// `window.beekeeper` on Tauri: the role, `invoke` and `on` that the preload of the Electron app gives (src/preload/_bridge.ts).
// Run before the page. The app sets `window.__BEEKEEPER__` with the window's role and the events it may receive first.
(() => {
  // These can take a while: the app answers them off its main thread.
  const slow = new Set([
    'assistant:submit',
    'assistant:cardAction',
    'app:openExternal',
    'app:copyText',
  ]);
  const { role, events } = window.__BEEKEEPER__;
  const keeps = new Map(events);
  const BACKLOG_LIMIT = 32;
  const listeners = new Map();
  const backlog = new Map();
  const subscribed = new Set();
  const tauri = window.__TAURI__;
  const current = tauri.webviewWindow.getCurrentWebviewWindow();

  const deliver = (channel, payload) => {
    for (const listener of [...(listeners.get(channel) ?? [])]) {
      try {
        listener(payload);
      } catch (error) {
        console.error(`Listener for ${channel} failed`, error);
      }
    }
  };

  // Events that come before the page listens are kept for it, as the preload does; the app sends none before this says it is ready.
  Promise.all(
    events.map(([channel]) =>
      current.listen(channel, ({ payload }) => {
        if ((listeners.get(channel)?.size ?? 0) > 0) return deliver(channel, payload);
        if (subscribed.has(channel) || !keeps.get(channel)) return undefined;
        const queue = backlog.get(channel) ?? [];
        queue.push(payload);
        if (queue.length > BACKLOG_LIMIT) queue.shift();
        backlog.set(channel, queue);
        return undefined;
      }),
    ),
  ).then(() => tauri.core.invoke('bridge_ready'));

  Object.defineProperty(window, 'beekeeper', {
    value: Object.freeze({
      role,
      invoke(channel, input) {
        const command = slow.has(channel) ? 'ipc_slow' : 'ipc';
        return tauri.core.invoke(command, { channel, input: input ?? null }).catch((error) => {
          throw new Error(String(error));
        });
      },
      on(channel, listener) {
        if (!keeps.has(channel)) throw new Error(`IPC event not permitted for ${role}: ${channel}`);
        const set = listeners.get(channel) ?? new Set();
        set.add(listener);
        listeners.set(channel, set);
        subscribed.add(channel);
        const queued = backlog.get(channel);
        if (queued) {
          backlog.delete(channel);
          queueMicrotask(() => queued.forEach((payload) => deliver(channel, payload)));
        }
        return () => set.delete(listener);
      },
    }),
  });
})();
