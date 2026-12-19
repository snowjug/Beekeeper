/**
 * What the commands write to the log. The log stays on the disk, and PRIVACY.md says that what a person asked is not in
 * it, in a private session or out of one. A command that fails therefore logs what kind of failure it was, and never the
 * name, the address, the city or the word that the request was about, nor the message or the cause of the error that
 * came with it (which a lower layer may have written the request into).
 */
import { describe, expect, it, vi } from 'vitest';
import { webSearchFallback } from '@main/commands';
import { closeAppCommand } from '@main/commands/apps-web/close-app';
import { failureResult } from '@main/commands/apps-web/cards';
import { openAppCommand } from '@main/commands/apps-web/open-app';
import { openWebsiteCommand } from '@main/commands/apps-web/open-website';
import { webSearchCommand } from '@main/commands/apps-web/web-search';
import { youtubeCommand } from '@main/commands/apps-web/youtube';
import { createCommandEngine } from '@main/commands/engine';
import { dictionaryCommand } from '@main/commands/info/define';
import { weatherCommand } from '@main/commands/info/weather';
import { runIntent } from '@main/commands/runner';
import { defineCommand, WeatherError, type RunContext } from '@main/commands/types';
import { SystemError } from '@main/system/types';
import {
  createFakeLogger,
  createFakeServices,
  createFakeSystem,
  loggedText as logged,
  parseContext,
  runContext,
} from './helpers';

const SECRET = 'Zq7-quietly-private-tango';

const leaking = (): Error => new Error(`Nothing is called ${SECRET}`, { cause: new Error(SECRET) });

function contextWith(services: ReturnType<typeof createFakeServices>) {
  const logger = createFakeLogger();
  const ctx: RunContext = runContext({ services, logger });
  return { ctx, logger };
}

describe('a command that fails', () => {
  it('logs no name that was asked to be closed, whatever the error says: an unknown name of more than 100 characters', async () => {
    const longName = `${SECRET} ${'x'.repeat(120)}`;
    const closeApp = vi.fn(() =>
      Promise.reject(
        new SystemError('invalid-argument', `Tell me which app to close: ${longName}`),
      ),
    );
    const { ctx, logger } = contextWith(
      createFakeServices([], { system: createFakeSystem({ closeApp }) }),
    );
    const result = await closeAppCommand.run({ query: longName }, ctx);
    expect(result.failed).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
    expect(logged(logger)).not.toContain(SECRET);
  });

  it('logs no message of a failure that a card is made for', () => {
    const { ctx, logger } = contextWith(createFakeServices());
    failureResult(ctx, `open ${SECRET}`, leaking());
    expect(logger.warn).toHaveBeenCalled();
    expect(logged(logger)).not.toContain(SECRET);
  });

  it('logs no address that was asked to be opened', async () => {
    const url = `https://${SECRET}.example/page`;
    const openExternal = vi.fn(() => Promise.reject(new Error(`Failed to open ${url}`)));
    const services = createFakeServices();
    services.ui.openExternal = openExternal;
    const { ctx, logger } = contextWith(services);
    const result = await openWebsiteCommand.run({ url, host: `${SECRET}.example` }, ctx);
    expect(result.failed).toBe(true);
    expect(logged(logger)).not.toContain(SECRET);
  });

  it.each([
    [
      'a search on a site',
      (ctx: RunContext) => webSearchCommand.run({ engine: 'google', query: SECRET }, ctx),
    ],
    ['a search on YouTube', (ctx: RunContext) => youtubeCommand.run({ query: SECRET }, ctx)],
    [
      'a search of words that nothing else understood',
      (ctx: RunContext) => webSearchFallback(SECRET, ctx),
    ],
  ])('logs no word that was searched for: %s', async (_what, run) => {
    const services = createFakeServices();
    services.ui.openExternal = vi.fn((url: string) =>
      Promise.reject(new Error(`Failed to open URL: ${url}`)),
    );
    const { ctx, logger } = contextWith(services);
    await run(ctx);
    expect(services.ui.openExternal).toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
    expect(logged(logger)).not.toContain(SECRET);
  });

  it('logs no word that was looked up in the dictionary', async () => {
    const services = createFakeServices([], {
      dictionary: { define: vi.fn(() => Promise.reject(leaking())) },
    });
    const { ctx, logger } = contextWith(services);
    await dictionaryCommand.run({ word: SECRET }, ctx);
    expect(logger.warn).toHaveBeenCalled();
    expect(logged(logger)).not.toContain(SECRET);
  });

  it('logs no place that the weather was asked for, and keeps the code of the failure', async () => {
    const forecast = vi.fn(() =>
      Promise.reject(new WeatherError('not-found', `There is no place called ${SECRET}`)),
    );
    const services = createFakeServices([], { weather: { forecast } });
    const { ctx, logger } = contextWith(services);
    await weatherCommand.run({ place: SECRET, day: 0, question: 'general' }, ctx);
    expect(logger.warn).toHaveBeenCalled();
    expect(logged(logger)).not.toContain(SECRET);
    expect(logged(logger)).toContain('not-found');
  });

  it('logs no message of a command that crashed, and still says which command it was', async () => {
    const crashing = defineCommand<Record<string, never>>({
      id: 'crashing',
      number: 999,
      group: 'system',
      title: 'Crashing',
      icon: 'app',
      examples: [],
      match: () => null,
      run: () => Promise.reject(leaking()),
    });
    const { ctx, logger } = contextWith(createFakeServices());
    await runIntent(
      {
        command: crashing,
        slots: {},
        score: 1,
        input: { raw: SECRET, text: SECRET, tokens: [SECRET] },
      },
      ctx,
    );
    expect(logger.error).toHaveBeenCalled();
    expect(logged(logger)).toContain('"crashing"');
    expect(logged(logger)).not.toContain(SECRET);
  });

  it('logs no message of a matcher that crashed on what was said', () => {
    const matching = defineCommand<Record<string, never>>({
      id: 'matching',
      number: 998,
      group: 'system',
      title: 'Matching',
      icon: 'app',
      examples: [],
      match: () => {
        throw leaking();
      },
      run: () => Promise.resolve({ cards: [] }),
    });
    const logger = createFakeLogger();
    createCommandEngine({ modules: [matching], logger }).parse(SECRET, parseContext());
    expect(logger.warn).toHaveBeenCalled();
    expect(logged(logger)).toContain('"matching"');
    expect(logged(logger)).not.toContain(SECRET);
  });
});

describe('opening a site that was asked for by name', () => {
  it('logs no site, and no address, when the browser cannot be started', async () => {
    const services = createFakeServices();
    services.ui.openExternal = vi.fn(() =>
      Promise.reject(new Error('Failed to open https://www.youtube.com')),
    );
    const { ctx, logger } = contextWith(services);
    await openAppCommand.run({ query: 'youtube' }, ctx);
    expect(logger.warn).toHaveBeenCalled();
    expect(logged(logger).toLowerCase()).not.toContain('youtube');
  });
});
