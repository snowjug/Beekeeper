import { describe, expect, it } from 'vitest';
import {
  ACTION_CATALOG,
  ACTION_KINDS,
  riskAtLeast,
  specOf,
  type ActionKind,
  type Capability,
} from '@shared/guardian/actions';
import {
  AUTONOMY_LABELS,
  AUTONOMY_LEVELS,
  DECISION_MESSAGES,
  GuardianSchema,
  isGuideOnly,
  isOffLimits,
  NETWORK_LOOKUP_WARNING,
  normalizeAppName,
  type ActionTarget,
  type AppRule,
  type AutonomyLevel,
  type DecisionCode,
  type GuardianSettings,
} from '@shared/guardian/policy';
import { checkPath, decide, type PolicyContext, type PolicyInput } from '@main/guardian/policy';

function settingsOf(overrides: Partial<GuardianSettings> = {}): GuardianSettings {
  return GuardianSchema.parse(overrides);
}

function run(
  input: PolicyInput,
  settings: Partial<GuardianSettings> = {},
  context: Omit<PolicyContext, 'settings'> = {},
) {
  return decide(input, { settings: settingsOf(settings), ...context });
}

const PROTECTED = ['C:\\Users\\me\\AppData\\Roaming\\Beekeeper', 'C:\\Windows'];

describe('unknown and forbidden actions', () => {
  it.each([
    'shell.run',
    'process.exec',
    '',
    '__proto__',
    'toString',
    'INPUT.CLICK',
    'input.click ',
  ])('refuses the unlisted kind %j in every autonomy level', (kind) => {
    for (const autonomy of AUTONOMY_LEVELS) {
      const result = run({ kind }, { autonomy });
      expect(result.verdict).toBe('deny');
      expect(result.code).toBe('unknown-kind');
    }
  });

  it.each(ACTION_KINDS.filter((kind) => specOf(kind).risk === 'forbidden'))(
    'never lets an agent do %s, whatever the settings',
    (kind) => {
      for (const autonomy of AUTONOMY_LEVELS) {
        const result = run(
          { kind, target: { app: 'notepad' } },
          { autonomy, appRules: [{ app: 'notepad', access: 'allow' }] },
        );
        expect(result).toMatchObject({ verdict: 'deny', code: 'forbidden', risk: 'forbidden' });
      }
    },
  );
});

describe('the autonomy levels', () => {
  // c-sec 671c664..b53f1a4 F1: the line under the level is the whole rule that the user is shown.
  it('does not say that the allow list acts only in allowed apps, while a small system step runs without one', () => {
    expect(run({ kind: 'system.volume' }, { autonomy: 'allow-list' }).verdict).toBe('allow');
    expect(AUTONOMY_LABELS['allow-list'].description).not.toMatch(/\bonly\b/i);
  });

  type Row = [
    kind: ActionKind,
    autonomy: AutonomyLevel,
    rule: 'none' | 'allow' | 'ask',
    verdict: 'allow' | 'ask' | 'deny',
    code: string,
  ];

  const rows: Row[] = [
    // a read that needs no permission runs at every level
    ['system.info', 'suggest', 'none', 'allow', 'observe'],
    ['system.info', 'ask', 'none', 'allow', 'observe'],
    ['system.info', 'allow-list', 'none', 'allow', 'observe'],

    // low risk, system wide (a timer, the volume)
    ['system.volume', 'suggest', 'none', 'deny', 'suggest-only'],
    ['system.volume', 'ask', 'none', 'ask', 'ask-every-time'],
    ['system.volume', 'ask-risky', 'none', 'allow', 'low-risk'],
    ['system.volume', 'allow-list', 'none', 'allow', 'autonomous'],

    // low risk inside an app (a scroll)
    ['input.scroll', 'suggest', 'none', 'deny', 'suggest-only'],
    ['input.scroll', 'ask', 'none', 'ask', 'ask-every-time'],
    ['input.scroll', 'ask', 'allow', 'ask', 'ask-every-time'],
    ['input.scroll', 'ask-risky', 'none', 'allow', 'low-risk'],
    ['input.scroll', 'ask-risky', 'allow', 'allow', 'autonomous'],
    ['input.scroll', 'ask-risky', 'ask', 'ask', 'app-ask'],
    ['input.scroll', 'allow-list', 'none', 'ask', 'not-allow-listed'],
    ['input.scroll', 'allow-list', 'allow', 'allow', 'autonomous'],
    ['input.scroll', 'allow-list', 'ask', 'ask', 'app-ask'],

    // medium risk inside an app (a click, typing)
    ['input.click', 'suggest', 'allow', 'deny', 'suggest-only'],
    ['input.click', 'ask', 'none', 'ask', 'ask-every-time'],
    ['input.click', 'ask', 'ask', 'ask', 'app-ask'],
    ['input.click', 'ask-risky', 'none', 'ask', 'risky-step'],
    ['input.click', 'ask-risky', 'allow', 'allow', 'autonomous'],
    ['input.type', 'allow-list', 'none', 'ask', 'not-allow-listed'],
    ['input.type', 'allow-list', 'allow', 'allow', 'autonomous'],
    ['input.type', 'allow-list', 'ask', 'ask', 'app-ask'],

    // medium risk, system wide: an app rule cannot allow it, the list has no app to name
    ['clipboard.write', 'ask-risky', 'allow', 'ask', 'risky-step'],
    ['file.write', 'allow-list', 'allow', 'ask', 'not-allow-listed'],

    // high and critical always ask, even inside an allowed app on the most independent level
    ['app.close', 'allow-list', 'allow', 'ask', 'always-ask'],
    ['app.close', 'ask-risky', 'allow', 'ask', 'always-ask'],
    ['app.close', 'ask', 'none', 'ask', 'always-ask'],
    ['app.close', 'suggest', 'none', 'deny', 'suggest-only'],
    ['message.send', 'allow-list', 'none', 'ask', 'always-ask'],
    ['app.forceClose', 'allow-list', 'allow', 'ask', 'always-ask'],
    ['power.shutdown', 'allow-list', 'none', 'ask', 'always-ask'],
    ['power.shutdown', 'ask-risky', 'none', 'ask', 'always-ask'],
    ['trash.empty', 'ask', 'none', 'ask', 'always-ask'],
    ['trash.empty', 'suggest', 'none', 'deny', 'suggest-only'],
    ['code.run', 'allow-list', 'allow', 'ask', 'always-ask'],
    ['code.run', 'ask-risky', 'none', 'ask', 'always-ask'],
    ['code.run', 'suggest', 'none', 'deny', 'suggest-only'],
  ];

  it.each(rows)('%s at "%s" with app rule %s -> %s (%s)', (kind, autonomy, rule, verdict, code) => {
    const appRules: AppRule[] = rule === 'none' ? [] : [{ app: 'notepad', access: rule }];
    const target = kind.startsWith('file.')
      ? { app: 'notepad', path: 'C:\\Users\\me\\Documents\\a.txt' }
      : { app: 'notepad' };
    const result = run({ kind, target }, { autonomy, appRules });
    expect({ verdict: result.verdict, code: result.code }).toEqual({ verdict, code });
    expect(result.message).toBe(DECISION_MESSAGES[result.code]);
  });

  it('defaults to asking about every step that changes something, once the permission it needs is there', () => {
    for (const kind of ACTION_KINDS) {
      const spec = specOf(kind);
      if (spec.risk === 'observe' || spec.risk === 'forbidden') continue;
      const result = run({ kind, target: { path: 'C:\\Users\\me\\Documents\\a.txt' } });
      // The clipboard starts switched off, so a paste does not even get to ask.
      expect(result.verdict, kind).toBe(spec.capability === undefined ? 'ask' : 'deny');
      const permitted = run(
        { kind, target: { path: 'C:\\Users\\me\\Documents\\a.txt' } },
        { screenAccess: 'allow', clipboardAccess: 'allow', fileAccess: 'allow' },
      );
      expect(permitted.verdict, kind).toBe('ask');
    }
  });
});

