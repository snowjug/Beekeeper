import { describe, expect, it } from 'vitest';
import {
  ACTION_CATALOG,
  ACTION_KINDS,
  CAPABILITIES,
  changesNothing,
  isActionKind,
  maxRisk,
  RISKS,
  riskAtLeast,
  riskRank,
  specOf,
} from '@shared/guardian/actions';

describe('the action catalogue', () => {
  it('gives every kind a label and a known risk and capability', () => {
    expect(ACTION_KINDS.length).toBeGreaterThan(25);
    for (const kind of ACTION_KINDS) {
      const spec = specOf(kind);
      expect(spec.label.length, kind).toBeGreaterThan(3);
      expect(RISKS, kind).toContain(spec.risk);
      if (spec.capability !== undefined) expect(CAPABILITIES, kind).toContain(spec.capability);
    }
  });

  it('uses dotted ids made of a family and a verb', () => {
    for (const kind of ACTION_KINDS) expect(kind).toMatch(/^[a-z]+\.[a-zA-Z]+$/);
  });

  it('only lets observations carry a capability, apart from what moves what is on the clipboard, and every capability has one', () => {
    const used = new Set<string>();
    // Pasting puts what is on the clipboard into a window, and a copy of the history or a rewrite of it is put back there: each needs the clipboard permission as reading does.
    const movesCopies = ['clipboard.paste', 'clipboard.transfer', 'clipboard.put'];
    for (const kind of ACTION_KINDS) {
      const spec = specOf(kind);
      if (spec.capability === undefined) continue;
      if (!movesCopies.includes(kind)) expect(spec.risk, kind).toBe('observe');
      used.add(spec.capability);
    }
    expect([...used].sort()).toEqual([...CAPABILITIES].sort());
    expect(specOf('clipboard.paste')).toMatchObject({ risk: 'medium', capability: 'clipboard' });
  });

  it('keeps what runs on the PC apart from its plain figures: one needs a permission and the other asks nothing', () => {
    expect(specOf('system.inspect')).toMatchObject({
      risk: 'observe',
      capability: 'diagnostics',
      scope: 'system',
    });
    expect(specOf('system.info').capability).toBeUndefined();
  });

  it('rates the reading of a web page for what it sends and not for what it changes, and says that it changes nothing', () => {
    expect(specOf('net.fetch')).toMatchObject({
      risk: 'medium',
      scope: 'system',
      network: true,
      changesNothing: true,
    });
    expect(specOf('net.fetch').capability).toBeUndefined();
    // Only that kind is rated above a look and changes nothing; every look does.
    const reads = ACTION_KINDS.filter(
      (kind) => changesNothing(kind) && specOf(kind).risk !== 'observe',
    );
    expect(reads).toEqual(['net.fetch', 'plugin.call']);
    expect(changesNothing('info.lookup')).toBe(true);
    expect(changesNothing('input.click')).toBe(false);
    expect(changesNothing('file.write')).toBe(false);
  });

  it('keeps the dangerous kinds at the top of the scale', () => {
    expect(specOf('power.shutdown').risk).toBe('critical');
    expect(specOf('trash.empty').risk).toBe('critical');
    expect(specOf('app.forceClose').risk).toBe('critical');
    expect(specOf('file.delete').risk).toBe('high');
    expect(specOf('message.send').risk).toBe('high');
    expect(specOf('credential.enter').risk).toBe('forbidden');
    expect(specOf('privilege.elevate').risk).toBe('forbidden');
    expect(specOf('guardian.change').risk).toBe('forbidden');
    expect(ACTION_CATALOG['input.click'].risk).toBe('medium');
  });

  it('recognises only listed kinds', () => {
    expect(isActionKind('input.click')).toBe(true);
    expect(isActionKind('shell.run')).toBe(false);
    expect(isActionKind('__proto__')).toBe(false);
    expect(isActionKind('toString')).toBe(false);
    expect(isActionKind(42)).toBe(false);
  });
});

describe('the risk scale', () => {
  it('orders observe < low < medium < high < critical < forbidden', () => {
    const ranks = RISKS.map(riskRank);
    expect(ranks).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('compares and combines risks', () => {
    expect(riskAtLeast('high', 'medium')).toBe(true);
    expect(riskAtLeast('medium', 'medium')).toBe(true);
    expect(riskAtLeast('low', 'medium')).toBe(false);
    expect(maxRisk('low', 'high')).toBe('high');
    expect(maxRisk('critical', 'medium')).toBe('critical');
    expect(maxRisk('medium', 'medium')).toBe('medium');
  });
});
