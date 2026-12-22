import { create } from 'zustand';
import type { TranslateCode, Translator } from '@shared/circle/translate';
import type { Rect } from '@shared/geometry';
import type { CircleSession, OcrResultDto } from '@shared/ipc/types';
import type { SettingsViewFor } from '@shared/settingsViews';
import type { BarPlace } from './translate/layout';
import type { Segment } from './translate/segments';

/** The settings as far as the main process gives them to the circle. */
export type CircleSettings = SettingsViewFor<'circle'>;

export type CirclePhase = 'idle' | 'drawing' | 'selected' | 'closing';
export type SelectionSource = 'lasso' | 'rect' | 'tap' | 'keyboard';

export interface OcrState {
  status: 'idle' | 'loading' | 'done' | 'error';
  result: OcrResultDto | null;
  /** Trimmed text of the selection ('' when nothing was found). */
  text: string;
  message?: string;
}

export interface AiState {
  status: 'idle' | 'streaming' | 'done' | 'error';
  text: string;
  streamId: string | null;
  question: string;
  message?: string;
  /** A word about the answer as it is, shown with it: it was cut off. */
  notice?: string;
}

/**
 * The translation in place of the selection (VI-01). It belongs to the reading that it was made of (`of`), and is drawn
 * only while that is the reading of the selection.
 */
export type TranslateState =
  | { status: 'idle' }
  | { status: 'working'; of: OcrResultDto }
  | { status: 'error'; message: string }
  | {
      status: 'done';
      of: OcrResultDto;
      language: TranslateCode;
      segments: Segment[];
      /** Text of the reading that is not translated: no translation is drawn over it. */
      others: Rect[];
      /** One for each segment; null keeps the original. */
      translations: Array<string | null>;
      translator: Translator;
      /** The original is shown, the translation put aside. */
      hidden: boolean;
      notice?: string;
      cut: boolean;
      held: number;
      /** What is drawn over the screen, once measured, and how many pieces could not be drawn so that they can be read. */
      drawn?: { boxes: Rect[]; crowded: number; bar?: BarPlace };
    };

export interface CircleState {
  session: CircleSession | null;
  /** Mounted and visible (drives the exit animation). */
  visible: boolean;
  phase: CirclePhase;
  selection: Rect | null;
  selectionSource: SelectionSource | null;
  /** Increments with every new selection so animations restart. */
  selectionId: number;
  /** A tap is being resolved by OCR; where it happened (for the pulse). */
  tapPoint: { x: number; y: number } | null;
  hintVisible: boolean;
  sheetOpen: boolean;
  /** Shift applied to the frozen screen so the selection stays above the results sheet. */
  sceneOffset: number;
  ocr: OcrState;
  ai: AiState;
  speaking: boolean;
  settings: CircleSettings | null;
  translate: TranslateState;
  /** The language picked here; until one is, the session says which. */
  translateTo: TranslateCode | null;
  /** The question being typed about the selection. */
  askDraft: string;
  /** The results were asked for from the translation bar, which is gone: the focus goes into them. */
  focusResults: boolean;
}

export interface CircleStoreActions {
  reset: () => void;
  setSession: (session: CircleSession) => void;
  setVisible: (visible: boolean) => void;
  setPhase: (phase: CirclePhase) => void;
  setSelection: (selection: Rect | null, source?: SelectionSource | null) => void;
  setTapPoint: (point: { x: number; y: number } | null) => void;
  setHintVisible: (visible: boolean) => void;
  setSheetOpen: (open: boolean) => void;
  setSceneOffset: (offset: number) => void;
  setOcr: (ocr: OcrState) => void;
  setAi: (ai: Partial<AiState>) => void;
  setSpeaking: (speaking: boolean) => void;
  setSettings: (settings: CircleSettings) => void;
  setTranslate: (translate: TranslateState) => void;
  setTranslateTo: (language: TranslateCode) => void;
  setAskDraft: (askDraft: string) => void;
  setFocusResults: (focusResults: boolean) => void;
}

export const IDLE_OCR: OcrState = { status: 'idle', result: null, text: '' };
export const IDLE_AI: AiState = { status: 'idle', text: '', streamId: null, question: '' };
export const IDLE_TRANSLATE: TranslateState = { status: 'idle' };

const initial: CircleState = {
  session: null,
  visible: false,
  phase: 'idle',
  selection: null,
  selectionSource: null,
  selectionId: 0,
  tapPoint: null,
  hintVisible: true,
  sheetOpen: false,
  sceneOffset: 0,
  ocr: IDLE_OCR,
  ai: IDLE_AI,
  speaking: false,
  settings: null,
  translate: IDLE_TRANSLATE,
  translateTo: null,
  askDraft: '',
  focusResults: false,
};

export const useCircleStore = create<CircleState & CircleStoreActions>()((set) => ({
  ...initial,
  reset: () => set((state) => ({ ...initial, settings: state.settings })),
  setSession: (session) => set({ session }),
  setVisible: (visible) => set({ visible }),
  setPhase: (phase) => set({ phase }),
  setSelection: (selection, source = null) =>
    set((state) => ({
      selection,
      selectionSource: selection ? (source ?? state.selectionSource) : null,
      selectionId: selection && source ? state.selectionId + 1 : state.selectionId,
    })),
  setTapPoint: (tapPoint) => set({ tapPoint }),
  setHintVisible: (hintVisible) => set({ hintVisible }),
  setSheetOpen: (sheetOpen) => set({ sheetOpen }),
  setSceneOffset: (sceneOffset) => set({ sceneOffset }),
  setOcr: (ocr) => set({ ocr }),
  setAi: (ai) => set((state) => ({ ai: { ...state.ai, ...ai } })),
  setSpeaking: (speaking) => set({ speaking }),
  setSettings: (settings) => set({ settings }),
  setTranslate: (translate) => set({ translate }),
  setTranslateTo: (translateTo) => set({ translateTo }),
  setAskDraft: (askDraft) => set({ askDraft }),
  setFocusResults: (focusResults) => set({ focusResults }),
}));

/** Keeps the selection above the results sheet by shifting the frozen screen upwards. */
export function sceneOffsetFor(
  selection: Rect | null,
  viewportHeight: number,
  sheetHeight: number,
  margin = 24,
): number {
  if (!selection) return 0;
  const visibleBottom = viewportHeight - sheetHeight - margin;
  const overflow = selection.y + selection.height - visibleBottom;
  if (overflow <= 0) return 0;
  const room = Math.max(0, selection.y - margin);
  return -Math.min(overflow, room);
}
