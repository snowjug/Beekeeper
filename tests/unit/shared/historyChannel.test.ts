/**
 * The channel that takes requests out of the history (ME-03): who may call it, and what it takes. A hand-made message from a page is the only way that a wrong list gets to the handler, so the
 * schema is what keeps the list to what the history can hold: names, not too many, not none, and nothing else in the message.
 */
import { describe, expect, it } from 'vitest';
import { canInvoke, canReceive, EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc/channels';
import { HISTORY_DELETE_MAX } from '@shared/ipc/areas/history.contract';
import { eventSchemas } from '@shared/ipc/schemas';
import { MAX_HISTORY_ENTRIES } from '@main/services/history';
import { WINDOW_ROLES } from '@shared/windows';
import { validateInvoke } from '@main/ipc/validate';

describe('assistant:deleteHistory', () => {
  it('is the bar only that may take requests out of the list: no other page has them to choose', () => {
    expect(WINDOW_ROLES.filter((role) => canInvoke(role, 'assistant:deleteHistory'))).toEqual([
      'assistant',
    ]);
    expect(INVOKE_CHANNELS['assistant:deleteHistory']).toEqual(['assistant']);
  });

  it('can name as many requests as the history holds, and no more', () => {
    expect(HISTORY_DELETE_MAX).toBe(MAX_HISTORY_ENTRIES);
    const names = (count: number): string[] => Array.from({ length: count }, (_, n) => `row-${n}`);
    expect(validateInvoke('assistant:deleteHistory', { ids: names(1) }).ok).toBe(true);
    expect(validateInvoke('assistant:deleteHistory', { ids: names(HISTORY_DELETE_MAX) }).ok).toBe(
      true,
    );
    expect(
      validateInvoke('assistant:deleteHistory', { ids: names(HISTORY_DELETE_MAX + 1) }).ok,
    ).toBe(false);
    expect(validateInvoke('assistant:deleteHistory', { ids: [] }).ok).toBe(false);
  });

  it.each([
    ['a message without the list', {}],
    ['no message', undefined],
    ['a list that is a string', { ids: 'row-1' }],
    ['a name that is a number', { ids: [1] }],
    ['a name that is an object', { ids: [{ id: 'row-1' }] }],
    ['a name that is empty', { ids: [''] }],
    ['a name that is too long', { ids: ['x'.repeat(201)] }],
    ['a null among the names', { ids: ['row-1', null] }],
    ['something else beside the list', { ids: ['row-1'], everything: true }],
    ['a query where the names should be', { query: 'notepad' }],
  ] as const)('refuses %s', (_name, payload) => {
    expect(validateInvoke('assistant:deleteHistory', payload).ok).toBe(false);
  });

  it('keeps the names as they came, and the handler is the one that lets a name that is given twice count once', () => {
    expect(validateInvoke('assistant:deleteHistory', { ids: ['a', 'a', 'b'] })).toEqual({
      ok: true,
      data: { ids: ['a', 'a', 'b'] },
    });
  });
});

describe('assistant:historyChanged', () => {
  it('is told to the bar and the settings window (its dashboard lists the newest requests), and has nothing in it: they ask for the list again, so that no word of a request is sent for it', () => {
    expect(WINDOW_ROLES.filter((role) => canReceive(role, 'assistant:historyChanged'))).toEqual([
      'assistant',
      'settings',
    ]);
    expect(EVENT_CHANNELS['assistant:historyChanged']).toEqual(['assistant', 'settings']);
    expect(eventSchemas['assistant:historyChanged'].safeParse(null).success).toBe(true);
    expect(eventSchemas['assistant:historyChanged'].safeParse({ text: 'a request' }).success).toBe(
      false,
    );
  });
});
