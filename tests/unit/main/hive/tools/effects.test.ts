import { describe, expect, it } from 'vitest';
import { ACTION_CATALOG } from '@shared/guardian/actions';
import { allCommands } from '@main/commands';
import { CLASSIFIED_COMMANDS, kindOfCommand } from '@main/hive/tools/effects';

describe('what each command does to the PC', () => {
  it('knows every command there is, and no command that is not there', () => {
    const ids = allCommands.map((module) => module.id).sort();
    expect([...CLASSIFIED_COMMANDS].sort()).toEqual(ids);
  });

  it('answers with a step Guardian has in its catalogue, or says it is no step at all', () => {
    for (const id of CLASSIFIED_COMMANDS) {
      const kind = kindOfCommand(id, {});
      expect(kind, id).not.toBeNull();
      expect(kind === 'none' || Object.hasOwn(ACTION_CATALOG, kind ?? ''), id).toBe(true);
    }
  });

  it('keeps the stop, the help and the repeat out of the steps, so that they always work', () => {
    for (const id of ['stop', 'settings-and-help', 'repeat']) {
      expect(kindOfCommand(id, {}), id).toBe('none');
    }
  });

  it('counts the screenshot that is saved and opened as a change, and the overlay that is only looked at as a look', () => {
    // The screenshot command writes a file into Pictures and opens Capture Studio: read-only mode refuses it.
    expect(kindOfCommand('screenshot', {})).toBe('file.write');
    expect(ACTION_CATALOG['file.write'].risk).not.toBe('observe');
    // Circle to Search freezes the screen in memory and saves nothing unless the user chooses to.
    expect(kindOfCommand('circle-to-search', {})).toBe('screen.capture');
  });

  it('tells a look-up that sends words to a service on the internet from one that stays on this PC', () => {
    // The place of a forecast and the word of the dictionary go to open-meteo.com and dictionaryapi.dev: a task that was given the memories asks first.
    expect(kindOfCommand('weather', { place: 'oslo', day: 0, question: 'general' })).toBe(
      'info.lookup',
    );
    expect(kindOfCommand('define', { word: 'bee' })).toBe('info.lookup');
    // The forecast of the usual place sends no word that was said or written, and a sum, a unit and the time stay on this PC.
    expect(kindOfCommand('weather', { day: 0, question: 'general' })).toBe('info.query');
    expect(kindOfCommand('weather', { place: '  ', day: 0 })).toBe('info.query');
    for (const id of ['calculate', 'convert', 'datetime', 'briefing']) {
      expect(kindOfCommand(id, {}), id).toBe('info.query');
    }
    expect(ACTION_CATALOG['info.lookup'].risk).toBe('observe');
  });

  it('tells reading from changing for the commands that do both', () => {
    expect(kindOfCommand('notes', { action: 'list' })).toBe('info.query');
    expect(kindOfCommand('notes', { action: 'add', text: 'milk' })).toBe('note.write');
    expect(kindOfCommand('notes', { action: 'delete-last' })).toBe('note.delete');
    expect(kindOfCommand('notes', { action: 'clear', confirmed: false })).toBe('note.clear');

    for (const id of ['timer', 'alarm', 'reminder']) {
      expect(kindOfCommand(id, { action: 'list' }), id).toBe('info.query');
      expect(kindOfCommand(id, { action: 'cancel', target: { kind: 'all' } }), id).toBe(
        'timer.set',
      );
    }
    expect(kindOfCommand('timer', { action: 'start', durationMs: 1000 })).toBe('timer.set');
    expect(kindOfCommand('alarm', { at: new Date(), repeating: false })).toBe('timer.set');

    expect(kindOfCommand('volume', { action: 'get' })).toBe('system.info');
    expect(kindOfCommand('volume', { action: 'set', percent: 40 })).toBe('system.volume');
    expect(kindOfCommand('volume', { action: 'mute' })).toBe('system.volume');
    expect(kindOfCommand('brightness', { action: 'get' })).toBe('system.info');
    expect(kindOfCommand('brightness', { action: 'step', direction: 'up', amount: 10 })).toBe(
      'system.brightness',
    );

    expect(kindOfCommand('power', { action: 'sleep' })).toBe('power.sleep');
    expect(kindOfCommand('power', { action: 'restart' })).toBe('power.restart');
    expect(kindOfCommand('power', { action: 'shutdown' })).toBe('power.shutdown');
  });

  it('takes the worst when the slots are not what the command makes', () => {
    expect(kindOfCommand('notes', { action: 'something new' })).toBe('note.clear');
    expect(kindOfCommand('notes', null)).toBe('note.clear');
    expect(kindOfCommand('power', undefined)).toBe('power.shutdown');
    expect(kindOfCommand('volume', 'loud')).toBe('system.volume');
  });

  it('knows nothing of a command that is not there, whatever it is called', () => {
    for (const id of [
      '',
      'format-disk',
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
    ]) {
      expect(kindOfCommand(id, {}), id).toBeNull();
    }
  });
});
