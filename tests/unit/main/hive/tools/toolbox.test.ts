import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';

const make = (name: string) =>
  defineTool({
    name,
    description: `The ${name} tool`,
    args: z.object({}).strict(),
    plan: () => ({ ok: false, message: 'not run here' }),
  });

describe('which tools are offered', () => {
  it('is all of them when nothing says otherwise', () => {
    const box = new Toolbox([make('open_app'), make('click')]);
    expect(box.names()).toEqual(['open_app', 'click']);
    expect(box.definitions().map((tool) => tool.name)).toEqual(['open_app', 'click']);
    expect(box.get('click')?.name).toBe('click');
  });

  it('is asked at every look-up, so that a switch takes effect on the very next call', () => {
    const state = { screen: false };
    const box = new Toolbox([make('open_app'), make('click')], {
      visible: (tool) => tool.name !== 'click' || state.screen,
    });
    expect(box.names()).toEqual(['open_app']);
    expect(box.definitions().map((tool) => tool.name)).toEqual(['open_app']);
    // A model may call a tool it was never shown: it is not there for it.
    expect(box.get('click')).toBeUndefined();
    expect(box.get('open_app')?.name).toBe('open_app');

    state.screen = true;
    expect(box.names()).toEqual(['open_app', 'click']);
    expect(box.get('click')?.name).toBe('click');

    state.screen = false;
    expect(box.get('click')).toBeUndefined();
  });

  it('still refuses a name that is used twice or cannot be called, whether it is offered or not', () => {
    const never = { visible: () => false };
    expect(() => new Toolbox([make('a_tool'), make('a_tool')], never)).toThrow(/Two tools/);
    expect(() => new Toolbox([make('Bad-Name')], never)).toThrow(/not a name/);
  });
});
