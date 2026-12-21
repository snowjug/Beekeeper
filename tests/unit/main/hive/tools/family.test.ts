import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AnyCommandModule } from '@main/commands/types';
import type { ToolFamily } from '@main/hive/tools/family';
import { defineTool } from '@main/hive/tools/types';
import { buildQueen, call, done, text } from './support/queenHarness';

function pingTool(name: string, command: string) {
  return defineTool({
    name,
    description: 'Says that it was called.',
    args: z.object({ word: z.string().max(20) }).strict(),
    plan: ({ word }) => ({
      ok: true,
      command,
      slots: { word },
      gate: { kind: 'info.query', summary: `Ping ${word}` },
    }),
  });
}

function pingModule(id: string, number: number, ran: (word: string) => void): AnyCommandModule {
  return {
    id,
    number,
    group: 'assistant',
    title: 'Ping',
    icon: 'check',
    examples: [],
    match: () => null,
    run: (slots, ctx) => {
      const { word } = slots as { word: string };
      ran(word);
      return {
        cards: [
          {
            kind: 'status',
            id: ctx.newId(),
            createdAt: ctx.now.getTime(),
            tone: 'success',
            icon: 'check',
            title: `Pong ${word}`,
          },
        ],
      };
    },
  };
}

function familyOf(
  id: string,
  ran: (word: string) => void,
  visible?: ToolFamily['visible'],
): ToolFamily {
  return {
    id,
    tools: [pingTool(`${id}_ping`, `${id}-ping`)],
    modules: [pingModule(`${id}-ping`, 150, ran)],
    ...(visible === undefined ? {} : { visible }),
  };
}

describe('a family of tools that is handed to the Queen', () => {
  it('is offered to the model, and its tool runs its module under the gate', async () => {
    const ran = vi.fn();
    const built = buildQueen({
      families: [familyOf('demo', ran)],
      turns: [
        [call('demo_ping', { word: 'one' }, 'a'), done],
        [text('Done.'), done],
      ],
    });
    built.queen.port.start('ping the demo');
    await built.queen.manager.idle();

    expect(built.requests[0]?.tools?.map((tool) => tool.name)).toContain('demo_ping');
    expect(ran).toHaveBeenCalledWith('one');
    // The step went through Guardian: it is on record, as the kind that the tool asked for.
    expect(
      built.audit
        .recent()
        .some((entry) => entry.type === 'decision' && entry.kind === 'info.query'),
    ).toBe(true);
    // What the module said is what the model is told next.
    const told = JSON.stringify(built.requests[1]?.messages);
    expect(told).toContain('Pong one');
    expect(built.queen.manager.list()[0]).toMatchObject({ state: 'succeeded' });
  });

  it('is asked again for every look, so that a switch takes effect on the very next call', async () => {
    const ran = vi.fn();
    let on = true;
    const built = buildQueen({
      families: [familyOf('demo', ran, () => on)],
      turns: [
        [call('demo_ping', { word: 'one' }, 'a'), done],
        [call('demo_ping', { word: 'two' }, 'b'), done],
        [text('Done.'), done],
      ],
    });
    // The switch is turned off after the first call has run.
    const original = ran.getMockImplementation();
    ran.mockImplementation((word: string) => {
      original?.(word);
      on = false;
    });
    built.queen.port.start('ping the demo twice');
    await built.queen.manager.idle();

    expect(built.requests[0]?.tools?.map((tool) => tool.name)).toContain('demo_ping');
    expect(built.requests[1]?.tools?.map((tool) => tool.name) ?? []).not.toContain('demo_ping');
    // The second call finds no such tool: the module did not run again, and the model is told which tools there are.
    expect(ran).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(built.requests[2]?.messages)).toContain('There is no tool called');
  });

  it('is held to the same rules as the tools that were there: one name is one tool', () => {
    expect(() =>
      buildQueen({ families: [familyOf('demo', vi.fn()), familyOf('demo', vi.fn())] }),
    ).toThrow(/Two tools are called "demo_ping"/);
  });

  it('may not take the name of a command module that is there, which would never run', () => {
    const clash: ToolFamily = {
      id: 'clash',
      tools: [pingTool('clash_ping', 'open-app')],
      modules: [pingModule('open-app', 151, vi.fn())],
    };
    expect(() => buildQueen({ families: [clash] })).toThrow(
      /Two command modules are called "open-app"/,
    );
  });

  it('may not give two of its own modules one id', () => {
    const twice: ToolFamily = {
      id: 'twice',
      tools: [pingTool('twice_ping', 'twice-ping')],
      modules: [pingModule('twice-ping', 152, vi.fn()), pingModule('twice-ping', 153, vi.fn())],
    };
    expect(() => buildQueen({ families: [twice] })).toThrow(
      /Two command modules are called "twice-ping"/,
    );
  });
});
