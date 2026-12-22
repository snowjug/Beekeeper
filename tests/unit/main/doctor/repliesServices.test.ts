/**
 * What the services helper says, held to a strict shape (DO-09): the services of the table with their state, how they are set to start and what they need; what the Service Control Manager
 * wrote in the System log of trouble with them; and what each id of the log gave. A name that is not in the table, an id that is not one of the eight, a state that is not in the closed lists,
 * a day that is not a day, an id twice, or a reply that does not account for every service of the table, is no reading.
 */
import { describe, expect, it } from 'vitest';
import { SERVICES, SERVICE_FAILURES } from '@shared/hive/doctor/services';
import { parseServices } from '@main/doctor/replies';

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const OPTIONS = { windowDays: 7 };

const service = (name: string, patch: Record<string, unknown> = {}) => ({
  name,
  state: 'running',
  start: 'auto',
  needs: [],
  needsOthers: false,
  ...patch,
});

/** Every service of the table, running and set to start by itself, unless a patch says otherwise. */
const everyService = (patches: Record<string, Record<string, unknown>> = {}) =>
  SERVICES.map((one) => service(one.name, patches[one.name] ?? {}));

const idsRead = (patch: Record<number, Record<string, unknown>> = {}) =>
  SERVICE_FAILURES.map((one) => ({ id: one.id, returned: 0, cut: false, ...patch[one.id] }));

const reply = (patch: Record<string, unknown> = {}) => ({
  takenAt: NOW - 400,
  windowDays: 7,
  services: everyService(),
  absent: [],
  failures: [],
  ids: idsRead(),
  unread: [],
  gaps: [],
  ...patch,
});

