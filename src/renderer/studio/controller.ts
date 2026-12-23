import { showToast } from '@renderer/components/Toast';
import { createLookKeeper, lookOf } from '@renderer/lib/appearance';
import { SpeechPlayer } from '@renderer/lib/voice/player';
import type { Rect, Size } from '@shared/geometry';
import type { Bridge } from '@shared/ipc/bridge';
import type {
  StudioActionResult,
  StudioSession,
  StudioShareTarget,
  SynthesizeResult,
} from '@shared/ipc/types';
import { clampCrop, isFullCrop, sameRect } from './edit/crop';
import { isUnedited, nextOpId } from './edit/editor';
import { flattenToPng, type Flattener, type PngBytes } from './edit/flatten';
import {
  activeBoxes,
  boxesFromRegions,
  redactionOps,
  removeBox,
  toggleBox,
} from './edit/redaction';
import { EMPTY_EDIT, type EditState } from './edit/types';
import { Shutter, type ShutterSound } from './shutter';
import { createStudioStore, isBusy, type ActionId, type MenuId, type StudioStore } from './store';

/** How long the check mark of a finished action stays. */
const FLASH_MS = 1400;
/** Safety net when the exit animation never reports back. */
const EXIT_FALLBACK_MS = 800;
/** The page tells main about activity at most this often. */
const ACTIVITY_INTERVAL_MS = 750;
/** The limit of the speech engine's input. */
const MAX_SPEECH_CHARS = 4000;
/** Pauses before the preview closes after an action that hands over to another app or window. */
const CLOSE_AFTER_TOAST_MS = 1400;
const CLOSE_AFTER_PIN_MS = 450;
const CLOSE_AFTER_DELETE_MS = 900;

export interface SpeechOutput {
  play(result: SynthesizeResult): Promise<void>;
  stop(): void;
  dispose(): Promise<void>;
}

export interface StudioControllerOptions {
  store?: StudioStore;
  flatten?: Flattener;
  player?: SpeechOutput;
  shutter?: ShutterSound;
  decode?: (url: string) => Promise<HTMLImageElement>;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
}

export async function decodeImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/**
 * Everything the Capture Studio page does besides drawing: it receives the capture from the main
 * process, runs the toolbar actions through the bridge (with busy / done states and toasts), owns
 * the edited picture and the exit handshake (reverse animation first, then `studio:close`).
 * Pure logic over a fake bridge and store in unit tests.
 */
export class StudioController {
  readonly store: StudioStore;
  /** Paints the newest of the looks (the theme and the accent) that the window is told. */
  private readonly keepLook = createLookKeeper();
  private readonly flatten: Flattener;
  private readonly player: SpeechOutput;
  private readonly shutter: ShutterSound;
  private readonly decode: (url: string) => Promise<HTMLImageElement>;
  private readonly createObjectUrl: (blob: Blob) => string;
  private readonly revokeObjectUrl: (url: string) => void;

  private sessionId: string | null = null;
  private closing: string | null = null;
  private image: HTMLImageElement | null = null;
  /** The picture as it was taken: every edit is made on it, so what was cut off can be had again. */
  private original: { image: HTMLImageElement; url: string; size: Size } | null = null;
  private edit: EditState = EMPTY_EDIT;
  private editedPng: PngBytes | null = null;
  /** Changes of the picture being made or asked for (a drag, keys): what is exported meanwhile waits for them. */
  private barrier: Promise<unknown> = Promise.resolve();
  /** How many changes of this picture have failed; a new picture has a count of its own. */
  private failures = { count: 0 };
  /** The change of the picture that is being made. */
  private making: Promise<void> | null = null;
  private objectUrl: string | null = null;
  private exitTimer: number | null = null;
  /** The close that follows an action that hands over to another app or window. */
  private closeTimer: number | null = null;
  private readonly timers = new Set<number>();
  private textRequest = 0;
  private redactRequest = 0;
  private lastActivity = 0;
  private reportedBusy = false;