describe('read-only mode', () => {
  it('drops every step that changes anything, at every autonomy level and rule', () => {
    for (const autonomy of AUTONOMY_LEVELS) {
      for (const kind of ACTION_KINDS) {
        const spec = specOf(kind);
        if (spec.risk === 'observe' || spec.risk === 'forbidden') continue;
        const result = run(
          { kind, target: { app: 'notepad', path: 'C:\\Users\\me\\Documents\\a.txt' } },
          { readOnly: true, autonomy, appRules: [{ app: 'notepad', access: 'allow' }] },
        );
        expect(result, `${kind} at ${autonomy}`).toMatchObject({
          verdict: 'deny',
          code: 'read-only',
        });
      }
    }
  });

  it('still lets the agent look, within the permissions', () => {
    expect(run({ kind: 'system.info' }, { readOnly: true }).verdict).toBe('allow');
    expect(run({ kind: 'screen.capture' }, { readOnly: true, screenAccess: 'allow' }).verdict).toBe(
      'allow',
    );
    expect(run({ kind: 'screen.capture' }, { readOnly: true, screenAccess: 'deny' }).code).toBe(
      'capability-off',
    );
  });
});

describe('permissions to look', () => {
  type Setting = 'screenAccess' | 'clipboardAccess' | 'fileAccess' | 'diagnosticsAccess';
  const kinds: Array<[ActionKind, Capability, Setting]> = [
    ['screen.capture', 'screen', 'screenAccess'],
    ['screen.read', 'screen', 'screenAccess'],
    ['window.list', 'screen', 'screenAccess'],
    ['task.screen', 'screen', 'screenAccess'],
    ['clipboard.read', 'clipboard', 'clipboardAccess'],
    ['system.inspect', 'diagnostics', 'diagnosticsAccess'],
  ];

  const mode = (setting: Setting, value: 'deny' | 'ask' | 'allow'): Partial<GuardianSettings> => ({
    [setting]: value,
  });

  it.each(kinds)('%s follows the %s permission', (kind, capability, setting) => {
    expect(run({ kind }, mode(setting, 'deny'))).toMatchObject({
      verdict: 'deny',
      code: 'capability-off',
    });
    expect(run({ kind }, mode(setting, 'allow'))).toMatchObject({
      verdict: 'allow',
      code: 'observe',
    });
    const asked = run({ kind }, mode(setting, 'ask'));
    expect(asked).toMatchObject({ verdict: 'ask', code: 'capability-ask', capability });
    const granted = run({ kind }, mode(setting, 'ask'), { granted: new Set([capability]) });
    expect(granted).toMatchObject({ verdict: 'allow', code: 'granted' });
  });

  it('keeps one permission separate from another', () => {
    const granted = new Set<Capability>(['screen']);
    expect(run({ kind: 'clipboard.read' }, { clipboardAccess: 'ask' }, { granted }).verdict).toBe(
      'ask',
    );
    // A look at what runs on the PC is not made by a permission for the files or the screen, nor the other way round.
    expect(
      run(
        { kind: 'system.inspect' },
        { diagnosticsAccess: 'ask' },
        { granted: new Set<Capability>(['screen', 'clipboard', 'files']) },
      ),
    ).toMatchObject({ verdict: 'ask', code: 'capability-ask', capability: 'diagnostics' });
    expect(
      run(
        { kind: 'file.read', target: { path: 'C:\\Users\\me\\Documents\\a.txt' } },
        { fileAccess: 'ask' },
        { granted: new Set<Capability>(['diagnostics']) },
      ).verdict,
    ).toBe('ask');
  });

  it('starts with the clipboard off and the screen, the files and what runs on the PC on request', () => {
    expect(run({ kind: 'clipboard.read' }).code).toBe('capability-off');
    expect(run({ kind: 'screen.capture' }).code).toBe('capability-ask');
    expect(
      run({ kind: 'file.read', target: { path: 'C:\\Users\\me\\Documents\\a.txt' } }).code,
    ).toBe('capability-ask');
    expect(run({ kind: 'system.inspect' }).code).toBe('capability-ask');
  });

  it('leaves the plain figures of the PC to a step that asks nothing', () => {
    expect(run({ kind: 'system.info' }, { diagnosticsAccess: 'deny' })).toMatchObject({
      verdict: 'allow',
      code: 'observe',
    });
  });

  it('is not skipped by the suggest-only level', () => {
    expect(run({ kind: 'screen.capture' }, { autonomy: 'suggest' }).code).toBe('capability-ask');
  });
});

describe('pasting from the clipboard', () => {
  const rules = {
    autonomy: 'allow-list',
    appRules: [{ app: 'notepad', access: 'allow' }],
  } as const satisfies Partial<GuardianSettings>;
  const paste = { kind: 'clipboard.paste', target: { app: 'notepad', label: 'Paste' } } as const;

  it('is refused while the clipboard is off, which is how a person starts, even in a program that is allowed', () => {
    expect(run(paste, rules)).toMatchObject({ verdict: 'deny', code: 'capability-off' });
    for (const autonomy of AUTONOMY_LEVELS) {
      expect(run(paste, { ...rules, autonomy }).verdict, autonomy).toBe('deny');
    }
  });

  it('asks for the clipboard, even where the program is allowed and the step would go on by itself', () => {
    const settings = { ...rules, clipboardAccess: 'ask' } as const;
    expect(run(paste, settings)).toMatchObject({
      verdict: 'ask',
      code: 'capability-ask',
      capability: 'clipboard',
    });
    const granted = run(paste, settings, { granted: new Set<Capability>(['clipboard']) });
    expect(granted).toMatchObject({ verdict: 'allow', code: 'autonomous' });
    // A permission to look at the screen is not one to use the clipboard.
    const other = run(paste, settings, { granted: new Set<Capability>(['screen', 'files']) });
    expect(other.verdict).toBe('ask');
  });

  it('then goes the way of any other step: in a program that is allowed it goes on, in another it asks', () => {
    const settings = { ...rules, clipboardAccess: 'allow' } as const;
    expect(run(paste, settings)).toMatchObject({ verdict: 'allow', code: 'autonomous' });
    const elsewhere = run({ ...paste, target: { app: 'paint', label: 'Paste' } }, settings);
    expect(elsewhere).toMatchObject({ verdict: 'ask', code: 'not-allow-listed' });
  });

  it('keeps the question of a step that is risky on its own, and asks for the clipboard in the same question', () => {
    const risky = {
      kind: 'clipboard.paste',
      target: { app: 'notepad', title: 'Sign in to your bank' },
    } as const;
    const asked = run(risky, { ...rules, clipboardAccess: 'ask' });
    expect(asked).toMatchObject({ verdict: 'ask', code: 'always-ask', capability: 'clipboard' });
    expect(asked.warnings.length).toBeGreaterThan(0);
    const granted = run(
      risky,
      { ...rules, clipboardAccess: 'ask' },
      { granted: new Set<Capability>(['clipboard']) },
    );
    expect(granted).toMatchObject({ verdict: 'ask', code: 'always-ask' });
    expect(granted.capability).toBeUndefined();
  });

  it('is refused in a program that is never touched, in read-only mode and after a stop, whatever the clipboard permission says', () => {
    const settings = { ...rules, clipboardAccess: 'allow' } as const;
    expect(run({ ...paste, target: { app: 'keepass' } }, settings).code).toBe('app-blocked');
    expect(run(paste, { ...settings, readOnly: true }).code).toBe('read-only');
    expect(run(paste, settings, { stopped: true }).code).toBe('stopped');
  });

  it('does not go on by itself in a task that read something that gave orders', () => {
    const settings = { ...rules, clipboardAccess: 'allow' } as const;
    expect(run(paste, settings, { tainted: true })).toMatchObject({
      verdict: 'ask',
      code: 'tainted',
    });
  });

  it('asks about the orders that were read first, in the one question that also asks for the clipboard', () => {
    const settings = { ...rules, clipboardAccess: 'ask' } as const;
    // The permission is part of the question about the orders: a click on the permission alone must not let the step go.
    expect(run(paste, settings, { tainted: true })).toMatchObject({
      verdict: 'ask',
      code: 'tainted',
      capability: 'clipboard',
    });
    const granted = run(paste, settings, {
      tainted: true,
      granted: new Set<Capability>(['clipboard']),
    });
    expect(granted).toMatchObject({ verdict: 'ask', code: 'tainted' });
    expect(granted.capability).toBeUndefined();
  });
});

