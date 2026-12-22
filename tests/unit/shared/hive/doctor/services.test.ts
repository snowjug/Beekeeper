import { describe, expect, it } from 'vitest';
import {
  ALWAYS_SERVICES,
  SERVICES,
  SERVICE_FAILURES,
  SERVICE_TOPICS,
  failureOf,
  serviceNamed,
  servicesOf,
} from '@shared/hive/doctor/services';

const ASCII = /^[\x20-\x7e]+$/;

describe('the table of services that the doctor looks at', () => {
  it('has a plain name, a label, a purpose and what it matters for each, once each, in ASCII', () => {
    const seen = new Set<string>();
    for (const service of SERVICES) {
      expect(service.name, service.name).toMatch(/^[A-Za-z][A-Za-z0-9_]{1,30}$/);
      expect(seen.has(service.name.toLowerCase()), service.name).toBe(false);
      seen.add(service.name.toLowerCase());
      for (const words of [service.label, service.purpose, service.matters]) {
        expect(words, service.name).toMatch(ASCII);
        expect(words.length, service.name).toBeGreaterThanOrEqual(4);
        expect(words.length, service.name).toBeLessThanOrEqual(160);
      }
      for (const words of [service.purpose, service.matters]) {
        expect(words, service.name).toMatch(/^[A-Z a-z].*[.]$/);
        expect(words.length, service.name).toBeGreaterThan(20);
      }
      expect(service.topics.length, service.name).toBeGreaterThanOrEqual(1);
      for (const topic of service.topics) expect(SERVICE_TOPICS, service.name).toContain(topic);
    }
    expect(SERVICES.length).toBeGreaterThanOrEqual(28);
    expect(SERVICES.length).toBeLessThanOrEqual(40);
  });

  it('has the eleven services that should be running on a Windows PC that is up, and no more (audio, names, addresses and workstations can be set up without them)', () => {
    expect(ALWAYS_SERVICES.map((service) => service.name).sort()).toEqual(
      [
        'BFE',
        'CryptSvc',
        'DcomLaunch',
        'EventLog',
        'PlugPlay',
        'Power',
        'ProfSvc',
        'RpcEptMapper',
        'RpcSs',
        'Schedule',
        'Winmgmt',
      ].sort(),
    );
    for (const name of ['Audiosrv', 'AudioEndpointBuilder', 'Dhcp', 'Dnscache', 'NlaSvc']) {
      expect(serviceNamed(name)?.always, name).toBe(false);
    }
  });

  it('is found by its name in any case, and nothing else is a service of the table', () => {
    expect(serviceNamed('wuauserv')?.label).toBe('Windows Update');
    expect(serviceNamed('WUAUSERV')?.name).toBe('wuauserv');
    expect(serviceNamed('Windows Update')).toBeUndefined();
    expect(serviceNamed('')).toBeUndefined();
    expect(serviceNamed('constructor')).toBeUndefined();
  });

  it('gives the services of a topic, and every one for "all", and each topic has some', () => {
    expect(servicesOf('all')).toEqual(SERVICES);
    for (const topic of SERVICE_TOPICS) {
      expect(servicesOf(topic).length, topic).toBeGreaterThanOrEqual(1);
      for (const service of servicesOf(topic)) expect(service.topics).toContain(topic);
    }
    expect(servicesOf('updates').map((service) => service.name)).toEqual(
      expect.arrayContaining(['wuauserv', 'BITS', 'TrustedInstaller', 'msiserver', 'CryptSvc']),
    );
    expect(servicesOf('printing').map((service) => service.name)).toContain('Spooler');
  });
});

describe('the events of the Service Control Manager that tell of a service in trouble', () => {
  it('are the eight that the design decodes, each with the place of the name of the service in the record and words for it', () => {
    expect(SERVICE_FAILURES.map((one) => one.id)).toEqual([
      7000, 7001, 7009, 7011, 7023, 7024, 7031, 7034,
    ]);
    // 7009 and 7011 begin with a time (in milliseconds): the service is the second value. For the others it is the first.
    expect(Object.fromEntries(SERVICE_FAILURES.map((one) => [one.id, one.at]))).toEqual({
      7000: 0,
      7001: 0,
      7009: 1,
      7011: 1,
      7023: 0,
      7024: 0,
      7031: 0,
      7034: 0,
    });
    for (const one of SERVICE_FAILURES) {
      expect(one.words, String(one.id)).toMatch(ASCII);
      expect(failureOf(one.id)).toBe(one);
    }
    expect(failureOf(7040)).toBeUndefined();
    expect(failureOf(0)).toBeUndefined();
  });
});