  constructor(
    private readonly bridge: Bridge<'studio'>,
    options: StudioControllerOptions = {},
  ) {
    this.store = options.store ?? createStudioStore();
    this.flatten = options.flatten ?? flattenToPng;
    this.player = options.player ?? new SpeechPlayer();
    this.shutter = options.shutter ?? new Shutter();
    this.decode = options.decode ?? decodeImage;
    this.createObjectUrl = options.createObjectUrl ?? ((blob) => URL.createObjectURL(blob));
    this.revokeObjectUrl = options.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url));
  }

  /** Subscribes to main-process events and loads the settings. Returns the cleanup function. */
  async start(): Promise<() => void> {
    const { bridge, store } = this;
    const offs = [
      bridge.on('studio:session', (session) => void this.onSession(session)),
      bridge.on('studio:cancel', () => this.beginExit()),
      bridge.on('settings:changed', (settings) => store.getState().setSettings(settings)),
      bridge.on('theme:changed', (look) => void this.keepLook(look)),
    ];
    const unsubscribeBusy = store.subscribe(() => this.syncBusy());
    const [settings, pending] = await Promise.all([
      bridge.invoke('settings:get'),
      bridge.invoke('studio:getSession'),
    ]);
    store.getState().setSettings(settings);
    if (pending) void this.onSession(pending);
    return () => {
      for (const off of offs) off();
      unsubscribeBusy();
      this.releaseResources();
      this.shutter.dispose();
      void this.player.dispose();
    };
  }

  /** The decoded picture that is shown (edited or not). */
  get currentImage(): HTMLImageElement | null {
    return this.image;
  }

  /** The picture as it was taken: the editor draws on it, and the preview shows what an edit cut off. */
  get originalImage(): HTMLImageElement | null {
    return this.original?.image ?? null;
  }

  /** What was done to the picture so far. */
  get appliedEdit(): EditState {
    return this.edit;
  }

  // ---- session lifecycle ---------------------------------------------------------------------------

  /** A new capture: reset everything, decode the image, play the shutter and tell main it can show the window. */
  async onSession(session: StudioSession): Promise<void> {
    // The session may arrive twice: as an event and as the answer of studio:getSession.
    if (this.sessionId === session.id) return;
    this.releaseResources();
    this.sessionId = session.id;
    this.closing = null;
    const state = this.store.getState();
    state.reset();
    state.setSession(session);
    this.keepLook(lookOf(session));

    let image: HTMLImageElement;
    try {
      image = await this.decode(session.imageUrl);
    } catch {
      await this.log('error', 'The screenshot could not be decoded');
      return;
    }
    if (this.sessionId !== session.id) return;
    this.image = image;
    const size = {
      width: image.naturalWidth || session.width,
      height: image.naturalHeight || session.height,
    };
    this.original = { image, url: session.imageUrl, size };
    const next = this.store.getState();
    next.setOriginalSize(size);
    next.setImage(session.imageUrl, size, false);
    next.setVisible(true);
    next.announce('Screenshot ready.');
    this.playShutter();
    await this.bridge.invoke('studio:ready', { sessionId: session.id }).catch(() => undefined);
  }

  /** Esc, a click outside or a request from main: play the exit animation, then close. */
  beginExit(): void {
    const sessionId = this.sessionId;
    if (!sessionId) return;
    this.closing = sessionId;
    if (!this.store.getState().visible) {
      void this.acknowledgeClosed();
      return;
    }
    this.clearTimers();
    this.player.stop();
    this.store.getState().setVisible(false);
    this.store.getState().setMenu(null);
    this.exitTimer = window.setTimeout(() => void this.acknowledgeClosed(), EXIT_FALLBACK_MS);
  }

  /** The reverse animation finished: free everything and let main hide the window. */
  async acknowledgeClosed(): Promise<void> {
    const sessionId = this.sessionId;
    // A new capture may have replaced the one that was closing.
    if (!sessionId || this.closing !== sessionId) return;
    this.closing = null;
    this.sessionId = null;
    this.releaseResources();
    this.store.getState().reset();
    this.reportedBusy = false;
    await this.bridge.invoke('studio:close', { sessionId }).catch(() => undefined);
  }

  /** Called on pointer and keyboard activity; restarts the auto-dismiss timer in main. */
  noteActivity(): void {
    const now = Date.now();
    if (!this.sessionId || now - this.lastActivity < ACTIVITY_INTERVAL_MS) return;
    this.lastActivity = now;
    void this.bridge.invoke('studio:activity', { busy: this.reportedBusy }).catch(() => undefined);
  }

  private syncBusy(): void {
    if (!this.sessionId) return;
    const busy = isBusy(this.store.getState());
    if (busy === this.reportedBusy) return;
    this.reportedBusy = busy;
    void this.bridge.invoke('studio:activity', { busy }).catch(() => undefined);
  }

  private playShutter(): void {
    const settings = this.store.getState().settings;
    if (settings?.capture.shutterSound && settings.voice.earcons) this.shutter.play();
  }

  // ---- menus -----------------------------------------------------------------------------------------

  toggleMenu(menu: MenuId): void {
    const state = this.store.getState();
    state.setMenu(state.menu === menu ? null : menu);
  }

  closeMenu(): void {
    this.store.getState().setMenu(null);
  }

  // ---- toolbar actions ---------------------------------------------------------------------------------

  async copy(): Promise<void> {
    const session = this.session();
    if (!session) return;
    const result = await this.perform('copy', async () =>
      this.bridge.invoke('studio:copy', { sessionId: session.id, ...(await this.edited()) }),
    );
    if (result?.ok) {
      showToast({ title: 'Copied to clipboard', tone: 'success' });
      this.store.getState().announce('Copied to clipboard');
    } else if (result) {
      this.failed('Could not copy the screenshot', result);
    }
  }

  async save(saveAs = false): Promise<void> {
    const session = this.session();
    if (!session) return;
    const result = await this.perform('save', async () =>
      this.bridge.invoke('studio:save', {
        sessionId: session.id,
        ...(saveAs ? { saveAs: true } : {}),
        ...(await this.edited()),
      }),
    );
    if (!result) return;
    if (result.ok) {
      const place = result.path ? fileName(result.path) : undefined;
      showToast({
        title: 'Saved',
        ...(place ? { message: place } : {}),
        tone: 'success',
        action: { label: 'Show in folder', onClick: () => void this.share('reveal') },
      });
      this.store.getState().announce('Screenshot saved');
    } else if (result.message) {
      // A cancelled "Save as" dialog has no message and needs no toast.
      this.failed('Could not save the screenshot', result);
    }
  }

  /**
   * Scrolls the window under the picture; the long picture arrives as a new screenshot. The message says why there is
   * none, or that it is not the whole page.
   */
  async scrollCapture(): Promise<void> {
    const session = this.session();
    if (!session) return;
    // A close that is waiting (after copying as a file) must not take the page away while it scrolls.
    this.cancelClose();
    this.store.getState().setNote(null);
    const result = await this.perform('scroll', () =>
      this.bridge.invoke('studio:scroll', { sessionId: session.id }),
    );
    if (result?.message) {
      // Not a toast: that would lie over the buttons under the picture.
      this.store.getState().setNote(result.message);
      this.store.getState().announce(result.message);
    }
  }

  async pin(): Promise<void> {
    const session = this.session();
    if (!session) return;
    const result = await this.perform('pin', async () =>
      this.bridge.invoke('studio:pin', { sessionId: session.id, ...(await this.edited()) }),
    );
    if (result?.ok) {
      this.store.getState().announce('Pinned to your screen');
      this.closeAfter(CLOSE_AFTER_PIN_MS);
    } else if (result) {
      this.failed('Could not pin the screenshot', result);
    }
  }

  async setWallpaper(): Promise<void> {
    const session = this.session();
    if (!session) return;
    const result = await this.perform('wallpaper', async () =>
      this.bridge.invoke('studio:wallpaper', { sessionId: session.id, ...(await this.edited()) }),
    );
    if (result?.ok) {
      showToast({
        title: 'Wallpaper updated',
        message: 'Your screenshot is now your desktop background.',
        tone: 'success',
      });
      this.store.getState().announce('Wallpaper updated');
    } else if (result) {
      this.failed('Could not set the wallpaper', result);
    }
  }

  async share(target: StudioShareTarget): Promise<void> {
    const session = this.session();
    if (!session) return;
    this.closeMenu();
    const result = await this.perform('share', async () =>
      this.bridge.invoke('studio:share', {
        sessionId: session.id,
        target,
        ...(await this.edited()),
      }),
    );
    if (!result) return;
    if (!result.ok) {
      this.failed('Could not share the screenshot', result);
      return;
    }
    if (target === 'reveal' || target === 'openWith') {
      // The Explorer or dialog window opens behind this always-on-top preview: get out of its way.
      this.beginExit();
      return;
    }
    showToast(
      target === 'file'
        ? {
            title: 'Copied as a file',
            message: 'Paste it into a chat, an e-mail or a folder.',
            tone: 'success',
          }
        : {
            title: 'Screenshot copied',
            message: 'Paste it (Ctrl+V) into your e-mail.',
            tone: 'success',
          },
    );
    this.closeAfter(CLOSE_AFTER_TOAST_MS);
  }

  async deleteScreenshot(): Promise<void> {
    const session = this.session();
    if (!session) return;
    this.closeMenu();
    const result = await this.perform('delete', () =>
      this.bridge.invoke('studio:delete', { sessionId: session.id }),
    );
    if (result?.ok) {
      showToast({ title: result.message ?? 'Moved to the Recycle Bin', tone: 'success' });
      this.closeAfter(CLOSE_AFTER_DELETE_MS);
    } else if (result) {
      this.failed('Could not delete the screenshot', result);
    }
  }

  async openFolder(): Promise<void> {
    this.closeMenu();
    try {
      const opened = await this.bridge.invoke('studio:openFolder');
      if (opened) this.beginExit();
      else showToast({ title: 'Could not open the folder', tone: 'error' });
    } catch {
      showToast({ title: 'Could not open the folder', tone: 'error' });
    }
  }

  /** Takes a new screenshot: main hides this preview first and opens a new one. */
  async recapture(): Promise<void> {
    this.closeMenu();
    try {
      await this.bridge.invoke('capture:start', {});
    } catch {
      showToast({ title: 'Could not take a new screenshot', tone: 'error' });
    }
  }

  async openSettings(): Promise<void> {
    this.closeMenu();
    try {
      await this.bridge.invoke('window:openSettings', { section: 'capture' });
    } catch {
      showToast({ title: 'Could not open Settings', tone: 'error' });
      return;
    }
    // Settings opens behind this always-on-top preview.
    this.beginExit();
  }

  // ---- Photo assist --------------------------------------------------------------------------------------

  /** Reads the text of the picture into the bottom sheet. */
  async extractText(): Promise<void> {
    const session = this.session();
    if (!session) return;
    this.closeMenu();
    const request = ++this.textRequest;
    this.store.getState().setSheet({
      open: true,
      status: 'loading',
      text: '',
      message: '',
      speaking: false,
    });
    this.player.stop();
    try {
      const result = await this.bridge.invoke('studio:assist', {
        sessionId: session.id,
        task: 'text',
        ...(await this.edited('reading')),
      });
      if (request !== this.textRequest) return;
      const sheet = this.store.getState();
      if (result.ok) {
        sheet.setSheet({ status: 'done', text: result.text ?? '', message: result.message ?? '' });
        sheet.announce(result.text ? 'Text found' : (result.message ?? 'No text found'));
      } else {
        sheet.setSheet({
          status: 'error',
          message: result.message ?? 'The text could not be read.',
        });
      }
    } catch {
      if (request !== this.textRequest) return;
      this.store.getState().setSheet({ status: 'error', message: 'The text could not be read.' });
    }
  }

  closeSheet(): void {
    this.textRequest += 1;
    this.player.stop();
    this.store.getState().setSheet({ open: false, speaking: false });
  }

  async copyText(): Promise<void> {
    const { text } = this.store.getState().sheet;
    if (text === '') return;
    try {
      const result = await this.bridge.invoke('studio:copyText', { text });
      if (result.ok)
        showToast({ title: 'Text copied', message: `${text.length} characters`, tone: 'success' });
      else this.failed('Could not copy the text', result);
    } catch {
      showToast({ title: 'Could not copy the text', tone: 'error' });
    }
  }

  async searchText(): Promise<void> {
    const text = this.store.getState().sheet.text.trim();
    if (text === '') return;
    try {
      const result = await this.bridge.invoke('studio:searchText', { text: text.slice(0, 1000) });
      if (result.ok) this.beginExit();
      else this.failed('Could not open the browser', result);
    } catch {
      showToast({ title: 'Could not open the browser', tone: 'error' });
    }
  }

  async toggleReadAloud(): Promise<void> {
    const { sheet } = this.store.getState();
    if (sheet.speaking) {
      this.player.stop();
      this.store.getState().setSheet({ speaking: false });
      return;
    }
    const text = sheet.text.trim();
    if (text === '') return;
    this.store.getState().setSheet({ speaking: true });
    try {
      const audio = await this.bridge.invoke('speech:synthesize', {
        text: text.slice(0, MAX_SPEECH_CHARS),
      });
      // Stopped, or the sheet closed, while the voice was being made.
      if (!this.store.getState().sheet.speaking) return;
      await this.player.play(audio);
    } catch {
      this.store.getState().setSheet({ readAloud: 'unavailable' });
    } finally {
      this.store.getState().setSheet({ speaking: false });
    }
  }

  /** Looks for personal data and shows boxes the user can review before anything is blurred. */
  async hideSensitive(): Promise<void> {
    const session = this.session();
    if (!session) return;
    this.closeMenu();
    const size = this.store.getState().imageSize;
    // Boxes found in a picture that is being replaced would be put in the wrong place on the new one.
    if (!size || this.store.getState().actions.edit === 'busy') return;
    const request = ++this.redactRequest;
    this.store.getState().setRedaction({ status: 'loading', boxes: [] });
    try {
      const result = await this.bridge.invoke('studio:assist', {
        sessionId: session.id,
        task: 'sensitive',
        ...(await this.edited('reading')),
      });
      if (request !== this.redactRequest) return;
      const boxes = boxesFromRegions(result.regions ?? [], size);
      if (!result.ok || boxes.length === 0) {
        this.store.getState().setRedaction({ status: 'idle', boxes: [] });
        showToast({
          title: result.ok ? 'No sensitive info found' : 'Could not look for sensitive info',
          message: result.message ?? 'Nothing here looks like an e-mail, phone, card or password.',
          tone: result.ok ? 'info' : 'error',
        });
        return;
      }
      this.store.getState().setRedaction({ status: 'review', boxes });
      this.store
        .getState()
        .announce(`${boxes.length} sensitive ${boxes.length === 1 ? 'area' : 'areas'} found`);
    } catch {
      if (request !== this.redactRequest) return;
      this.store.getState().setRedaction({ status: 'idle', boxes: [] });
      showToast({ title: 'Could not look for sensitive info', tone: 'error' });
    }
  }

  toggleRedaction(id: string): void {
    const { redaction } = this.store.getState();
    this.store.getState().setRedaction({ boxes: toggleBox(redaction.boxes, id) });
  }

  removeRedaction(id: string): void {
    const { redaction } = this.store.getState();
    const boxes = removeBox(redaction.boxes, id);
    this.store.getState().setRedaction(boxes.length === 0 ? { status: 'idle', boxes } : { boxes });
  }

  cancelRedaction(): void {
    this.redactRequest += 1;
    this.store.getState().setRedaction({ status: 'idle', boxes: [] });
  }

  /** Blurs the boxes that are still selected into the picture. */
  async applyRedaction(): Promise<void> {
    const boxes = activeBoxes(this.store.getState().redaction.boxes);
    if (!this.original) return;
    if (boxes.length === 0) {
      this.cancelRedaction();
      return;
    }
    this.store.getState().setRedaction({ status: 'applying' });
    // The boxes are on the picture that is shown: on the one that was taken they are moved by the crop.
    const { ops, crop } = this.edit;
    const blurs = redactionOps(boxes, nextOpId(this.edit)).map((op) => ({
      ...op,
      rect: { ...op.rect, x: op.rect.x + (crop?.x ?? 0), y: op.rect.y + (crop?.y ?? 0) },
    }));
    try {
      await this.applyEdit({ ops: [...ops, ...blurs], crop });
      this.store.getState().setRedaction({ status: 'idle', boxes: [] });
      showToast({
        title: 'Sensitive info hidden',
        message: `${boxes.length} ${boxes.length === 1 ? 'area' : 'areas'} blurred. Save or copy to keep it.`,
        tone: 'success',
      });
    } catch {
      this.store.getState().setRedaction({ status: 'review' });
      showToast({ title: 'Could not hide the sensitive info', tone: 'error' });
    }
  }

  // ---- editing -------------------------------------------------------------------------------------------

  enterEdit(): void {
    if (!this.image) return;
    this.closeMenu();
    this.store.getState().setMode('edit');
  }

  cancelEdit(): void {
    this.store.getState().setMode('view');
  }

  /** Done: makes the edits on the picture as it was taken (at native resolution) and shows it. */
  async completeEdit(edit: EditState): Promise<void> {
    if (!this.original) return;
    if (isUnedited(edit) && isUnedited(this.edit)) {
      this.cancelEdit();
      return;
    }
    await this.change(edit, 'Changes applied. Save or copy to keep them.', () =>
      this.store.getState().setMode('view'),
    );
  }

  /** The preview's edges were dragged: cuts the picture as it was taken anew, narrower or wider. */
  async resize(crop: Rect): Promise<void> {
    if (this.making === null) return this.cut(crop);
    // A change being made goes first and this one follows it: it is not dropped, and exports wait for both.
    const release = this.holdExports();
    const original = this.original;
    while (this.making !== null) await this.making;
    const cut = this.original === original ? this.cut(crop) : Promise.resolve();
    release();
    await cut;
  }

  private async cut(crop: Rect): Promise<void> {
    const original = this.original;
    if (!original) return;
    const clamped = clampCrop(crop, original.size);
    const next = isFullCrop(clamped, original.size) ? null : clamped;
    const now = this.edit.crop;
    if (next === null && now === null) return;
    if (next && now && sameRect(next, now)) return;
    await this.change({ ops: this.edit.ops, crop: next }, `${clamped.width} × ${clamped.height}`);
  }

  private change(edit: EditState, done: string, then?: () => void): Promise<void> {
    const made: Promise<void> = this.makeChange(edit, done, then).finally(() => {
      if (this.making === made) this.making = null;
    });
    this.making = made;
    return made;
  }

  private async makeChange(edit: EditState, done: string, then?: () => void): Promise<void> {
    const original = this.original;
    // What was found in the picture as it was is not where it is now.
    this.cancelRedaction();
    this.store.getState().setAction('edit', 'busy');
    let failed = false;
    try {
      await this.applyEdit(edit);
    } catch {
      failed = true;
    }
    // Another screenshot came meanwhile: what became of this change is none of its business.
    if (this.original !== original) return;
    if (!failed) {
      then?.();
      this.store.getState().setAction('edit', 'done');
      this.after(FLASH_MS, () => this.store.getState().setAction('edit', 'idle'));
      this.store.getState().announce(done);
    } else {
      this.store.getState().setAction('edit', 'error');
      this.after(FLASH_MS, () => this.store.getState().setAction('edit', 'idle'));
      showToast({
        title: 'Could not apply the changes',
        message: 'Please try again.',
        tone: 'error',
      });
    }
  }

  // ---- helpers ---------------------------------------------------------------------------------------------

  /** The open session, or null when there is none. */
  private session(): StudioSession | null {
    return this.store.getState().session;
  }

  /**
   * The edited PNG, once no change is being made or asked for, as the optional part of a request. For what leaves, fails
   * when a change that it waited for failed or was given up, as what would be sent is not what was asked for; `reading`
   * takes what is shown all the same. Later requests give what is shown.
   */
  private async edited(use: 'leaving' | 'reading' = 'leaving'): Promise<{ png?: PngBytes }> {
    const failures = this.failures;
    const before = failures.count;
    let waited: Promise<unknown>;
    do {
      waited = this.barrier;
      await waited;
    } while (waited !== this.barrier);
    if (use === 'leaving' && failures.count !== before) {
      throw new Error('The picture could not be changed');
    }
    return this.editedPng ? { png: this.editedPng } : {};
  }

  /** Runs a toolbar action with its busy / done / error state. Null when the call itself failed. */
  private async perform(
    id: ActionId,
    call: () => Promise<StudioActionResult>,
  ): Promise<StudioActionResult | null> {
    const state = this.store.getState();
    if (state.actions[id] === 'busy') return null;
    state.setAction(id, 'busy');
    try {
      const result = await call();
      // A cancelled dialog (ok: false without a message) goes back to idle.
      this.store.getState().setAction(id, result.ok ? 'done' : result.message ? 'error' : 'idle');
      this.after(FLASH_MS, () => this.store.getState().setAction(id, 'idle'));
      return result;
    } catch {
      this.store.getState().setAction(id, 'error');
      this.after(FLASH_MS, () => this.store.getState().setAction(id, 'idle'));
      showToast({ title: 'That did not work', message: 'Please try again.', tone: 'error' });
      return null;
    }
  }

  private failed(title: string, result: StudioActionResult): void {
    showToast({ title, ...(result.message ? { message: result.message } : {}), tone: 'error' });
  }

  /** Shows the picture as `edit` makes it from the one that was taken. */
  private applyEdit(edit: EditState): Promise<void> {
    const failures = this.failures;
    const made = this.makeEdit(edit);
    this.holdBack(
      made.catch(() => {
        failures.count += 1;
      }),
    );
    return made;
  }

  /**
   * Holds exports back while an edge is dragged or keys move it, so that nothing that is being cut off leaves: they go on
   * once the returned function is called, after the change that followed has begun, and wait for that. With `dropped`, the
   * cut was given up, and what waited for it is not sent.
   */
  holdExports(): (dropped?: boolean) => void {
    let release = (): void => undefined;
    this.holdBack(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const failures = this.failures;
    return (dropped = false) => {
      if (dropped) failures.count += 1;
      release();
    };
  }

  private holdBack(until: Promise<unknown>): void {
    this.barrier = this.barrier.then(() => until);
  }

  private async makeEdit(edit: EditState): Promise<void> {
    const original = this.original;
    if (!original) return;
    if (isUnedited(edit)) {
      if (this.objectUrl) this.revokeObjectUrl(this.objectUrl);
      this.objectUrl = null;
      this.image = original.image;
      this.edit = edit;
      this.editedPng = null;
      this.store.getState().setImage(original.url, original.size, false);
      return;
    }
    const png = await this.flatten(original.image, original.size, edit);
    const url = this.createObjectUrl(new Blob([png], { type: 'image/png' }));
    let image: HTMLImageElement;
    try {
      image = await this.decode(url);
    } catch (error) {
      this.revokeObjectUrl(url);
      throw error;
    }
    // Another screenshot came meanwhile.
    if (this.original !== original) {
      this.revokeObjectUrl(url);
      return;
    }
    if (this.objectUrl) this.revokeObjectUrl(this.objectUrl);
    this.objectUrl = url;
    this.image = image;
    this.edit = edit;
    this.editedPng = png;
    this.store
      .getState()
      .setImage(url, { width: image.naturalWidth, height: image.naturalHeight }, true, edit.crop);
  }

  private closeAfter(ms: number): void {
    this.cancelClose();
    this.closeTimer = this.after(ms, () => this.beginExit());
  }

  private cancelClose(): void {
    if (this.closeTimer === null) return;
    window.clearTimeout(this.closeTimer);
    this.timers.delete(this.closeTimer);
    this.closeTimer = null;
  }

  private after(ms: number, run: () => void): number {
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  private clearTimers(): void {
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers.clear();
    if (this.exitTimer !== null) {
      window.clearTimeout(this.exitTimer);
      this.exitTimer = null;
    }
  }

  /** Frees what belongs to the screenshot: timers, speech, the edited picture and its object URL. */
  private releaseResources(): void {
    this.clearTimers();
    this.textRequest += 1;
    this.redactRequest += 1;
    this.player.stop();
    if (this.objectUrl) this.revokeObjectUrl(this.objectUrl);
    this.objectUrl = null;
    this.image = null;
    this.original = null;
    this.edit = EMPTY_EDIT;
    this.editedPng = null;
    this.barrier = Promise.resolve();
    this.failures = { count: 0 };
    this.making = null;
  }

  private async log(level: 'error' | 'warn', message: string): Promise<void> {
    await this.bridge.invoke('app:log', { level, scope: 'studio', message }).catch(() => undefined);
  }
}