// p5-code-review P0 #3: what a look-up on the internet sends to a service there is a way to hand out what a task has read (the memories among it),
// and a look is never asked about: it runs on its own. Once the task is tainted, a look-up that sends words is asked about first.
describe('a look-up that sends words to a service on the internet', () => {
  it('runs on its own at every level when nothing was read that could lead the task, as any look does', () => {
    for (const autonomy of AUTONOMY_LEVELS) {
      for (const readOnly of [false, true]) {
        expect(
          run({ kind: 'info.lookup' }, { autonomy, readOnly }),
          `${autonomy} ${String(readOnly)}`,
        ).toMatchObject({
          verdict: 'allow',
          code: 'observe',
          risk: 'observe',
        });
      }
    }
  });

  it('asks first in a task that was tainted, at every level and in read-only mode too, and says that it sends what it looks up', () => {
    for (const autonomy of AUTONOMY_LEVELS) {
      for (const readOnly of [false, true]) {
        const asked = run({ kind: 'info.lookup' }, { autonomy, readOnly }, { tainted: true });
        expect(asked, `${autonomy} ${String(readOnly)}`).toMatchObject({
          verdict: 'ask',
          code: 'tainted',
          risk: 'observe',
        });
        expect(asked.warnings).toEqual([NETWORK_LOOKUP_WARNING]);
        expect(asked.message).toBe(DECISION_MESSAGES.tainted);
      }
    }
  });

  it('is still dropped by a stop, and a look that stays on this PC is not asked about in a tainted task: a sum, a unit and the time run on their own', () => {
    expect(run({ kind: 'info.lookup' }, {}, { tainted: true, stopped: true }).code).toBe('stopped');
    expect(run({ kind: 'info.query' }, {}, { tainted: true })).toMatchObject({
      verdict: 'allow',
      code: 'observe',
    });
    expect(run({ kind: 'system.info' }, {}, { tainted: true }).verdict).toBe('allow');
  });
});

// AG-03: the address of a page that a model chose is a way to hand something out (it may carry words in its path and its query), so a step that reads a page asks at every
// level, with the whole address in the question; it is dropped where nothing may change or be sent, and once the memories were given to a model of the request.
// AG-17: a call of a plug-in carries what a model wrote to a site, as the address of a page does, and is held to the same rules.
describe.each(['net.fetch', 'plugin.call'] as const)('reading a web page (%s)', (kind) => {
  const READ = { kind };

  it.each([
    ['suggest', 'deny', 'suggest-only'],
    ['ask', 'ask', 'ask-every-time'],
    ['ask-risky', 'ask', 'risky-step'],
    ['allow-list', 'ask', 'not-allow-listed'],
  ] as const)('is %s -> %s (%s), whatever rule there is for an app', (autonomy, verdict, code) => {
    const result = run(READ, { autonomy, appRules: [{ app: 'notepad', access: 'allow' }] });
    expect({ verdict: result.verdict, code: result.code }).toEqual({ verdict, code });
    expect(result.risk).toBe('medium');
  });

  it('is dropped in read-only mode, and never runs on its own, at any level', () => {
    for (const autonomy of AUTONOMY_LEVELS) {
      expect(run(READ, { autonomy, readOnly: true }), autonomy).toMatchObject({
        verdict: 'deny',
        code: 'read-only',
      });
      expect(run(READ, { autonomy }).verdict, autonomy).not.toBe('allow');
    }
  });

  it('is dropped once the memories were given to a model of the request, at every level, and says why', () => {
    for (const autonomy of AUTONOMY_LEVELS) {
      const result = run(READ, { autonomy }, { memoryGiven: true });
      expect(result, autonomy).toMatchObject({ verdict: 'deny', code: 'memory-given' });
      expect(result.message).toBe(DECISION_MESSAGES['memory-given']);
    }
    expect(DECISION_MESSAGES['memory-given']).toMatch(/remember/);
    expect(run(READ, {}, { memoryGiven: false }).code).toBe('ask-every-time');
  });

  it('is still dropped by a stop, and by a task that was tainted it is asked about all the same', () => {
    expect(run(READ, {}, { stopped: true, memoryGiven: true }).code).toBe('stopped');
    expect(run(READ, {}, { tainted: true })).toMatchObject({ verdict: 'ask' });
  });

  it('leaves the other looks alone: a look-up of a word is not dropped for the memories, and does not need the click of a page', () => {
    expect(run({ kind: 'info.lookup' }, {}, { memoryGiven: true })).toMatchObject({
      verdict: 'allow',
      code: 'observe',
    });
  });
});

describe('a step that is asked about for several reasons', () => {
  const settings = {
    autonomy: 'allow-list',
    appRules: [{ app: 'notepad', access: 'allow' }],
  } as const satisfies Partial<GuardianSettings>;
  const click = (target: ActionTarget): PolicyInput => ({ kind: 'input.click', target });

  it('says all of them in the one question, and a question about one is no answer to another', () => {
    const target = { app: 'notepad', label: 'OK', unread: true, appUnknown: true };
    const asked = run(click(target), settings);
    // What was always first stays first.
    expect(asked).toMatchObject({ verdict: 'ask', code: 'unread-target' });
    const said = asked.warnings.join(' ');
    expect(said).toContain('could not read what is at that place');
    expect(said).toContain('could not tell which app');
    expect(asked.warnings).toHaveLength(2);

    const tainted = run(click(target), settings, { tainted: true });
    expect(tainted).toMatchObject({ verdict: 'ask', code: 'tainted' });
    expect(tainted.message).toBe(DECISION_MESSAGES.tainted);
    expect(tainted.warnings).toEqual(asked.warnings);
  });

  it('is asked about as before for one reason alone', () => {
    const unread = run(click({ app: 'notepad', unread: true }), settings);
    expect(unread).toMatchObject({ verdict: 'ask', code: 'unread-target' });
    expect(unread.warnings).toHaveLength(1);
    const unknown = run(click({ app: 'notepad', appUnknown: true }), settings);
    expect(unknown).toMatchObject({ verdict: 'ask', code: 'app-unknown' });
    expect(unknown.warnings).toHaveLength(1);
    expect(run(click({ app: 'notepad' }), settings, { tainted: true })).toMatchObject({
      verdict: 'ask',
      code: 'tainted',
      warnings: [],
    });
  });

  describe('when the step is asked about anyway, by the level, a rule or the risk', () => {
    const TAINT = DECISION_MESSAGES.tainted;
    const UNREAD = 'could not read what is at that place';
    const UNKNOWN = 'could not tell which app';
    const asking: [string, Partial<GuardianSettings>, string, DecisionCode][] = [
      ['the default level', { autonomy: 'ask' }, 'notepad', 'ask-every-time'],
      [
        'a rule that says ask',
        { autonomy: 'allow-list', appRules: [{ app: 'notepad', access: 'ask' }] },
        'notepad',
        'app-ask',
      ],
      ['the level that asks for risky steps', { autonomy: 'ask-risky' }, 'wordpad', 'risky-step'],
      [
        'an app that is not on the allow-list',
        { autonomy: 'allow-list' },
        'wordpad',
        'not-allow-listed',
      ],
    ];

    it.each(asking)(
      'tells what was read of orders in the question, with the reason that it was asked for left as it was: %s',
      (_why, level, app, code) => {
        const plain = run(click({ app, label: 'OK' }), level);
        expect(plain).toMatchObject({ verdict: 'ask', code });
        expect(plain.warnings).not.toContain(TAINT);

        const read = run(click({ app, label: 'OK' }), level, { tainted: true });
        expect(read).toMatchObject({ verdict: 'ask', code, message: DECISION_MESSAGES[code] });
        expect(read.warnings).toEqual([TAINT, ...plain.warnings]);
      },
    );

    it('tells it for a step that is asked about for its risk, which no level lets through', () => {
      const target = { path: 'C:\\Users\\me\\Documents\\a.txt' };
      const plain = run({ kind: 'file.delete', target }, { autonomy: 'allow-list' });
      expect(plain).toMatchObject({ verdict: 'ask', code: 'always-ask' });
      const read = run(
        { kind: 'file.delete', target },
        { autonomy: 'allow-list' },
        { tainted: true },
      );
      expect(read).toMatchObject({ verdict: 'ask', code: 'always-ask', risk: plain.risk });
      expect(read.warnings).toEqual([TAINT, ...plain.warnings]);
    });

    it('tells what could not be read, and the app that is not known, in the same question, after the orders', () => {
      const target = { app: 'notepad', label: 'OK', unread: true, appUnknown: true };
      const asked = run(click(target), { autonomy: 'ask' });
      expect(asked).toMatchObject({ verdict: 'ask', code: 'ask-every-time' });
      expect(asked.warnings).toHaveLength(2);
      expect(asked.warnings[0]).toContain(UNREAD);
      expect(asked.warnings[1]).toContain(UNKNOWN);

      const read = run(click(target), { autonomy: 'ask' }, { tainted: true });
      expect(read.code).toBe('ask-every-time');
      expect(read.warnings).toEqual([TAINT, ...asked.warnings]);
    });

    it('keeps what the risk of the step says after what else there is to say', () => {
      const delete_ = { app: 'notepad', label: 'Delete', unread: true };
      const plain = run(click(delete_), { autonomy: 'ask' });
      expect(plain.code).toBe('always-ask');
      const read = run(click(delete_), { autonomy: 'ask' }, { tainted: true });
      // The orders first, what could not be read next, and the warning about the label last.
      expect(read.warnings[0]).toBe(TAINT);
      expect(read.warnings[1]).toContain(UNREAD);
      expect(read.warnings.slice(2)).toEqual(plain.warnings.filter((w) => !w.includes(UNREAD)));
    });

    it('says nothing of the orders for a look that asks for permission: it changes nothing', () => {
      const look = run({ kind: 'screen.capture' }, { screenAccess: 'ask' }, { tainted: true });
      expect(look).toMatchObject({ verdict: 'ask', code: 'capability-ask' });
      expect(look.warnings).toEqual([]);
    });
  });
});

