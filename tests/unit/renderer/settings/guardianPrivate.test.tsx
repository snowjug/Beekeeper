import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { PrivateGroup } from '@renderer/settings/sections/guardian/PrivateGroup';
import {
  clearToasts,
  gate,
  renderWithController,
  startController,
  toastTitles,
  type Handlers,
} from './support';

afterEach(clearToasts);

const SWITCH = { name: 'Don’t save what I ask' };

function handlers(extra: Handlers = {}): Handlers {
  return {
    'guardian:status': () => ({ privateSession: false }),
    'guardian:setPrivate': (input) => ({ privateSession: input.on }),
    ...extra,
  };
}

describe('Private session group', () => {
  it('shows the switch off when no session is on, and starts one when it is flipped', async () => {
    const h = await startController({ section: 'guardian', handlers: handlers() });
    renderWithController(<PrivateGroup />, h.controller);

    const toggle = await screen.findByRole('switch', SWITCH);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();

    await userEvent.setup().click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(h.inputsOf('guardian:setPrivate')).toEqual([{ on: true }]);
    h.stop();
  });

  it('shows a session that is already on, and ends it when it is flipped', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: handlers({ 'guardian:status': () => ({ privateSession: true }) }),
    });
    renderWithController(<PrivateGroup />, h.controller);

    const toggle = await screen.findByRole('switch', SWITCH);
    await waitFor(() => expect(toggle).toBeChecked());

    await userEvent.setup().click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(h.inputsOf('guardian:setPrivate')).toEqual([{ on: false }]);
    h.stop();
  });

  it('follows a session that the bar starts or ends', async () => {
    const h = await startController({ section: 'guardian', handlers: handlers() });
    renderWithController(<PrivateGroup />, h.controller);
    const toggle = await screen.findByRole('switch', SWITCH);
    await waitFor(() => expect(toggle).toBeEnabled());

    h.emit('guardian:state', { privateSession: true });
    expect(toggle).toBeChecked();
    h.emit('guardian:state', { privateSession: false });
    expect(toggle).not.toBeChecked();
    h.stop();
  });

  it('keeps the switch out of reach until the main process has said how things are', async () => {
    const answer = gate();
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:status': async () => {
          await answer.promise;
          return { privateSession: true };
        },
      }),
    });
    renderWithController(<PrivateGroup />, h.controller);

    const toggle = await screen.findByRole('switch', SWITCH);
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();

    answer.open();
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
    h.stop();
  });

  it('trusts a change it heard over a slower answer to its first question', async () => {
    const answer = gate();
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:status': async () => {
          await answer.promise;
          return { privateSession: false };
        },
      }),
    });
    renderWithController(<PrivateGroup />, h.controller);
    const toggle = await screen.findByRole('switch', SWITCH);

    h.emit('guardian:state', { privateSession: true });
    expect(toggle).toBeChecked();
    answer.open();
    await Promise.resolve();
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
    h.stop();
  });

  it('says so and keeps the switch as it was when the change cannot be made', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:setPrivate': () => {
          throw new Error('busy');
        },
      }),
    });
    renderWithController(<PrivateGroup />, h.controller);
    const toggle = await screen.findByRole('switch', SWITCH);
    await waitFor(() => expect(toggle).toBeEnabled());

    await userEvent.setup().click(toggle);

    await waitFor(() => expect(toastTitles()).toEqual(['Could not change the private session']));
    expect(toggle).not.toBeChecked();
    h.stop();
  });

  it('leaves the switch disabled and reports it when the state cannot be read', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: handlers({
        'guardian:status': () => {
          throw new Error('not ready');
        },
      }),
    });
    renderWithController(<PrivateGroup />, h.controller);
    const toggle = await screen.findByRole('switch', SWITCH);
    await waitFor(() =>
      expect(h.inputsOf('app:log')).toContainEqual(
        expect.objectContaining({
          scope: 'settings:guardian:status',
          // What kind of failure it was; the words of the error ("not ready") are not sent to the log.
          message: expect.stringMatching(/^Error(?: \||$)/) as string,
        }),
      ),
    );
    expect(JSON.stringify(h.inputsOf('app:log'))).not.toContain('not ready');
    expect(toggle).toBeDisabled();
    h.stop();
  });
});
