import { vi } from 'vitest';

/** The window of the assistant bar as the controller of the bar uses it: it can be shown, hidden and given the focus, and it says when it loses the focus. */
export class FakeBarWindow {
  visible = false;
  focused = false;
  readonly listeners = new Map<string, Array<() => void>>();
  readonly show = vi.fn(() => {
    this.visible = true;
  });
  readonly hide = vi.fn(() => {
    this.visible = false;
  });
  readonly focus = vi.fn(() => {
    this.focused = true;
  });
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  readonly setBounds = vi.fn((bounds: { x: number; y: number; width: number; height: number }) => {
    this.bounds = bounds;
  });
  readonly setAlwaysOnTop = vi.fn();

  getBounds(): { x: number; y: number; width: number; height: number } {
    return this.bounds;
  }

  on(event: string, listener: () => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.length ?? 0;
  }

  isVisible(): boolean {
    return this.visible;
  }

  isFocused(): boolean {
    return this.focused;
  }

  emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }

  /** Another window takes the focus, as Windows does when it activates one: the bar is told that it lost it. */
  loseFocus(): void {
    this.focused = false;
    this.emit('blur');
  }
}