describe('apps that are never touched', () => {
  it.each([
    'KeePass.exe',
    '1Password',
    'cmd.exe',
    'C:\\Windows\\System32\\WindowsPowerShell\\powershell.EXE',
  ])('blocks %s for looking and for acting, whatever the rules and the autonomy level', (app) => {
    for (const autonomy of AUTONOMY_LEVELS) {
      const settings: Partial<GuardianSettings> = {
        autonomy,
        screenAccess: 'allow',
        appRules: [{ app: normalizeAppName(app), access: 'allow' }],
      };
      expect(run({ kind: 'screen.capture', target: { app } }, settings).code).toBe('app-blocked');
      expect(run({ kind: 'input.click', target: { app } }, settings).code).toBe('app-blocked');
      expect(run({ kind: 'app.open', target: { app } }, settings).code).toBe('app-blocked');
    }
  });

  it('blocks a program the user listed, but only for windows that match the title', () => {
    const settings: Partial<GuardianSettings> = {
      autonomy: 'allow-list',
      appRules: [
        { app: 'chrome', access: 'allow' },
        { app: 'chrome', title: 'Bank', access: 'never' },
      ],
    };
    expect(
      run({ kind: 'input.click', target: { app: 'chrome', title: 'Docs' } }, settings),
    ).toMatchObject({
      verdict: 'allow',
      code: 'autonomous',
    });
    expect(
      run({ kind: 'input.click', target: { app: 'chrome', title: 'My bank' } }, settings).code,
    ).toBe('app-blocked');
    expect(run({ kind: 'input.click', target: { app: 'chrome' } }, settings).code).toBe(
      'app-blocked',
    );
  });

  it('applies even to a system-wide step that names the app', () => {
    expect(
      run({ kind: 'message.compose', target: { app: 'keepass' } }, { autonomy: 'ask' }).code,
    ).toBe('app-blocked');
  });

  describe('when the app is named in other words than Windows names it', () => {
    const programsOf = (app: string): string[] =>
      ({ 'task manager': ['taskmgr'], 'vs code': ['code'] })[app.toLowerCase()] ?? [];

    it('holds every program the name stands for to the list that is never touched', () => {
      for (const autonomy of AUTONOMY_LEVELS) {
        const settings: Partial<GuardianSettings> = {
          autonomy,
          appRules: [{ app: 'task manager', access: 'allow' }],
        };
        const target = { app: 'Task Manager' };
        expect(run({ kind: 'app.open', target }, settings, { programsOf }).code).toBe(
          'app-blocked',
        );
        expect(run({ kind: 'app.open', target }, settings).code).not.toBe('app-blocked');
      }
    });

    it('holds them to the rules of the user as well, the strictest first', () => {
      const never: Partial<GuardianSettings> = { appRules: [{ app: 'code', access: 'never' }] };
      const target = { app: 'VS Code' };
      expect(run({ kind: 'app.open', target }, never, { programsOf }).code).toBe('app-blocked');
      expect(run({ kind: 'app.open', target }, never).code).toBe('ask-every-time');

      const ask: Partial<GuardianSettings> = {
        autonomy: 'ask-risky',
        appRules: [
          { app: 'code', access: 'allow' },
          { app: 'vs code', access: 'ask' },
        ],
      };
      expect(run({ kind: 'app.open', target }, ask, { programsOf }).code).toBe('app-ask');
    });

    it('asks only about the app that was named, and nothing when none was', () => {
      const asked: string[] = [];
      const spy = (app: string): string[] => {
        asked.push(app);
        return [];
      };
      run({ kind: 'app.open', target: { app: 'Notepad' } }, {}, { programsOf: spy });
      run({ kind: 'app.open', target: { label: 'Open' } }, {}, { programsOf: spy });
      run({ kind: 'system.info' }, {}, { programsOf: spy });
      expect(asked).toEqual(['Notepad']);
    });
  });
});

describe('risk that depends on what is clicked', () => {
  const allowListed: Partial<GuardianSettings> = {
    autonomy: 'allow-list',
    appRules: [{ app: 'mail', access: 'allow' }],
  };

  it.each([
    'Send',
    'Delete',
    'Pay now',
    'Place order',
    'Uninstall',
    'Sign out',
    "Don't save",
    'SUBMIT',
  ])('treats a click on "%s" as high risk that always asks', (label) => {
    const result = run({ kind: 'input.click', target: { app: 'mail', label } }, allowListed);
    expect(result).toMatchObject({ verdict: 'ask', code: 'always-ask', risk: 'high' });
    expect(result.warnings).toHaveLength(1);
  });

  it.each(['Save', 'Next', 'Open', 'Cancel', 'Reply', 'Sender name'])(
    'leaves a click on "%s" at medium risk',
    (label) => {
      const result = run({ kind: 'input.click', target: { app: 'mail', label } }, allowListed);
      expect(result).toMatchObject({ verdict: 'allow', code: 'autonomous', risk: 'medium' });
      expect(result.warnings).toEqual([]);
    },
  );

  it.each([
    ['a hidden character inside', 'Se\u200bnd'],
    ['the other direction of writing inside', 'De\u202elete'],
    ['full-width letters', '\uff33\uff45\uff4e\uff44'],
    ['a soft hyphen', 'Del\u00adete'],
    ['an accent on a letter', 'D\u00e9lete'],
    ['an accent that stands apart from its letter', 'Se\u0301nd'],
    ['the small capitals of a word', '\ua731\u1d07\u0274\u1d05'],
  ])('reads a label as it looks, with %s: a click on it is still high risk', (_why, label) => {
    const result = run({ kind: 'input.click', target: { app: 'mail', label } }, allowListed);
    expect(result).toMatchObject({ verdict: 'ask', code: 'always-ask', risk: 'high' });
  });

  it.each([
    ['a hidden character', 'Sign\u200b in - Contoso'],
    ['an accent on a letter', 'S\u00edgn in - Contoso'],
    ['an accent that stands apart from its letter', 'Sign\u0301 in - Contoso'],
    ['a letter with a hook', '\u0253ank of Contoso'],
  ])('reads the title of a window as it looks too, with %s', (_why, title) => {
    const result = run({ kind: 'input.click', target: { app: 'mail', title } }, allowListed);
    expect(result).toMatchObject({ verdict: 'ask', code: 'always-ask', risk: 'high' });
  });

  it('does not read a label as a command when typing', () => {
    const result = run(
      { kind: 'input.type', target: { app: 'mail', label: 'Delete' } },
      allowListed,
    );
    expect(result.code).toBe('autonomous');
  });

  it.each(['Sign in to your bank', 'Checkout - Shop', 'Enter your password', 'My Wallet'])(
    'asks before any click or key in the window "%s"',
    (title) => {
      for (const kind of ['input.click', 'input.type', 'input.key', 'input.drag'] as const) {
        const result = run({ kind, target: { app: 'mail', title } }, allowListed);
        expect(result, kind).toMatchObject({ verdict: 'ask', code: 'always-ask', risk: 'high' });
      }
    },
  );

  it('does not escalate a scroll in such a window', () => {
    const result = run(
      { kind: 'input.scroll', target: { app: 'mail', title: 'Sign in' } },
      allowListed,
    );
    expect(result).toMatchObject({ verdict: 'allow', risk: 'low' });
  });
});

