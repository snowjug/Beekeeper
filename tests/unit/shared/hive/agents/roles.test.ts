import { describe, expect, it } from 'vitest';
import { ACTION_CATALOG, ACTION_KINDS, CAPABILITIES, riskRank } from '@shared/guardian/actions';
import { freezeLimits, narrowLimits } from '@shared/guardian/agent';
import { hasUnseen } from '@shared/guardian/text';
import { KITS, PLANNER_TOOLS, TOOL_KITS, kindsOfKits, kitOfTool } from '@shared/hive/agents/kits';
import {
  BUILTIN_ROLES,
  ROLE_IDS,
  limitsOf,
  mayRunBeside,
  roleOf,
  toolNamesOf,
} from '@shared/hive/agents/roles';

const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/;

describe('the kits of tools', () => {
  it('put each tool in one kit only, under a name that a model can call, and none of the planner’s own in any', () => {
    const seen = new Map<string, string>();
    for (const kit of TOOL_KITS) {
      for (const tool of KITS[kit].tools) {
        expect(tool, `${tool} in ${kit}`).toMatch(TOOL_NAME);
        expect(seen.get(tool), `${tool} is in two kits`).toBeUndefined();
        seen.set(tool, kit);
        expect(PLANNER_TOOLS).not.toContain(tool);
      }
    }
    expect(seen.size).toBeGreaterThan(40);
  });

  it('say what a tool is in, and nothing of a tool that no kit has', () => {
    for (const kit of TOOL_KITS) {
      for (const tool of KITS[kit].tools) expect(kitOfTool(tool)).toBe(kit);
    }
    for (const unknown of ['ask_user', 'delegate', 'made_up', 'constructor', '__proto__', '']) {
      expect(kitOfTool(unknown)).toBeNull();
    }
  });

  it('list only kinds of step of the catalogue, each once, and no kind that is never allowed', () => {
    for (const kit of TOOL_KITS) {
      const { kinds } = KITS[kit];
      expect(new Set(kinds).size, kit).toBe(kinds.length);
      for (const kind of kinds) {
        expect(ACTION_KINDS, `${kit}: ${kind}`).toContain(kind);
        expect(ACTION_CATALOG[kind].risk, `${kit}: ${kind}`).not.toBe('forbidden');
      }
    }
  });

  it('give every kit that has tools the kinds that they ask for, and a kit without tools asks for nothing', () => {
    for (const kit of TOOL_KITS) {
      const { tools, kinds } = KITS[kit];
      expect(tools.length > 0, kit).toBe(kinds.length > 0);
    }
  });

  it('put the kinds of several kits together without repeating one, in the order of the kits', () => {
    expect(kindsOfKits(['calc', 'web-lookup'])).toEqual(['info.query', 'info.lookup']);
    expect(kindsOfKits([])).toEqual([]);
    expect(kindsOfKits(['notes', 'calc'])).toEqual(['note.write', 'note.delete', 'info.query']);
  });
});

