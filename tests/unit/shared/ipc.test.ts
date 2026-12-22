import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canInvoke,
  canReceive,
  EVENT_CHANNELS,
  INVOKE_CHANNELS,
  isEventChannel,
  isInvokeChannel,
  keepsBacklog,
} from '@shared/ipc/channels';
import { contractIsConsistent, invokeSchemas } from '@shared/ipc/schemas';
import { KEYS_SAVED, SETTINGS_FIELDS } from '@shared/settingsViews';
import { isWindowRole, ROLE_PAGE, WINDOW_ROLES } from '@shared/windows';
import { validateInvoke } from '@main/ipc/validate';

describe('IPC contract', () => {
  it('describes the same channels in channels.ts and schemas.ts', () => {
    expect(contractIsConsistent()).toBe(true);
  });

  it('gives every channel at least one allowed window and only known roles', () => {
    for (const roles of [...Object.values(INVOKE_CHANNELS), ...Object.values(EVENT_CHANNELS)]) {
      expect(roles.length).toBeGreaterThan(0);
      for (const role of roles) expect(isWindowRole(role)).toBe(true);
    }
  });

  it('maps every window role to a renderer page', () => {
    expect(Object.keys(ROLE_PAGE).sort()).toEqual([...WINDOW_ROLES].sort());
    expect(isWindowRole('hacker')).toBe(false);
  });

  it('enforces per-window access', () => {
    expect(canInvoke('assistant', 'assistant:submit')).toBe(true);
    expect(canInvoke('settings', 'assistant:submit')).toBe(false);
    expect(canInvoke('assistant', 'settings:update')).toBe(false);
    expect(canInvoke('settings', 'settings:update')).toBe(true);
    expect(canInvoke('circle', 'circle:ocr')).toBe(true);
    expect(canInvoke('edgeGlow', 'app:info')).toBe(true);
    expect(canInvoke('edgeGlow', 'settings:get')).toBe(false);
    expect(canInvoke('edgeGlow', 'app:openExternal')).toBe(false);
    expect(canReceive('edgeGlow', 'glow:state')).toBe(true);
    expect(canReceive('assistant', 'glow:state')).toBe(false);
  });

  it('gives the settings, and the news that they changed, to the windows whose page reads some of them and to no other', () => {
    const readers = ['assistant', 'circle', 'onboarding', 'settings', 'studio'];
    expect(WINDOW_ROLES.filter((role) => canInvoke(role, 'settings:get')).sort()).toEqual(readers);
    expect(WINDOW_ROLES.filter((role) => canReceive(role, 'settings:changed')).sort()).toEqual(
      readers,
    );
    for (const role of WINDOW_ROLES) {
      const reads =
        role === 'settings' || Object.keys(SETTINGS_FIELDS[role]).length > 0 || role in KEYS_SAVED;
      expect(canInvoke(role, 'settings:get'), `${role} may ask`).toBe(reads);
      expect(canReceive(role, 'settings:changed'), `${role} is told`).toBe(reads);
    }
  });

  // The preload keeps what comes before a page listens and gives it to the first one that does, so that a hotkey pressed while a page starts is not lost. An event that tells a whole picture is not kept:
  // the page asks for the picture when it opens, and an older one that was kept may hold what has been made private or cleared since.
  it('keeps what comes before a page listens for every event, except one that tells a whole picture, which the page asks for when it opens', () => {
    expect(keepsBacklog('hive:activityChanged')).toBe(false);
    for (const channel of Object.keys(EVENT_CHANNELS)) {
      expect(keepsBacklog(channel), channel).toBe(channel !== 'hive:activityChanged');
    }
    expect(keepsBacklog('assistant:show')).toBe(true);
  });

  it('is asked by the preload before it keeps an event', () => {
    const bridge = readFileSync(
      join(resolve(__dirname, '..', '..', '..'), 'src/preload/_bridge.ts'),
      'utf8',
    );
    const asked = bridge.indexOf('keepsBacklog(channel)');
    expect(asked).toBeGreaterThan(-1);
    expect(asked).toBeLessThan(bridge.indexOf('queue.push(payload)'));
  });

  it('rejects unknown channels', () => {
    expect(isInvokeChannel('shell:exec')).toBe(false);
    expect(isInvokeChannel('__proto__')).toBe(false);
    expect(isInvokeChannel('constructor')).toBe(false);
    expect(isEventChannel('toString')).toBe(false);
    expect(canInvoke('assistant', 'shell:exec')).toBe(false);
    expect(canReceive('assistant', 'nope')).toBe(false);
  });

  it('lets the welcome window change its voice preferences and not the shortcuts: hotkeys:set is for Settings alone', () => {
    expect(canInvoke('onboarding', 'settings:update')).toBe(true);
    expect(canInvoke('onboarding', 'hotkeys:status')).toBe(true);
    for (const role of WINDOW_ROLES) {
      expect(canInvoke(role, 'hotkeys:set'), role).toBe(role === 'settings');
    }
  });

  it('only lets the settings windows change settings and keys', () => {
    for (const channel of [
      'settings:update',
      'hotkeys:set',
      'ai:setKey',
      'ai:clearKey',
      'ai:test',
      'ai:testProvider',
      'ai:usage',
      'ai:clearUsage',
    ] as const) {
      expect(canInvoke('assistant', channel)).toBe(false);
      expect(canInvoke('circle', channel)).toBe(false);
      expect(canInvoke('worker', channel)).toBe(false);
      expect(canInvoke('settings', channel), channel).toBe(true);
    }
  });
});