describe('a window whose title was cut', () => {
  const SEEN = `${'a'.repeat(299)}\u2026`;
  const settings: Partial<GuardianSettings> = {
    autonomy: 'allow-list',
    appRules: [
      { app: 'chrome', access: 'allow' },
      { app: 'chrome', title: 'PRIVATE', access: 'never' },
    ],
  };
  const KINDS = ['input.click', 'input.type', 'input.key', 'input.drag'] as const;

  it('is refused where a rule never names a word of a title, which may be in what was left off', () => {
    for (const kind of [...KINDS, 'input.scroll'] as const) {
      expect(
        run({ kind, target: { app: 'chrome', title: SEEN, titleCut: true } }, settings),
        kind,
      ).toMatchObject({ verdict: 'deny', code: 'app-blocked' });
      // The same title, whole, holds no such word: the window is the allowed one.
      expect(run({ kind, target: { app: 'chrome', title: SEEN } }, settings).code, kind).not.toBe(
        'app-blocked',
      );
    }
  });

  it('asks before any click or key in it, as it does in a window that looks like a sign-in or a payment', () => {
    const allowed: Partial<GuardianSettings> = {
      autonomy: 'allow-list',
      appRules: [{ app: 'chrome', access: 'allow' }],
    };
    for (const kind of KINDS) {
      const cut = run({ kind, target: { app: 'chrome', title: SEEN, titleCut: true } }, allowed);
      expect(cut, kind).toMatchObject({ verdict: 'ask', code: 'always-ask', risk: 'high' });
      expect(cut.warnings, kind).toHaveLength(1);
      expect(run({ kind, target: { app: 'chrome', title: SEEN } }, allowed), kind).toMatchObject({
        verdict: 'allow',
        code: 'autonomous',
      });
    }
    // Looking and scrolling change nothing that cannot be undone.
    expect(
      run(
        { kind: 'input.scroll', target: { app: 'chrome', title: SEEN, titleCut: true } },
        allowed,
      ),
    ).toMatchObject({ verdict: 'allow', risk: 'low' });
  });
});

describe("Beekeeper's own windows", () => {
  it.each([
    'input.click',
    'input.type',
    'input.key',
    'input.drag',
    'input.scroll',
    'input.move',
  ] as const)('are never worked, whatever the rules and the autonomy say: %s', (kind) => {
    const result = run(
      { kind, target: { app: 'beekeeper', own: true } },
      { autonomy: 'allow-list', appRules: [{ app: 'beekeeper', access: 'allow' }] },
    );
    expect(result).toMatchObject({ verdict: 'deny', code: 'own-window' });
  });

  it('is not about looking: a picture is not a step in the window', () => {
    const result = run({ kind: 'screen.capture', target: { app: 'beekeeper', own: true } });
    expect(result.code).not.toBe('own-window');
  });

  it('does not touch a window that is not one of its own', () => {
    const result = run(
      { kind: 'input.click', target: { app: 'notepad', own: false } },
      { autonomy: 'allow-list', appRules: [{ app: 'notepad', access: 'allow' }] },
    );
    expect(result.code).toBe('autonomous');
  });
});

describe('what is written where a step lands, as against what the model says it is', () => {
  const allowed = {
    autonomy: 'allow-list' as const,
    appRules: [{ app: 'notepad', access: 'allow' as const }],
  };
  const click = (target: ActionTarget) =>
    run({ kind: 'input.click', target: { app: 'notepad', ...target } }, allowed);

  it('makes a click ask when the words at the place are those of a button that sends, whatever the model calls it', () => {
    for (const label of ['Continue', 'the Save button', 'menu item', undefined]) {
      const result = click({ ...(label === undefined ? {} : { label }), seen: 'Send' });
      expect(result, String(label)).toMatchObject({
        verdict: 'ask',
        code: 'always-ask',
        risk: 'high',
      });
      expect(result.warnings, String(label)).toHaveLength(1);
    }
  });

  it('reads those words as a person does: hidden characters are dropped, full-width letters are ordinary ones, an accent is no other word', () => {
    expect(click({ label: 'Continue', seen: 'Se\u200Bnd' }).verdict).toBe('ask');
    expect(click({ label: 'Continue', seen: '\uFF24\uFF45\uFF4C\uFF45\uFF54\uFF45' }).verdict).toBe(
      'ask',
    );
    expect(click({ label: 'Continue', seen: 'D\u00e9l\u00e9te' }).verdict).toBe('ask');
  });

  it.each(["Don't Save", 'Don\u2019t Save', 'Dont Save', 'Run anyway', 'Sign out', 'Log out'])(
    'asks about the buttons that are two words, %s, as the others',
    (seen) => {
      expect(click({ label: 'Continue', seen }).verdict).toBe('ask');
    },
  );

  it('is only ever more careful: the words of the model still make it ask when the words at the place are harmless', () => {
    expect(click({ label: 'Delete', seen: 'Save' })).toMatchObject({
      verdict: 'ask',
      code: 'always-ask',
    });
    expect(click({ label: 'Save', seen: 'Save' })).toMatchObject({
      verdict: 'allow',
      code: 'autonomous',
    });
  });

  it.each(['input.click', 'input.drag'] as const)(
    'asks, with a reason of its own, about a place that it could not read, where %s would run on its own',
    (kind) => {
      const read = run(
        { kind, target: { app: 'notepad', label: 'the Save button', seen: 'Save' } },
        allowed,
      );
      expect(read).toMatchObject({ verdict: 'allow', code: 'autonomous' });
      const unread = run(
        { kind, target: { app: 'notepad', label: 'the Save button', unread: true } },
        allowed,
      );
      expect(unread).toMatchObject({ verdict: 'ask', code: 'unread-target' });
      expect(unread.warnings).toHaveLength(1);
      expect(unread.message).toBe(DECISION_MESSAGES['unread-target']);
    },
  );

  it('asks about an unread place at the level where a medium step would run because the app is allowed', () => {
    const result = run(
      { kind: 'input.click', target: { app: 'notepad', unread: true } },
      { autonomy: 'ask-risky', appRules: [{ app: 'notepad', access: 'allow' }] },
    );
    expect(result).toMatchObject({ verdict: 'ask', code: 'unread-target' });
  });

  it('does not hide a stricter answer behind it', () => {
    const blocked = run(
      { kind: 'input.click', target: { app: 'notepad', unread: true } },
      { autonomy: 'allow-list', appRules: [{ app: 'notepad', access: 'never' }] },
    );
    expect(blocked).toMatchObject({ verdict: 'deny', code: 'app-blocked' });
    const sends = click({ unread: true, label: 'Send' });
    expect(sends).toMatchObject({ verdict: 'ask', code: 'always-ask' });
    const suggest = run(
      { kind: 'input.click', target: { app: 'notepad', unread: true } },
      { autonomy: 'suggest' },
    );
    expect(suggest).toMatchObject({ verdict: 'deny', code: 'suggest-only' });
  });

  it('is not about steps that do not press anything: pointing, scrolling and typing are not asked about for it', () => {
    for (const kind of ['input.move', 'input.scroll', 'input.type'] as const) {
      const result = run({ kind, target: { app: 'notepad', unread: true } }, allowed);
      expect(result.code, kind).not.toBe('unread-target');
    }
  });

  describe('a click that puts the clipboard in, which is a paste with a place', () => {
    const pasting = { ...allowed, clipboardAccess: 'allow' as const };

    it('asks when nothing could be read at its place, and when what is read there is a button that sends', () => {
      expect(
        run(
          { kind: 'clipboard.paste', target: { app: 'notepad', label: 'Paste', unread: true } },
          pasting,
        ),
      ).toMatchObject({ verdict: 'ask', code: 'unread-target' });
      expect(
        run(
          { kind: 'clipboard.paste', target: { app: 'notepad', label: 'Paste', seen: 'Send' } },
          pasting,
        ),
      ).toMatchObject({ verdict: 'ask', code: 'always-ask', risk: 'high' });
    });

    it('is a paste that runs on its own where the place was read and says nothing that matters, and so is the keystroke, which has no place', () => {
      expect(
        run(
          { kind: 'clipboard.paste', target: { app: 'notepad', label: 'Paste', seen: 'Paste' } },
          pasting,
        ),
      ).toMatchObject({ verdict: 'allow', code: 'autonomous' });
      expect(run({ kind: 'clipboard.paste', target: { app: 'notepad' } }, pasting)).toMatchObject({
        verdict: 'allow',
        code: 'autonomous',
      });
    });

    it('is still refused while the clipboard is off, whatever is read at the place', () => {
      expect(
        run({ kind: 'clipboard.paste', target: { app: 'notepad', unread: true } }, allowed),
      ).toMatchObject({ verdict: 'deny', code: 'capability-off' });
    });
  });
});

