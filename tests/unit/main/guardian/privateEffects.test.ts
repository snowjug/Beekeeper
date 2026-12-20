import { describe, expect, it, vi } from 'vitest';
import type { AuditRecord } from '@shared/guardian/audit';
import type { GuardianState } from '@shared/ipc/areas/guardian.contract';
import { wirePrivateSession } from '@main/guardian/privateEffects';
import { PrivateSession } from '@main/guardian/privateSession';
import { createFakeLogger, loggedText } from '../commands/helpers';

function setup(
  overrides: {
    append?: (record: AuditRecord) => unknown;
    publish?: (state: GuardianState) => void;
    forget?: () => void;
  } = {},
) {
  const session = new PrivateSession();
  const order: string[] = [];
  const records: AuditRecord[] = [];
  const states: GuardianState[] = [];
  const logger = createFakeLogger();
  const forget = vi.fn(() => {
    order.push('forget');
    overrides.forget?.();
  });
  const append = vi.fn((record: AuditRecord) => {
    order.push('audit');
    records.push(record);
    return overrides.append?.(record);
  });
  const publish = vi.fn((state: GuardianState) => {
    order.push('publish');
    states.push(state);
    overrides.publish?.(state);
  });
  const off = wirePrivateSession({
    session,
    audit: () => ({ append }),
    publish,
    forget,
    logger,
  });
  return { session, order, records, states, forget, append, publish, logger, off };
}

describe('what a private session sets in motion', () => {
  it('records the start, tells the windows and keeps the conversation', () => {
    const { session, records, states, forget } = setup();
    session.set(true);
    expect(records).toEqual([{ type: 'private', actor: 'user', note: 'Private session started' }]);
    expect(states).toEqual([{ privateSession: true }]);
    expect(forget).not.toHaveBeenCalled();
  });

  it('forgets the conversation first when it ends, then records it and tells the windows', () => {
    const { session, order, records, states, forget } = setup();
    session.set(true);
    order.length = 0;
    session.set(false);
    expect(order).toEqual(['forget', 'audit', 'publish']);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(records.at(-1)).toEqual({
      type: 'private',
      actor: 'user',
      note: 'Private session ended',
    });
    expect(states.at(-1)).toEqual({ privateSession: false });
  });

  it('does nothing when the session is asked for what it already is', () => {
    const { session, append, publish, forget } = setup();
    session.set(false);
    expect(append).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(forget).not.toHaveBeenCalled();
  });

  it('never writes what was asked, only the fixed words', () => {
    const { session, records } = setup();
    session.set(true);
    session.set(false);
    for (const record of records) {
      expect(Object.keys(record).sort()).toEqual(['actor', 'note', 'type']);
      expect(record.note).toMatch(/^Private session (started|ended)$/);
    }
  });

  it('still forgets and tells the windows when the audit log cannot be written', () => {
    const { session, forget, publish, logger } = setup({
      append: () => {
        throw new Error('disk full');
      },
    });
    session.set(true);
    session.set(false);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      'A private session change could not be written to the audit log',
      expect.stringMatching(/^Error(?: \||$)/),
    );
    expect(loggedText(logger)).not.toContain('disk full');
  });

  it('still records and tells the windows when forgetting fails, and says so', () => {
    const { session, append, publish, logger } = setup({
      forget: () => {
        throw new Error('no conversation');
      },
    });
    session.set(true);
    session.set(false);
    expect(append).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      'The conversation could not be forgotten when the private session ended',
      expect.stringMatching(/^Error(?: \||$)/),
    );
    expect(loggedText(logger)).not.toContain('no conversation');
  });

  it('still records when a window cannot be told', () => {
    const { session, append, logger } = setup({
      publish: () => {
        throw new Error('window gone');
      },
    });
    session.set(true);
    expect(append).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      'A private session change could not be sent to the windows',
      expect.stringMatching(/^Error(?: \||$)/),
    );
    expect(loggedText(logger)).not.toContain('window gone');
  });

  it('stops reacting once it is unplugged', () => {
    const { session, off, append } = setup();
    off();
    session.set(true);
    expect(append).not.toHaveBeenCalled();
  });
});
