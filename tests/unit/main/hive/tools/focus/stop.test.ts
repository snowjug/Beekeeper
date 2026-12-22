/**
 * What the emergency stop does to focus mode (TO-16): it ends the keeping of the windows out of the way, and it does not end the rest of focus. Esc is also how the bar is closed, so it is no stop of this kind.
 */
import { describe, expect, it } from 'vitest';
import { listed } from '../windows/support';
import { focusStop } from '@main/hive/tools/focus/stop';
import { EmergencyStop } from '@main/guardian/stop';
import { focusWorld, MINUTE } from './support';

const slack = listed('1', 'slack.exe');

async function keeping() {
  const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
  world.focus.start({ durationMs: 30 * MINUTE });
  await world.clock.advance(0);
  const stop = new EmergencyStop();
  stop.register(focusStop(world.focus));
  return { world, stop };
}

describe('the stop of focus mode', () => {
  it('ends the keeping of the windows for any stop but Esc, says that it did, and leaves the rest of focus on', async () => {
    const { world, stop } = await keeping();
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'keeping' });
    const result = stop.trigger('voice');
    expect(result.cancelled).toEqual({ focus: 1 });
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'stopped' });
    expect(world.notifier.holding()).toBe(true);
    // A second stop has nothing to end, and so has nothing to say.
    expect(stop.trigger('ui').cancelled).toEqual({ focus: 0 });
  });

  it('does not end the keeping for the words that only close the bar or quiet it, which are a stop for everything else', async () => {
    const { world, stop } = await keeping();
    expect(stop.trigger('voice', { dismissal: true }).cancelled).toEqual({ focus: 0 });
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'keeping' });
    // The words that stop do.
    expect(stop.trigger('voice').cancelled).toEqual({ focus: 1 });
    expect(world.focus.status()).toMatchObject({ keeping: 'stopped' });
  });

  it('does not end the keeping for the program that quits: it ends with the program, and that is no stop that anyone said', async () => {
    const { world, stop } = await keeping();
    expect(stop.trigger('shutdown').cancelled).toEqual({ focus: 0 });
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'keeping' });
  });

  it('does not end anything when it is Esc that stops: that is how the bar is closed', async () => {
    const { world, stop } = await keeping();
    expect(stop.trigger('esc').cancelled).toEqual({ focus: 0 });
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'keeping' });
  });

  it('says nothing of a stop when nothing was being kept at the time (arranging windows is off), and the keeping does not come back when arranging windows is turned on', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] }, windowsOff: true });
    world.focus.start({ durationMs: 30 * MINUTE });
    await world.clock.advance(0);
    expect(world.focus.status()).toMatchObject({ keeping: 'windows-off' });
    const stop = new EmergencyStop();
    stop.register(focusStop(world.focus));
    expect(stop.trigger('voice').cancelled).toEqual({ focus: 0 });
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'stopped' });
    if (world.windows !== undefined) world.windows.policy.enabled = true;
    await world.clock.advance(4_000);
    expect(world.windows?.placer.placeCalls).toBe(0);
    expect(world.focus.status()).toMatchObject({ keeping: 'stopped' });
  });

  it('has nothing to end when no focus is on, when no program is kept, and in a private session, where nothing is written down of focus', async () => {
    const idle = focusWorld({ windows: [slack] });
    const stop = new EmergencyStop();
    stop.register(focusStop(idle.focus));
    expect(stop.trigger('voice').cancelled).toEqual({ focus: 0 });
    idle.focus.start({});
    expect(stop.trigger('voice').cancelled).toEqual({ focus: 0 });

    const hidden = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    hidden.privateSession.on = true;
    hidden.focus.start({ durationMs: 30 * MINUTE });
    await hidden.clock.advance(0);
    const other = new EmergencyStop();
    other.register(focusStop(hidden.focus));
    expect(other.trigger('voice').cancelled).toEqual({ focus: 0 });
    expect(hidden.focus.status()).toMatchObject({ active: true, keeping: 'stopped' });
  });
});