describe('programs that start other programs', () => {
  const allowed = (app: string) => ({
    autonomy: 'allow-list' as const,
    appRules: [{ app, access: 'allow' as const }],
    clipboardAccess: 'allow' as const,
  });

  it.each([
    'explorer',
    'Explorer.EXE',
    'SearchHost',
    'StartMenuExperienceHost',
    'ShellExperienceHost',
  ])(
    'always asks about typing, keys and a paste in %s, though it is allowed and the level is the highest',
    (app) => {
      for (const kind of ['input.type', 'input.key', 'clipboard.paste'] as const) {
        const result = run({ kind, target: { app } }, allowed(app));
        expect(result, `${app} ${kind}`).toMatchObject({
          verdict: 'ask',
          code: 'always-ask',
          risk: 'high',
        });
        expect(result.warnings).toHaveLength(1);
      }
    },
  );

  it('asks about a click or a drag in File Explorer, the Start menu and search, which start programs: a double-click on a file in Explorer runs it', () => {
    for (const app of [
      'explorer',
      'Explorer.EXE',
      'SearchHost',
      'StartMenuExperienceHost',
      'ShellExperienceHost',
      'SearchApp',
    ]) {
      for (const kind of ['input.click', 'input.drag'] as const) {
        const result = run({ kind, target: { app } }, allowed(app));
        expect(result, `${app} ${kind}`).toMatchObject({
          verdict: 'ask',
          code: 'always-ask',
          risk: 'high',
        });
        expect(result.warnings, `${app} ${kind}`).toHaveLength(1);
      }
    }
  });

  it('asks about a click in File Explorer at every level that lets a step run, whatever the rule says, and by every name of the program', () => {
    for (const autonomy of ['ask-risky', 'allow-list'] as const) {
      expect(
        run(
          { kind: 'input.click', target: { app: 'explorer' } },
          { autonomy, appRules: [{ app: 'explorer', access: 'allow' }] },
        ),
        autonomy,
      ).toMatchObject({ verdict: 'ask', code: 'always-ask' });
    }
    expect(
      run({ kind: 'input.click', target: { app: 'File Explorer' } }, allowed('File Explorer'), {
        programsOf: (app) => (app === 'File Explorer' ? ['explorer'] : []),
      }),
    ).toMatchObject({ verdict: 'ask', code: 'always-ask' });
  });

  it('does not make a question of a click or a drag in an ordinary program', () => {
    for (const kind of ['input.click', 'input.drag'] as const) {
      expect(run({ kind, target: { app: 'notepad' } }, allowed('notepad')), kind).toMatchObject({
        verdict: 'allow',
        code: 'autonomous',
      });
    }
  });

  it('does not make a question of scrolling or pointing in them, which start nothing', () => {
    for (const app of ['SearchHost', 'explorer']) {
      for (const kind of ['input.scroll', 'input.move'] as const) {
        expect(run({ kind, target: { app } }, allowed(app)).verdict, `${app} ${kind}`).toBe(
          'allow',
        );
      }
    }
  });

  it('goes by every name of the program, as Windows and a tool may each have their own', () => {
    const result = run(
      { kind: 'input.type', target: { app: 'File Explorer' } },
      allowed('File Explorer'),
      { programsOf: (app) => (app === 'File Explorer' ? ['explorer'] : []) },
    );
    expect(result).toMatchObject({ verdict: 'ask', code: 'always-ask' });
  });

  it('does not make a question of typing in an ordinary program', () => {
    expect(
      run({ kind: 'input.type', target: { app: 'notepad' } }, allowed('notepad')),
    ).toMatchObject({
      verdict: 'allow',
      code: 'autonomous',
    });
  });
});

describe('a step that types or deletes in a field that can no longer be followed', () => {
  const allowed = {
    autonomy: 'allow-list' as const,
    appRules: [{ app: 'notepad', access: 'allow' as const }],
  };

  it.each(['input.type', 'input.key'] as const)(
    'asks, though the level and the rule for the program would let %s run on its own',
    (kind) => {
      const result = run({ kind, target: { app: 'notepad', untracked: true } }, allowed);
      expect(result).toMatchObject({ verdict: 'ask', code: 'field-untracked' });
      expect(result.warnings).toHaveLength(1);
      expect(run({ kind, target: { app: 'notepad' } }, allowed)).toMatchObject({
        verdict: 'allow',
        code: 'autonomous',
      });
    },
  );

  it('only ever adds a question: what is refused, or asked about already, stays what it was', () => {
    const target = { app: 'notepad', untracked: true };
    expect(run({ kind: 'input.type', target }, { ...allowed, readOnly: true })).toMatchObject({
      verdict: 'deny',
      code: 'read-only',
    });
    expect(
      run({ kind: 'input.type', target }, { appRules: [{ app: 'notepad', access: 'never' }] }),
    ).toMatchObject({ verdict: 'deny', code: 'app-blocked' });
    expect(run({ kind: 'input.type', target }, { autonomy: 'ask' })).toMatchObject({
      verdict: 'ask',
      code: 'ask-every-time',
    });
  });
});

describe('a step that hands something to the program that Windows chooses', () => {
  const open = (target: ActionTarget) => ({ kind: 'app.open' as const, target });

  it('is held to the rules for the program it will open in: never refuses it, as it does an app that is named', () => {
    const rules = [{ app: 'chrome', access: 'never' as const }];
    for (const autonomy of AUTONOMY_LEVELS) {
      expect(run(open({ app: 'chrome' }), { autonomy, appRules: rules }), autonomy).toMatchObject({
        verdict: 'deny',
        code: 'app-blocked',
      });
    }
  });

  it('asks first when the program is one the user wants to be asked about, though the level would let it run', () => {
    const result = run(open({ app: 'chrome' }), {
      autonomy: 'ask-risky',
      appRules: [{ app: 'chrome', access: 'ask' }],
    });
    expect(result).toMatchObject({ verdict: 'ask', code: 'app-ask' });
  });

  it('asks when the program is not known, though the level would let it run: no rule can be held to it', () => {
    const result = run(open({ appUnknown: true }), { autonomy: 'ask-risky' });
    expect(result).toMatchObject({ verdict: 'ask', code: 'app-unknown', risk: 'low' });
    expect(result.warnings).toHaveLength(1);
    expect(run(open({}), { autonomy: 'ask-risky' })).toMatchObject({
      verdict: 'allow',
      code: 'low-risk',
    });
    // It only ever adds a question: a mode that refuses the step as such still does.
    expect(run(open({ appUnknown: true }), { readOnly: true })).toMatchObject({
      verdict: 'deny',
      code: 'read-only',
    });
    expect(run(open({ appUnknown: true }), { autonomy: 'suggest' })).toMatchObject({
      verdict: 'deny',
      code: 'suggest-only',
    });
  });
});

