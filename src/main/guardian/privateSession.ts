/**
 * A private session: for as long as it is on, Beekeeper does not save what you ask (no history), does not
 * carry it into later requests and leaves what a step was about out of the audit log. It lives in memory
 * only, so it is off again after a restart ("per session"), and it is off by default.
 */
export class PrivateSession {
  private on = false;
  private readonly listeners = new Set<(on: boolean) => void>();

  isOn(): boolean {
    return this.on;
  }

  /** Switches it; true when that changed anything. Listeners run once per change. */
  set(on: boolean): boolean {
    if (this.on === on) return false;
    this.on = on;
    for (const listener of [...this.listeners]) {
      try {
        listener(on);
      } catch {
        // A failing listener must not keep the others from hearing about it.
      }
    }
    return true;
  }

  onChange(listener: (on: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