describe('the bees', () => {
  it('are the roles that can be named, in order, each with its own name', () => {
    expect(BUILTIN_ROLES.map((role) => role.id)).toEqual([...ROLE_IDS]);
    expect(new Set(BUILTIN_ROLES.map((role) => role.name)).size).toBe(BUILTIN_ROLES.length);
    for (const role of BUILTIN_ROLES) {
      expect(role.name).toMatch(/^[A-Z][a-z]+ Bee$/);
      expect(roleOf(role.id)).toBe(role);
    }
    for (const unknown of ['queen', 'custom-x', 'constructor', '__proto__', '', 'Worker']) {
      expect(roleOf(unknown)).toBeUndefined();
    }
  });

  it('are never shown a tool that Guardian would always refuse: nothing that their kits may ask is above their ceiling', () => {
    for (const role of BUILTIN_ROLES) {
      for (const kind of limitsOf(role).kinds ?? []) {
        expect(
          riskRank(ACTION_CATALOG[kind].risk),
          `${role.id} may ask ${kind}`,
        ).toBeLessThanOrEqual(riskRank(role.ceiling));
      }
    }
  });

  it('are given the permissions that their tools need, and no other', () => {
    for (const role of BUILTIN_ROLES) {
      const needed = new Set(
        (limitsOf(role).kinds ?? []).flatMap((kind) => {
          const { capability } = ACTION_CATALOG[kind] as { capability?: string };
          return capability === undefined ? [] : [capability];
        }),
      );
      expect([...needed].sort(), role.id).toEqual([...role.capabilities].sort());
      for (const capability of role.capabilities) expect(CAPABILITIES).toContain(capability);
    }
  });

  it('may use the internet only when one of their tools sends words to a service on it', () => {
    for (const role of BUILTIN_ROLES) {
      const sends = (limitsOf(role).kinds ?? []).some(
        (kind) => (ACTION_CATALOG[kind] as { network?: boolean }).network === true,
      );
      expect(role.network, role.id).toBe(sends);
    }
  });

  it('keep what they learn from outside apart from what they know of the user: no bee has the tools of both', () => {
    for (const role of BUILTIN_ROLES) {
      expect(role.kits.includes('web-lookup') && role.kits.includes('local-info'), role.id).toBe(
        false,
      );
      expect(role.network && role.kits.includes('local-info'), role.id).toBe(false);
    }
  });

  it('say which of them may work beside others: only the ones that look and change nothing', () => {
    expect(Object.fromEntries(BUILTIN_ROLES.map((role) => [role.id, mayRunBeside(role)]))).toEqual({
      worker: false,
      scout: true,
      memory: true,
      doctor: true,
      developer: true,
      vision: false,
    });
  });

  it('tell it by the kinds of step that the kits may ask for, and not by the ceiling: a page that is read changes nothing, a note does', () => {
    expect(mayRunBeside({ kits: ['calc', 'web-lookup', 'web'] })).toBe(true);
    expect(mayRunBeside({ kits: ['web'] })).toBe(true);
    expect(mayRunBeside({ kits: ['web', 'timers'] })).toBe(false);
    expect(mayRunBeside({ kits: ['notes'] })).toBe(false);
    expect(mayRunBeside({ kits: ['web', 'screen'] })).toBe(false);
    expect(mayRunBeside({ kits: ['web', 'look'] })).toBe(false);
    expect(mayRunBeside({ kits: ['window'] })).toBe(false);
    for (const role of BUILTIN_ROLES.filter((one) => mayRunBeside(one))) {
      for (const kind of limitsOf(role).kinds ?? []) {
        const spec = ACTION_CATALOG[kind] as { risk: string; changesNothing?: boolean };
        expect(spec.risk === 'observe' || spec.changesNothing === true, `${role.id}: ${kind}`).toBe(
          true,
        );
      }
    }
  });

  it('give the Scout Bee the reading of a page, which is the one step above a look that it may take, and the Worker Bee and the Doctor Bee none', () => {
    const scout = roleOf('scout');
    if (scout === undefined) throw new Error('no scout');
    expect(scout.kits).toEqual(['calc', 'web-lookup', 'web']);
    expect(scout.ceiling).toBe('medium');
    expect(limitsOf(scout).kinds).toEqual(['info.query', 'info.lookup', 'net.fetch']);
    expect(toolNamesOf(scout)).toContain('fetch_page');
    for (const other of BUILTIN_ROLES.filter((role) => role.id !== 'scout')) {
      expect(limitsOf(other).kinds, other.id).not.toContain('net.fetch');
    }
    // The only kind above a look that it may ask for is one that changes nothing on this PC.
    const above = (limitsOf(scout).kinds ?? []).filter(
      (kind) => riskRank(ACTION_CATALOG[kind].risk) > riskRank('observe'),
    );
    expect(above).toEqual(['net.fetch']);
  });

  it('give the Doctor Bee the one tool that looks at the PC and the permission for it, and nothing that changes anything: the fix is the Queen’s', () => {
    const doctor = roleOf('doctor');
    if (doctor === undefined) throw new Error('no doctor');
    expect(toolNamesOf(doctor)).toEqual(['check_pc']);
    expect(limitsOf(doctor)).toEqual({
      name: 'Doctor Bee',
      ceiling: 'observe',
      kinds: ['system.inspect'],
      capabilities: ['diagnostics'],
      network: false,
    });
    expect(limitsOf(doctor).kinds).not.toContain('app.close');
    expect(limitsOf(doctor).kinds).not.toContain('app.forceClose');
  });

  it('have plain words of ours for what they are told and what they are called, and a budget that is bounded', () => {
    for (const role of BUILTIN_ROLES) {
      for (const text of [role.name, role.purpose, role.prompt]) {
        expect(hasUnseen(text), `${role.id}: ${text}`).toBe(false);
        expect(text.trim()).toBe(text);
      }
      expect(role.name.length).toBeLessThanOrEqual(24);
      expect(role.purpose.length).toBeLessThanOrEqual(220);
      expect(role.prompt.length).toBeLessThanOrEqual(700);
      const { maxSteps, maxToolCalls, maxMillis } = role.budget;
      expect(Number.isInteger(maxSteps) && maxSteps >= 1 && maxSteps <= 12, role.id).toBe(true);
      expect(Number.isInteger(maxToolCalls) && maxToolCalls >= 0 && maxToolCalls <= 24).toBe(true);
      expect(maxMillis).toBeGreaterThan(0);
      expect(maxMillis).toBeLessThanOrEqual(10 * 60_000);
      // A bee with no tools has no tool calls to spend.
      expect(maxToolCalls === 0, role.id).toBe(toolNamesOf(role).length === 0);
    }
  });

  it('make their limits from the role alone, as a new copy each time that the table cannot be widened by', () => {
    const worker = roleOf('worker');
    if (worker === undefined) throw new Error('no worker');
    const first = limitsOf(worker);
    const second = limitsOf(worker);
    expect(first).toEqual(second);
    expect(first.kinds).not.toBe(second.kinds);
    expect(first).toMatchObject({
      name: 'Worker Bee',
      ceiling: 'medium',
      capabilities: ['files'],
      network: false,
    });
    expect(first.kinds).toContain('timer.set');
    expect(first.kinds).not.toContain('info.lookup');
    expect(first.kinds).not.toContain('app.close');
    expect(Object.isFrozen(freezeLimits(first).kinds)).toBe(true);
  });

  it('can only be narrowed further by the limits of the one that handed them the step', () => {
    const scout = roleOf('scout');
    if (scout === undefined) throw new Error('no scout');
    const own = limitsOf(scout);
    const narrowed = narrowLimits(own, {
      ceiling: 'observe',
      kinds: ['info.query'],
      capabilities: [],
      network: false,
    });
    expect(narrowed).toMatchObject({ name: 'Scout Bee', kinds: ['info.query'], network: false });
    const widest = narrowLimits(own, {
      ceiling: 'critical',
      kinds: null,
      capabilities: ['files', 'screen'],
      network: true,
    });
    expect(widest).toEqual(freezeLimits(own));
  });
});