describe('the services, as a script says them', () => {
  it('are a reading, as the table names them, with what each needs, and what the log gave for each id', () => {
    const reading = parseServices(
      reply({
        services: everyService({
          wuauserv: {
            state: 'stopped',
            start: 'manual',
            needs: ['RpcSs', 'rpceptmapper'],
            needsOthers: true,
          },
          Audiosrv: { start: 'disabled' },
        }),
        failures: [
          {
            service: 'wuauserv',
            id: 7000,
            count: 3,
            days: [20261220, 20261221],
            lastAt: NOW - 3_600_000,
          },
          { service: null, id: 7031, count: 2, days: [20261221], lastAt: NOW - 7_200_000 },
        ],
        ids: idsRead({ 7000: { returned: 3 }, 7031: { returned: 2 } }),
      }),
      NOW,
      OPTIONS,
    );
    expect(reading.status).toBe('ok');
    if (reading.status !== 'ok') return;
    expect(reading.data.at).toBe(NOW - 400);
    expect(reading.data.windowDays).toBe(7);
    expect(reading.data.services).toHaveLength(SERVICES.length);
    expect(reading.data.services.find((one) => one.name === 'wuauserv')).toEqual({
      name: 'wuauserv',
      state: 'stopped',
      start: 'manual',
      needs: ['RpcSs', 'RpcEptMapper'],
      needsOthers: true,
    });
    expect(reading.data.services.find((one) => one.name === 'Audiosrv')?.start).toBe('disabled');
    expect(reading.data.failures).toEqual([
      {
        service: 'wuauserv',
        id: 7000,
        count: 3,
        days: [20261220, 20261221],
        lastAt: NOW - 3_600_000,
      },
      { service: null, id: 7031, count: 2, days: [20261221], lastAt: NOW - 7_200_000 },
    ]);
    expect(reading.data.ids.map((one) => [one.id, one.returned, one.cut])).toEqual(
      SERVICE_FAILURES.map((one) => [one.id, one.id === 7000 ? 3 : one.id === 7031 ? 2 : 0, false]),
    );
    expect(reading.data.unread).toEqual([]);
    expect(reading.data.absent).toEqual([]);
  });

  it('say the services that this PC does not have, and a reply may leave out of its list only what it says is not there', () => {
    const without = ['WlanSvc', 'Audiosrv'];
    const reading = parseServices(
      reply({
        services: everyService().filter((one) => !without.includes(one.name)),
        absent: ['wlansvc', 'Audiosrv'],
      }),
      NOW,
      OPTIONS,
    );
    expect(reading.status).toBe('ok');
    if (reading.status !== 'ok') return;
    expect(reading.data.absent).toEqual(['WlanSvc', 'Audiosrv']);
    expect(reading.data.services.map((one) => one.name)).not.toContain('WlanSvc');
    // A service of the table that is neither said to be there nor said to be absent is a reply that does not account for the table.
    expect(parseServices(reply({ services: everyService().slice(1) }), NOW, OPTIONS)).toMatchObject(
      { status: 'gap', gap: { part: 'services', code: 'invalid' } },
    );
  });

  it('may say that the states, or the log, were not read in full, and then need not account for all of the table or of the ids', () => {
    const partial = parseServices(
      reply({
        services: everyService().slice(0, 5),
        ids: idsRead().slice(0, 3),
        unread: ['services', 'failures'],
        gaps: [
          { part: 'services', code: 'denied' },
          { part: 'system-log', code: 'timeout' },
        ],
      }),
      NOW,
      OPTIONS,
    );
    expect(partial).toMatchObject({
      status: 'ok',
      data: {
        unread: ['services', 'failures'],
        gaps: [
          { part: 'services', code: 'denied' },
          { part: 'system-log', code: 'timeout' },
        ],
      },
    });
    // The ids that were reached are told one by one; a reply that does not say that the log was not read in full must have asked every id.
    expect(parseServices(reply({ ids: idsRead().slice(0, 7) }), NOW, OPTIONS)).toMatchObject({
      status: 'gap',
      gap: { code: 'invalid' },
    });
  });

  it('drops what no script that is right could write: a name that is not in the table, a service twice, a state or a start that is not in the lists, an id that is not one of the eight, a day that is no day, more days than records, more records than the log gave', () => {
    // One failure that is right, with the log having given enough records for it: each case below changes ONE thing of it.
    const failing = (patch: Record<string, unknown> = {}, returned = 5) => ({
      failures: [
        {
          service: 'wuauserv',
          id: 7000,
          count: 2,
          days: [20261221, 20261222],
          lastAt: NOW,
          ...patch,
        },
      ],
      ids: idsRead({ 7000: { returned } }),
    });
    expect(parseServices(reply(failing()), NOW, OPTIONS).status).toBe('ok');
    const bad: Record<string, unknown>[] = [
      { services: [...everyService(), service('SomeThirdPartyService')] },
      { services: [...everyService(), service('wuauserv')] },
      { services: everyService({ BITS: { state: 'exploded' } }) },
      { services: everyService({ BITS: { start: 'boot' } }) },
      { services: everyService({ BITS: { needs: ['C:\\Windows\\evil.exe'] } }) },
      { services: everyService({ BITS: { extra: 'x' } }) },
      failing({ service: 'Other' }),
      failing({ id: 7040 }),
      failing({ days: [20261222, 20261221] }),
      failing({ days: [20261222, 20261222] }),
      failing({ days: [20261221, 20261340] }),
      failing({ days: [20261221, 20261222, 20261223] }),
      failing({ count: 1 }),
      failing({ count: 0 }),
      failing({}, 1),
      {
        ...failing(),
        failures: [
          { service: 'wuauserv', id: 7000, count: 1, days: [20261222], lastAt: NOW },
          { service: 'WUAUSERV', id: 7000, count: 1, days: [20261222], lastAt: NOW },
        ],
      },
      { ids: [...idsRead(), { id: 7000, returned: 0, cut: false }] },
      { ids: idsRead({ 7000: { returned: -1 } }) },
      { unread: ['services', 'services'] },
      { windowDays: 3 },
      { surplus: true },
    ];
    for (const patch of bad) {
      expect(parseServices(reply(patch), NOW, OPTIONS), JSON.stringify(patch)).toMatchObject({
        status: 'gap',
        gap: { part: 'services', code: 'invalid' },
      });
    }
  });

  it('never takes a reply that is not one: nothing, a text, a list, and never throws', () => {
    for (const data of [undefined, null, 'ok', 5, [], {}, { takenAt: 'x' }]) {
      expect(parseServices(data, NOW, OPTIONS)).toMatchObject({ status: 'gap' });
    }
  });

  it('puts a time that is in the future back to now, and cannot be told that a record is newer than the reading', () => {
    const reading = parseServices(
      reply({
        takenAt: NOW + 86_400_000,
        failures: [
          { service: 'BITS', id: 7000, count: 1, days: [20261222], lastAt: NOW + 5 * 86_400_000 },
        ],
        ids: idsRead({ 7000: { returned: 1 } }),
      }),
      NOW,
      OPTIONS,
    );
    expect(reading.status).toBe('ok');
    if (reading.status !== 'ok') return;
    expect(reading.data.at).toBeLessThanOrEqual(NOW + 120_000);
    expect(reading.data.failures[0]?.lastAt).toBeLessThanOrEqual(reading.data.at);
  });
});