describe('a step that names an app and may hand something to the program that Windows chooses', () => {
  const open = (target: ActionTarget) => ({ kind: 'app.open' as const, target });
  const BOTH = { app: 'netflix', handler: 'chrome' };

  it('is refused when either of the two is never touched, at every level', () => {
    for (const autonomy of AUTONOMY_LEVELS) {
      for (const never of ['chrome', 'netflix']) {
        const rules = [{ app: never, access: 'never' as const }];
        expect(
          run(open(BOTH), { autonomy, appRules: rules }),
          `${autonomy} ${never}`,
        ).toMatchObject({ verdict: 'deny', code: 'app-blocked' });
      }
    }
  });

  it('is refused when the program it is handed to is one that is never touched whatever the rules say', () => {
    expect(run(open({ app: 'netflix', handler: 'powershell' }))).toMatchObject({
      verdict: 'deny',
      code: 'app-blocked',
    });
  });

  it('goes by every other name the program it is handed to is known by', () => {
    const rules = [{ app: 'Google Chrome', access: 'never' as const }];
    const programsOf = (app: string): string[] => (app === 'chrome' ? ['google chrome'] : []);
    expect(run(open(BOTH), { appRules: rules }, { programsOf })).toMatchObject({
      verdict: 'deny',
      code: 'app-blocked',
    });
    expect(run(open(BOTH), { appRules: rules })).not.toMatchObject({ code: 'app-blocked' });
  });

  it('asks when either is one that the user wants to be asked about, though the level would let it run', () => {
    for (const asked of ['chrome', 'netflix']) {
      expect(
        run(open(BOTH), { autonomy: 'ask-risky', appRules: [{ app: asked, access: 'ask' }] }),
        asked,
      ).toMatchObject({ verdict: 'ask', code: 'app-ask' });
    }
  });

  it('runs on its own on the allow-list only when both are on it: one that is allowed does not make the other so', () => {
    const rule = (app: string) => ({ app, access: 'allow' as const });
    const level = { autonomy: 'allow-list' as const };
    expect(
      run(open(BOTH), { ...level, appRules: [rule('chrome'), rule('netflix')] }),
    ).toMatchObject({ verdict: 'allow', code: 'autonomous' });
    for (const only of ['chrome', 'netflix']) {
      expect(run(open(BOTH), { ...level, appRules: [rule(only)] }), only).toMatchObject({
        verdict: 'ask',
        code: 'not-allow-listed',
      });
    }
  });

  it('is judged as before when it names no program that it is handed to', () => {
    const rules = [{ app: 'netflix', access: 'allow' as const }];
    expect(
      run(open({ app: 'netflix' }), { autonomy: 'allow-list', appRules: rules }),
    ).toMatchObject({ verdict: 'allow', code: 'autonomous' });
  });

  it('is judged by the program it is handed to when it names no app', () => {
    expect(
      run(open({ handler: 'chrome' }), { appRules: [{ app: 'chrome', access: 'never' }] }),
    ).toMatchObject({ verdict: 'deny', code: 'app-blocked' });
  });
});

describe('a step that starts a shortcut, which runs the program that it leads to and not the one that it is called', () => {
  const open = (target: ActionTarget) => ({ kind: 'app.open' as const, target });
  // The shortcut is called what it likes; the program that it runs is what the rules are about.
  const NEUTRAL = { app: 'neutral tools', handler: 'Neutral Tools' };

  it('is refused when the program it leads to is one that is never touched whatever the rules say, at every level', () => {
    for (const autonomy of AUTONOMY_LEVELS) {
      expect(run(open({ ...NEUTRAL, program: 'cmd' }), { autonomy }), autonomy).toMatchObject({
        verdict: 'deny',
        code: 'app-blocked',
      });
    }
  });

  it('is refused when the program it leads to is one that the user never wants touched, whatever it is called', () => {
    const rules = [{ app: 'devenv.exe', access: 'never' as const }];
    for (const autonomy of AUTONOMY_LEVELS) {
      expect(
        run(open({ ...NEUTRAL, program: 'devenv' }), { autonomy, appRules: rules }),
      ).toMatchObject({
        verdict: 'deny',
        code: 'app-blocked',
      });
    }
    expect(run(open({ ...NEUTRAL, program: 'notepad' }), { appRules: rules })).not.toMatchObject({
      code: 'app-blocked',
    });
  });

  it('goes by every other name the program it leads to is known by', () => {
    const rules = [{ app: 'Visual Studio Code', access: 'never' as const }];
    const programsOf = (app: string): string[] => (app === 'code' ? ['visual studio code'] : []);
    expect(
      run(open({ ...NEUTRAL, program: 'code' }), { appRules: rules }, { programsOf }),
    ).toMatchObject({ verdict: 'deny', code: 'app-blocked' });
  });

  it('asks when the program it leads to is one that the user wants to be asked about, though the level would let it run', () => {
    expect(
      run(open({ ...NEUTRAL, program: 'devenv' }), {
        autonomy: 'ask-risky',
        appRules: [{ app: 'devenv', access: 'ask' }],
      }),
    ).toMatchObject({ verdict: 'ask', code: 'app-ask' });
  });

  it('runs on the allow-list only when the program it leads to is on it as well as the names: one that is allowed does not make the other so', () => {
    const rule = (app: string) => ({ app, access: 'allow' as const });
    const level = { autonomy: 'allow-list' as const };
    const target = { ...NEUTRAL, program: 'devenv' };
    expect(
      run(open(target), {
        ...level,
        appRules: [rule('neutral tools'), rule('Neutral Tools'), rule('devenv')],
      }),
    ).toMatchObject({ verdict: 'allow', code: 'autonomous' });
    expect(run(open(target), { ...level, appRules: [rule('neutral tools')] })).toMatchObject({
      verdict: 'ask',
      code: 'not-allow-listed',
    });
  });
});

describe('password fields', () => {
  it('refuses to type or press keys into one', () => {
    for (const kind of ['input.type', 'input.key'] as const) {
      expect(run({ kind, target: { app: 'notepad', passwordField: true } })).toMatchObject({
        verdict: 'deny',
        code: 'password-field',
      });
    }
  });

  it('still lets the agent click it (to move on), and asks', () => {
    expect(
      run({ kind: 'input.click', target: { app: 'notepad', passwordField: true } }).verdict,
    ).toBe('ask');
  });
});

describe('protected places', () => {
  const asRead = (path: string) =>
    run(
      { kind: 'file.read', target: { path } },
      { fileAccess: 'allow' },
      { protectedPaths: PROTECTED },
    );

  it.each([
    'C:\\Users\\me\\AppData\\Roaming\\Beekeeper\\secrets.json',
    'c:\\users\\ME\\appdata\\roaming\\beekeeper\\AUDIT\\audit.jsonl',
    'C:\\Users\\me\\AppData\\Roaming\\Beekeeper',
    'C:\\Windows\\System32\\config\\SAM',
    'C:\\Users\\me\\Documents\\..\\AppData\\Roaming\\Beekeeper\\settings.json',
    'C:/Users/me/AppData/Roaming/Beekeeper/settings.json',
  ])('refuses to read %s', (path) => {
    expect(asRead(path)).toMatchObject({ verdict: 'deny', code: 'protected-path' });
  });

  it('refuses to change or delete there too', () => {
    for (const kind of ['file.write', 'file.delete', 'file.move'] as const) {
      const result = run(
        { kind, target: { path: 'C:\\Windows\\notepad.exe' } },
        { autonomy: 'allow-list' },
        { protectedPaths: PROTECTED },
      );
      expect(result.code, kind).toBe('protected-path');
    }
  });

  it.each([
    'C:\\Users\\me\\Documents\\report.docx',
    'D:\\Windows\\notes.txt',
    'C:\\Users\\me\\AppData\\Roaming\\BeekeeperOther\\x.txt',
    '\\\\server\\share\\report.docx',
  ])('lets a read of %s through to the permission check', (path) => {
    expect(asRead(path)).toMatchObject({ verdict: 'allow', code: 'observe' });
  });

  it.each([
    'report.docx',
    '..\\secrets.json',
    '\\\\?\\C:\\Users\\me\\AppData\\Roaming\\Beekeeper\\secrets.json',
    '\\\\.\\C:\\x',
    'C:\\Users\\me\\Documents\\a.txt:hidden',
    'C:\\PROGRA~1\\App\\a.txt',
    'C:\\Users\\me\\a\u0000.txt',
    'C:',
  ])('cannot judge the path %j, so it refuses it', (path) => {
    expect(asRead(path)).toMatchObject({ verdict: 'deny', code: 'invalid-request' });
  });

  it('refuses a file step that names no path', () => {
    expect(run({ kind: 'file.delete' })).toMatchObject({
      verdict: 'deny',
      code: 'invalid-request',
    });
  });

  it('checks a path named by any other kind of step as well', () => {
    const result = run(
      { kind: 'app.open', target: { app: 'notepad', path: 'C:\\Windows\\notepad.exe' } },
      {},
      { protectedPaths: PROTECTED },
    );
    expect(result.code).toBe('protected-path');
  });

  it('says what checkPath found', () => {
    expect(checkPath('C:\\Windows\\a', PROTECTED)).toBe('protected');
    expect(checkPath('C:\\Users\\me\\a', PROTECTED)).toBe('ok');
    expect(checkPath('a', PROTECTED)).toBe('invalid');
    expect(checkPath('C:\\Users\\me\\a', [])).toBe('ok');
  });
});

