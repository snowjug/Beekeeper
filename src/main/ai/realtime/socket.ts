/**
 * The platform's WebSocket (Node's, which unlike a browser's takes headers, so the key is not in the address) as the
 * adapter asks for one (openai.ts). It does not go through the system proxy and it does not say why a server refused.
 */
import type { ConnectRealtime } from './openai';

export const connectRealtimeSocket: ConnectRealtime = (url, headers) => {
  const socket = new WebSocket(url, { headers: { ...headers } });
  return {
    send: (data) => socket.send(data),
    close: () => socket.close(1000),
    get bufferedAmount() {
      return socket.bufferedAmount;
    },
    onOpen: (listener) => socket.addEventListener('open', () => listener()),
    onMessage: (listener) => socket.addEventListener('message', (event) => listener(event.data)),
    onClose: (listener) => socket.addEventListener('close', () => listener()),
    onError: (listener) => socket.addEventListener('error', () => listener()),
  };
};
