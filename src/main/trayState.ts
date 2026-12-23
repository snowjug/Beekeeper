import type { TrayController, TrayState } from './tray';

/** Who holds the microphone open: the pages of the assistant, or the dictation of the main process. */
export type MicHolder = 'window' | 'dictation';

/** Combines "microphone active" and "wake word armed" into the one tray icon state. */
export class TrayStateMachine {
  private readonly holders = new Set<MicHolder>();
  private wakeArmed = false;

  constructor(private readonly tray: Pick<TrayController, 'setState'>) {}

  /** Each holder opens and closes only its own: the icon says listening while any holds it. Without a holder, "off" closes all of them. */
  setMicActive(active: boolean, holder?: MicHolder): void {
    if (active) this.holders.add(holder ?? 'window');
    else if (holder === undefined) this.holders.clear();
    else this.holders.delete(holder);
    this.apply();
  }

  setWakeArmed(armed: boolean): void {
    this.wakeArmed = armed;
    this.apply();
  }

  get state(): TrayState {
    if (this.holders.size > 0) return 'listening';
    return this.wakeArmed ? 'armed' : 'idle';
  }

  private apply(): void {
    this.tray.setState(this.state);
  }
}