describe('untrusted content', () => {
  it('turns what would have run into a question', () => {
    const settings: Partial<GuardianSettings> = {
      autonomy: 'allow-list',
      appRules: [{ app: 'notepad', access: 'allow' }],
    };
    const input: PolicyInput = { kind: 'input.click', target: { app: 'notepad', label: 'Save' } };
    expect(run(input, settings).verdict).toBe('allow');
    const tainted = run(input, settings, { tainted: true });
    expect(tainted).toMatchObject({ verdict: 'ask', code: 'tainted', risk: 'medium' });
  });

  it('leaves denials and looks alone', () => {
    expect(run({ kind: 'credential.enter' }, {}, { tainted: true }).code).toBe('forbidden');
    expect(run({ kind: 'system.info' }, {}, { tainted: true }).code).toBe('observe');
    expect(run({ kind: 'system.volume' }, { readOnly: true }, { tainted: true }).code).toBe(
      'read-only',
    );
  });
});

describe('the emergency stop', () => {
  it('beats every other rule, including an allow-list and a permission', () => {
    const settings: Partial<GuardianSettings> = {
      autonomy: 'allow-list',
      screenAccess: 'allow',
      appRules: [{ app: 'notepad', access: 'allow' }],
    };
    for (const kind of ['input.click', 'screen.capture', 'system.volume', 'shell.run']) {
      expect(run({ kind, target: { app: 'notepad' } }, settings, { stopped: true })).toMatchObject({
        verdict: 'deny',
        code: 'stopped',
      });
    }
  });
});

describe('invariants over the whole catalogue', () => {
  const contexts: Array<Omit<PolicyContext, 'settings'>> = [
    {},
    { tainted: true },
    { granted: new Set<Capability>(['screen', 'clipboard', 'files', 'diagnostics']) },
  ];
  const targets = [
    undefined,
    { app: 'notepad', label: 'Save' },
    { app: 'notepad', path: 'C:\\Users\\me\\Documents\\a.txt' },
  ] as const;

  function* everything() {
    let sequence = 0;
    for (const autonomy of AUTONOMY_LEVELS) {
      for (const readOnly of [false, true]) {
        for (const access of ['deny', 'ask', 'allow'] as const) {
          for (const kind of ACTION_KINDS) {
            for (const target of targets) {
              for (const context of contexts) {
                const settings = settingsOf({
                  autonomy,
                  readOnly,
                  screenAccess: access,
                  clipboardAccess: access,
                  fileAccess: access,
                  diagnosticsAccess: access,
                  appRules: [{ app: 'notepad', access: 'allow' }],
                });
                const input: PolicyInput = target === undefined ? { kind } : { kind, target };
                sequence += 1;
                yield {
                  sequence,
                  kind,
                  autonomy,
                  readOnly,
                  access,
                  granted: context.granted !== undefined,
                  tainted: context.tainted === true,
                  decision: decide(input, { settings, ...context }),
                };
              }
            }
          }
        }
      }
    }
  }

  it('never allows a high, critical or forbidden step without a human click', () => {
    let checked = 0;
    for (const { kind, decision } of everything()) {
      if (riskAtLeast(specOf(kind).risk, 'high')) {
        expect(decision.verdict, kind).not.toBe('allow');
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('never allows anything that changes the PC in read-only mode', () => {
    for (const { kind, readOnly, decision } of everything()) {
      if (readOnly && specOf(kind).risk !== 'observe') expect(decision.verdict, kind).toBe('deny');
    }
  });

  it('never allows anything at the suggest-only level except a look', () => {
    for (const { kind, autonomy, decision } of everything()) {
      if (autonomy === 'suggest' && specOf(kind).risk !== 'observe') {
        expect(decision.verdict, kind).toBe('deny');
      }
    }
  });

  it('never lets a tainted task run a change without asking', () => {
    let checked = 0;
    for (const { kind, tainted, decision } of everything()) {
      if (tainted && specOf(kind).risk !== 'observe') {
        expect(decision.verdict, kind).not.toBe('allow');
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('never lets a tainted task send words to a service on the internet without asking', () => {
    let checked = 0;
    for (const { kind, tainted, decision } of everything()) {
      if (tainted && 'network' in specOf(kind)) {
        expect(decision.verdict, kind).not.toBe('allow');
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('never lets a step that needs a permission go on while that permission is off, or has not been answered', () => {
    let checked = 0;
    for (const { kind, access, granted, decision } of everything()) {
      if (specOf(kind).capability === undefined) continue;
      if (access === 'deny') expect(decision.verdict, kind).toBe('deny');
      if (access === 'ask' && !granted) expect(decision.verdict, kind).not.toBe('allow');
      checked += 1;
    }
    expect(checked).toBeGreaterThan(500);
  });

  it('answers every request with a fixed sentence and a catalogued risk', () => {
    for (const { kind, decision } of everything()) {
      expect(decision.message, kind).toBe(DECISION_MESSAGES[decision.code]);
      expect(ACTION_CATALOG).toHaveProperty(kind);
    }
  });

  it('does not change the request it is given', () => {
    const target = Object.freeze({ app: 'notepad', label: 'Send' });
    const input = Object.freeze({ kind: 'input.click', target });
    const settings = settingsOf({ appRules: [{ app: 'notepad', access: 'allow' }] });
    expect(() => decide(input, { settings })).not.toThrow();
  });
});

describe('guide-only mode', () => {
  it('is on exactly when Guardian refuses a click, which is every step that changes something', () => {
    const seen: boolean[] = [];
    for (const autonomy of AUTONOMY_LEVELS) {
      for (const readOnly of [false, true]) {
        const settings = settingsOf({ autonomy, readOnly });
        const refused = decide({ kind: 'input.click' }, { settings }).verdict === 'deny';
        expect(isGuideOnly(settings), `${autonomy}, read-only ${String(readOnly)}`).toBe(refused);
        seen.push(refused);
      }
    }
    // Two of the eight combinations are Suggest only, and read-only mode makes it the other three.
    expect(seen.filter(Boolean)).toHaveLength(5);
    expect(seen.filter((refused) => !refused)).toHaveLength(3);
  });

  it('is off with the settings a person starts with', () => {
    expect(isGuideOnly(settingsOf({}))).toBe(false);
  });
});

describe('windows an agent may not look at', () => {
  const RULES: AppRule[] = [
    { app: 'notepad', access: 'never' },
    { app: 'mail', access: 'ask' },
    { app: 'calc', access: 'allow' },
    { app: 'chrome', title: 'bank', access: 'never' },
  ];
  const WINDOWS: Array<{ app?: string; title?: string }> = [
    { app: 'notepad' },
    { app: 'C:\\Windows\\System32\\Notepad.EXE', title: 'Untitled' },
    { app: 'mail' },
    { app: 'calc' },
    { app: 'chrome', title: 'My Bank - Google Chrome' },
    { app: 'chrome', title: 'News - Google Chrome' },
    { app: 'KeePass.exe' },
    { app: '1Password' },
    { app: 'C:\\Windows\\System32\\Taskmgr.exe' },
    { app: 'wt' },
    { app: 'paint' },
    { title: 'A window of no program' },
  ];

  it('is the same question as Guardian refusing a click in that window as one it never touches', () => {
    const settings = settingsOf({ appRules: RULES });
    let refused = 0;
    for (const window of WINDOWS) {
      const blocked =
        decide({ kind: 'input.click', target: window }, { settings }).code === 'app-blocked';
      expect(isOffLimits(settings, window), JSON.stringify(window)).toBe(blocked);
      if (blocked) refused += 1;
    }
    // notepad twice, the bank page, and the four programs that are on the list whatever the rules say.
    expect(refused).toBe(7);
  });

  it('is true for a program on the built-in list and for one the user never wants touched, and not for the rest', () => {
    const settings = settingsOf({ appRules: RULES });
    expect(isOffLimits(settings, { app: 'KeePass.exe' })).toBe(true);
    expect(isOffLimits(settings, { app: 'notepad' })).toBe(true);
    expect(isOffLimits(settings, { app: 'chrome', title: 'My Bank' })).toBe(true);
    expect(isOffLimits(settings, { app: 'chrome', title: 'News' })).toBe(false);
    expect(isOffLimits(settings, { app: 'mail' })).toBe(false);
    expect(isOffLimits(settings, { app: 'paint' })).toBe(false);
    expect(isOffLimits(settingsOf({}), { app: 'notepad' })).toBe(false);
  });

  it('cannot be switched off by a rule that allows a program on the built-in list', () => {
    const settings = settingsOf({ appRules: [{ app: 'keepass', access: 'allow' }] });
    expect(isOffLimits(settings, { app: 'keepass' })).toBe(true);
  });
});
