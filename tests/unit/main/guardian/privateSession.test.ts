import { describe, expect, it, vi } from 'vitest';
import { PrivateSession } from '@main/guardian/privateSession';

describe('the private session', () => {
  it('starts off, and is switched on and off in memory only', () => {
    const session = new PrivateSession();
    expect(session.isOn()).toBe(false);
    expect(session.set(true)).toBe(true);
    expect(session.isOn()).toBe(true);
    expect(session.set(false)).toBe(true);
    expect(session.isOn()).toBe(false);
    expect(new PrivateSession().isOn()).toBe(false);
  });

  it('says whether switching it changed anything, and tells listeners once per change', () => {
    const session = new PrivateSession();
    const heard = vi.fn();
    session.onChange(heard);
    expect(session.set(false)).toBe(false);
    expect(session.set(true)).toBe(true);
    expect(session.set(true)).toBe(false);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith(true);
  });

  it('stops telling a listener that unsubscribed, and survives one that throws', () => {
    const session = new PrivateSession();
    const heard = vi.fn();
    const off = session.onChange(heard);
    session.onChange(() => {
      throw new Error('listener bug');
    });
    const last = vi.fn();
    session.onChange(last);
    session.set(true);
    off();
    session.set(false);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(last).toHaveBeenCalledTimes(2);
  });
});
