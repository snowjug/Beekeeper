import { MotionConfig } from 'framer-motion';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { LIVE_SAMPLE_RATE } from '@shared/ai/live';
import { failureForLog } from '@shared/failure';
import { ErrorBoundary } from '@renderer/components/ErrorBoundary';
import { ToastHost } from '@renderer/components/Toast';
import { getBridge } from '@renderer/lib/bridge';
import { BargeDetector, ReferenceRing } from '@renderer/lib/voice/barge';
import { openMic } from '@renderer/lib/voice/mic';
import '../styles/index.css';
import '../styles/ring.css';
import './bar.css';
import { App } from './App';
import { ControllerContext } from './context';
import { AssistantController } from './controller';
import { createLiveLoop, type LiveLoop, type LiveLoopHandlers } from './live/loop';
import { createLivePlayer } from './live/player';
import { createBargeSupport } from './voice/bargeSupport';
import { PlayedReference } from './voice/playedReference';
import { createVoiceSystem } from './voice/system';

const bridge = getBridge('assistant');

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

// Voice submits recognised text through the controller; the controller drives voice (speak, listen).
// A live conversation listens for the user over its own answers with a detector and a record of what was played of its own.
const liveDetector = new BargeDetector({ sampleRate: LIVE_SAMPLE_RATE });
const liveReference = new PlayedReference(new ReferenceRing({ sampleRate: LIVE_SAMPLE_RATE }));
const liveConversation = (handlers: LiveLoopHandlers): LiveLoop =>
  createLiveLoop(
    {
      bridge,
      openMic,
      createPlayer: (hooks) =>
        createLivePlayer({
          ...hooks,
          createContext: () => new AudioContext({ sampleRate: LIVE_SAMPLE_RATE }),
          now: () => performance.now(),
        }),
      reference: liveReference,
      detector: () => liveDetector,
      now: () => performance.now(),
    },
    handlers,
  );
const voice = createVoiceSystem({
  bridge,
  submit: (text, superseded) => controller.submit(text, 'voice', superseded),
  answer: (taskId, questionId, text) => controller.answerTask(taskId, questionId, text),
  dismiss: () => controller.dismissUnheard(),
  // What a voice over an answer is told from the answer by (off unless Interrupt by talking is on, and then for a conversation only).
  barge: createBargeSupport(),
  live: liveConversation,
});
const controller: AssistantController = new AssistantController(bridge, voice.hooks);
void controller.start();
window.addEventListener('beforeunload', () => voice.dispose());

const container = document.getElementById('root');
if (!container) throw new Error('Root element missing');
createRoot(container).render(
  <StrictMode>
    <ErrorBoundary scope="assistant" onError={(error) => report(error, 'react')}>
      <MotionConfig reducedMotion="user">
        <ControllerContext.Provider value={controller}>
          <App
            levelRef={voice.levelRef}
            onToggleListening={voice.toggleListening}
            onToggleConversation={voice.toggleConversation}
          />
          <ToastHost className="fixed bottom-[112px] left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2" />
        </ControllerContext.Provider>
      </MotionConfig>
    </ErrorBoundary>
  </StrictMode>,
);
