import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Toggle } from '@renderer/components/Toggle';

afterEach(cleanup);

describe('the knob of a switch (UX-17)', () => {
  const knobOf = (container: HTMLElement): HTMLElement => {
    const knob = container.querySelector<HTMLElement>('[role="switch"] > span');
    if (knob === null) throw new Error('the switch has no knob');
    return knob;
  };

  it('is what shows on the accent when the switch is on, so that a very light accent does not hide it, and white when it is off', () => {
    const { container, rerender } = render(
      <Toggle checked label="Autostart" onChange={() => undefined} />,
    );
    expect([...knobOf(container).classList]).toContain('bg-accent-knob');
    expect([...knobOf(container).classList]).not.toContain('bg-white');
    rerender(<Toggle checked={false} label="Autostart" onChange={() => undefined} />);
    expect([...knobOf(container).classList]).toContain('bg-white');
    expect([...knobOf(container).classList]).not.toContain('bg-accent-knob');
  });
});
