import type { CommandResult, ScreenshotCard } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { ScreenshotLeftBehind } from '../../system/types';
import { failureResult, statusCard } from '../apps-web/cards';
import { matchPhrase } from '../text';
import { defineCommand, type RunContext } from '../types';

interface ScreenshotSlots {
  /** A window, a page or an app was asked for, which the screen command cannot take on its own. */
  part?: boolean;
}

/** The picture of a request that ended could not be taken away again: where it is, and a way to get to it. */
function leftBehind(ctx: RunContext, path: string): CommandResult {
  return {
    cards: [
      statusCard(ctx, {
        tone: 'warning',
        icon: 'warning',
        title: 'A screenshot was left behind',
        detail: `It could not be taken away again, so it is still at ${path}.`,
        copyText: path,
        actions: [{ type: 'path', label: 'Show in folder', path, mode: 'reveal' }],
      }),
    ],
    failed: true,
    keepWhenStopped: true,
  };
}

const WHAT = String.raw`(?:screen\s?shots?|screen\s?captures?|screen\s?grabs?|screen\s?snaps?)`;
const WHOLE_SCREEN = String.raw`(?:whole\s+|entire\s+|full\s+)?(?:screen|display|monitor|desktop)`;
/** A part of the screen, which cannot be taken on its own: a picture of the whole screen would keep what is beside it. */
const PART = String.raw`(?:window|page|app)`;
/** "take a screenshot", "screenshot", "screen capture", "take a screenshot of my screen", "screenshot this". */
const NOUN_FORM = new RegExp(
  String.raw`^(?:(?:take|grab|capture|make|snap|get|do|create|shoot)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+|my\s+)?)?${WHAT}(?:\s+(?:of\s+)?(?:(?:the|my|this)\s+)?(?:${WHOLE_SCREEN}|${PART})|\s+(?:of\s+)?this)?$`,
);
/** "capture the screen", "snap my screen", "take a picture of the display", "capture this window". */
const VERB_FORM = new RegExp(
  String.raw`^(?:capture|snap|grab|shoot|screenshot|take\s+a\s+(?:picture|photo|snapshot)\s+of)\s+(?:(?:the\s+|my\s+|this\s+)?${WHOLE_SCREEN}|this\s+(?:window|page))$`,
);
const OF_A_PART = new RegExp(String.raw`\s${PART}$`);
/** Reached when speech recognition or typing garbles a word ("take a screnshot"). */
const PHRASES = [
  'take a screenshot',
  'take screenshot',
  'screenshot',
  'capture the screen',
  'capture my screen',
  'screen capture',
  'snap my screen',
  'snap the screen',
  'grab a screenshot',
  'print screen',
];

export const screenshotCommand = defineCommand<ScreenshotSlots>({
  id: 'screenshot',
  number: 20,
  group: 'system',
  title: 'Screenshot',
  icon: 'screenshot',
  examples: [
    'Take a screenshot',
    'Screenshot',
    'Capture the screen',
    'Screen capture',
    'Snap my screen',
  ],

  match(input) {
    if (NOUN_FORM.test(input.text) || VERB_FORM.test(input.text)) {
      return { slots: OF_A_PART.test(input.text) ? { part: true } : {}, score: 0.95 };
    }
    return matchPhrase(input.text, PHRASES) === null ? null : { slots: {}, score: 0.85 };
  },

  async run({ part }, ctx) {
    if (part === true) {
      const card = statusCard(ctx, {
        tone: 'neutral',
        icon: 'screenshot',
        title: 'I can only take the whole screen',
        actions: [{ type: 'command', label: 'Whole screen', text: 'take a screenshot' }],
      });
      return { cards: [card], speech: 'I can only take the whole screen.' };
    }
    let shot;
    try {
      // The picture is taken for this request: one that is replaced meanwhile saves nothing.
      shot = await ctx.services.system.takeScreenshot(ctx.signal);
    } catch (error) {
      // A request that was stopped says nothing, except that a picture of it is still on the disk: that is never kept quiet.
      if (error instanceof ScreenshotLeftBehind) return leftBehind(ctx, error.path);
      return failureResult(ctx, 'take a screenshot', error);
    }
    // Saved just as the request was replaced: nothing is opened for a request that is no more.
    if (ctx.signal.aborted) return { cards: [] };
    const card: ScreenshotCard = {
      kind: 'screenshot',
      id: ctx.newId(),
      createdAt: ctx.now.getTime(),
      path: shot.path,
      width: shot.width,
      height: shot.height,
      copyText: shot.path,
      actions: [
        { type: 'path', label: 'Open', path: shot.path, mode: 'open' },
        { type: 'path', label: 'Show in folder', path: shot.path, mode: 'reveal' },
      ],
    };
    // The file is saved and the card says so; the preview opens on top (Capture Studio, if enabled). The preview is a
    // courtesy: when it cannot be opened (read-only mode was switched on since the picture was taken, or Capture Studio
    // is not there) the picture is still on the disk and still shown here, and that is never turned into a failure.
    try {
      ctx.services.ui.openCaptureStudio({
        path: shot.path,
        width: shot.width,
        height: shot.height,
        display: shot.display,
      });
    } catch (error) {
      ctx.logger.warn('The preview of a screenshot could not be opened', failureForLog(error));
    }
    return { cards: [card], speech: 'Screenshot saved.' };
  },
});
