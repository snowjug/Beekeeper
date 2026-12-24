// `window.beekeeper` on Tauri: the role, `invoke` and `on` that the preload of the Electron app gives (src/preload/_bridge.ts).
// Run before the page. The app sets `window.__BEEKEEPER__` with the window's role and the events it may receive first.
(() => {
  // These can take a while: the app answers them off its main thread.
  const slow = new Set([
    'assistant:submit',
    'assistant:cancelTimer',
    'assistant:confirm',
    'assistant:cancelPending',
    'assistant:cardAction',
    'app:openExternal',
    'app:copyText',
    'capture:start',
    'studio:copy',
    'studio:copyText',
    'studio:searchText',
    'studio:save',
    'studio:pin',
    'studio:scroll',
    'studio:wallpaper',
    'studio:share',
    'studio:assist',
    'studio:delete',
    'studio:openFolder',
  ]);
  const { role, events } = window.__BEEKEEPER__;
  const keeps = new Map(events);
  const BACKLOG_LIMIT = 32;
  const listeners = new Map();
  const subscribed = new Set();
  const tauri = window.__TAURI__;
  const current = tauri.webviewWindow.getCurrentWebviewWindow();

  // Audio goes as bytes, not as JSON: a recording as its samples, the voice as a length, its description and its samples.
  const bytesOf = (samples) =>
    new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  const speech = {
    'speech:transcribe': ({ samples, language }) =>
      tauri.core.invoke(
        'speech_transcribe',
        bytesOf(samples),
        language ? { headers: { language } } : undefined,
      ),
    'dictation:submit': ({ samples }) => tauri.core.invoke('dictation_submit', bytesOf(samples)),
    'speech:synthesize': (input) =>
      tauri.core.invoke('speech_synthesize', { input }).then((answer) => {
        const bytes = new Uint8Array(answer);
        const length = new DataView(bytes.buffer).getUint32(0, true);
        const about = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length)));
        return { ...about, data: bytes.slice(4 + length).buffer };
      }),
  };
  const call = (channel, input) => {
    if (speech[channel]) return speech[channel](input);
    const command = slow.has(channel) ? 'ipc_slow' : 'ipc';
    return tauri.core.invoke(command, { channel, input: input ?? null });
  };

  const deliver = (channel, payload) => {
    for (const listener of [...(listeners.get(channel) ?? [])]) {
      try {
        listener(payload);
      } catch (error) {
        console.error(`Listener for ${channel} failed`, error);
      }
    }
  };

  // Events that come before the page listens are kept for it in the order that they came, across the channels: a show, a
  // hide and a show must not be heard as two shows and a hide. The app sends none before this says it is ready.
  let early = [];
  const flush = () => {
    const waiting = early;
    early = [];
    for (const event of waiting) {
      if ((listeners.get(event.channel)?.size ?? 0) > 0) deliver(event.channel, event.payload);
      else early.push(event);
    }
  };
  Promise.all(
    events.map(([channel]) =>
      current.listen(channel, ({ payload }) => {
        if ((listeners.get(channel)?.size ?? 0) > 0) return deliver(channel, payload);
        if (subscribed.has(channel) || !keeps.get(channel)) return undefined;
        early.push({ channel, payload });
        const kept = early.filter((event) => event.channel === channel);
        if (kept.length > BACKLOG_LIMIT) early.splice(early.indexOf(kept[0]), 1);
        return undefined;
      }),
    ),
  ).then(() => tauri.core.invoke('bridge_ready'));

  Object.defineProperty(window, 'beekeeper', {
    value: Object.freeze({
      role,
      invoke(channel, input) {
        return call(channel, input).catch((error) => {
          throw new Error(String(error));
        });
      },
      on(channel, listener) {
        if (!keeps.has(channel)) throw new Error(`IPC event not permitted for ${role}: ${channel}`);
        const set = listeners.get(channel) ?? new Set();
        set.add(listener);
        listeners.set(channel, set);
        subscribed.add(channel);
        // After the page has subscribed to all that it listens to at once.
        if (early.length > 0) queueMicrotask(flush);
        return () => set.delete(listener);
      },
    }),
  });
})();
