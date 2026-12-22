import type { IpcRouter } from '../ipc/router';
import type { SpeechService } from './types';

/** Registers the speech IPC channels. */
export function registerSpeechHandlers(
  router: IpcRouter,
  speech: SpeechService,
  microphoneAllowed: () => boolean,
): void {
  router.handle('speech:status', () => speech.status());
  router.handle('speech:ensurePack', ({ pack }) => speech.ensurePack(pack));
  router.handle('speech:cancelPack', ({ pack }) => speech.cancelPack(pack));
  router.handle('speech:removePack', ({ pack }) => speech.removePack(pack));
  router.handle('speech:preload', (options) => {
    // Warm-up must never block (or fail) the window that asked for it.
    void speech.preload({
      ...(options.tts === undefined ? {} : { tts: options.tts }),
      ...(options.stt === undefined ? {} : { stt: options.stt }),
    });
  });
  router.handle('speech:synthesize', (input) =>
    speech.synthesize({
      text: input.text,
      lang: input.lang,
      ...(input.voice === undefined ? {} : { voice: input.voice }),
      ...(input.speed === undefined ? {} : { speed: input.speed }),
    }),
  );
  router.handle('speech:transcribe', (input) => {
    // What a page recorded is not taken once the microphone is switched off (GU-01), whatever the page does.
    if (!microphoneAllowed()) throw new Error('The microphone is off in Settings > Guardian.');
    return speech.transcribe({
      samples: input.samples,
      ...(input.language === undefined ? {} : { language: input.language }),
    });
  });
}