describe('validateInvoke', () => {
  it('accepts and normalises valid payloads', () => {
    const result = validateInvoke('assistant:submit', {
      text: '  what time is it  ',
      source: 'text',
    });
    expect(result).toEqual({ ok: true, data: { text: 'what time is it', source: 'text' } });
    expect(validateInvoke('app:info', undefined)).toEqual({ ok: true, data: undefined });
  });

  it('accepts the key of a language-model provider next to the fixed ones', () => {
    for (const name of ['speech', 'openai', 'elevenlabs', 'llm:openai', 'llm:my-ollama']) {
      expect(validateInvoke('ai:setKey', { name, value: 'long-enough-key' }).ok, name).toBe(true);
      expect(validateInvoke('ai:clearKey', { name }).ok, name).toBe(true);
    }
  });

  it('takes the id of one provider to test, and nothing else', () => {
    for (const id of ['azure', 'ollama', 'my-server-2']) {
      expect(validateInvoke('ai:testProvider', { id }).ok, id).toBe(true);
    }
    for (const bad of [
      { id: '' },
      { id: 'Bad Id' },
      { id: '../x' },
      { id: 'a'.repeat(32) },
      { id: 42 },
      {},
      undefined,
    ]) {
      expect(validateInvoke('ai:testProvider', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it.each([
    ['assistant:submit', { text: '', source: 'text' }],
    ['assistant:submit', { text: 'hi', source: 'telepathy' }],
    ['assistant:submit', { text: 'x'.repeat(2001), source: 'text' }],
    ['assistant:submit', null],
    ['assistant:cardAction', { action: { type: 'shell', command: 'calc' } }],
    ['circle:ocr', { sessionId: 'abc', rect: { x: 0, y: 0, width: -1, height: 10 } }],
    ['circle:ocr', { sessionId: 'abc', rect: { x: 0, y: 0, width: Number.NaN, height: 10 } }],
    ['circle:smartAction', { type: 'shell', value: 'calc.exe' }],
    ['hotkeys:set', { id: 'evil', accelerator: 'Ctrl+A' }],
    ['ai:setKey', { name: 'speech', value: 'short' }],
    ['ai:setKey', { name: 'llm:Bad Name', value: 'long-enough-key' }],
    ['ai:setKey', { name: 'llm:', value: 'long-enough-key' }],
    ['ai:setKey', { name: 'other', value: 'long-enough-key' }],
    ['ai:clearKey', { name: 'llm:../x' }],
    ['ai:test', { service: 'llm:openai' }],
    ['settings:update', { hotkeys: { assistant: 'Ctrl+Alt+Del' } }],
    ['app:info', { unexpected: true }],
  ] as const)('rejects %s with %j', (channel, payload) => {
    expect(validateInvoke(channel, payload).ok).toBe(false);
  });

  it('reports which field failed without echoing the payload', () => {
    const result = validateInvoke('circle:ocr', {
      sessionId: 'abc',
      rect: { x: 0, y: 0, width: -5, height: 10 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('circle:ocr');
      expect(result.message).toContain('rect.width');
      expect(result.message).not.toContain('-5');
    }
  });

  it('has no place for a stack on app:log: what a window sends of an error is a kind, and a stack that it sends is dropped before it reaches the sink', () => {
    const sent = {
      level: 'error',
      scope: 'assistant',
      message: 'Error | at main.tsx:1',
      stack: 'Error: opened C:\\Users\\Priya\\secret.docx\n    at main.tsx:1',
    };
    const result = validateInvoke('app:log', sent);
    expect(result).toEqual({
      ok: true,
      data: { level: 'error', scope: 'assistant', message: 'Error | at main.tsx:1' },
    });
    expect(JSON.stringify(result)).not.toContain('Priya');
  });

  it('validates card actions as a discriminated union', () => {
    const schema = invokeSchemas['assistant:cardAction'].input;
    expect(
      schema.safeParse({ action: { type: 'url', label: 'Open', url: 'https://example.com' } })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ action: { type: 'path', label: 'Open', path: 'C:\\x.png', mode: 'open' } })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ action: { type: 'path', label: 'Open', path: 'C:\\x.png', mode: 'run' } })
        .success,
    ).toBe(false);
  });
});
