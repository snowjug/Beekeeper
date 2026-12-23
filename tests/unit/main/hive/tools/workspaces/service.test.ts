import { describe, expect, it } from 'vitest';
import { snapRect } from '@shared/hive/tools/windows/layout';
import type { Workspace, WorkspaceItem } from '@shared/hive/tools/workspaces/model';
import { SAYABLE_NAME_RULE } from '@shared/hive/tools/workspaces/sayable';
import { builtinApps } from '@main/system/builtinApps';
import type { InstalledApp } from '@main/system/types';
import { FULL, listed } from '../windows/support';
import { found, idOf, shortcut, workspace, workspacesWorld } from './support';

const word: WorkspaceItem = { kind: 'app', app: 'word' };
const chrome: WorkspaceItem = { kind: 'app', app: 'chrome', slot: 'right' };
const plan: WorkspaceItem = { kind: 'file', path: 'C:\\Users\\me\\Documents\\plan.docx' };
const docs: WorkspaceItem = { kind: 'url', url: 'https://docs.example.com/plan' };

describe('the workspaces that are kept', () => {
  it('are listed, and found by their name in any case and with any spaces', () => {
    const world = workspacesWorld({
      workspaces: [workspace('My Writing', [word], 1), workspace('Reading', [chrome], 2)],
    });
    expect(world.service.list().map((one) => one.name)).toEqual(['My Writing', 'Reading']);
    expect(world.service.find('my  writing')?.id).toBe(idOf(1));
    expect(world.service.find(' READING ')?.id).toBe(idOf(2));
    expect(world.service.find('writing')).toBeNull();
    expect(world.service.find('')).toBeNull();
  });

  it('are kept when they are saved, with an id that is made for them, and are in the document at once', () => {
    const world = workspacesWorld();
    const saved = world.service.save({ name: ' Writing ', items: [word, plan, docs] });
    expect(saved).toEqual({
      ok: true,
      workspace: { id: idOf(101), name: 'Writing', items: [word, plan, docs] },
      replaced: false,
    });
    expect(world.store.file.workspaces).toEqual([saved.ok ? saved.workspace : null]);
    expect(world.store.writes).toBe(1);
  });

  it('are not saved when they are not workspaces: the reason is told, and nothing is written', () => {
    const world = workspacesWorld();
    const bad = [
      { name: '', items: [word] },
      { name: 'Writing', items: [] },
      { name: 'Writing', items: [{ kind: 'app', app: 'C:\\Windows\\cmd.exe' }] },
      { name: 'Writing', items: [{ kind: 'url', url: 'http://example.com' }] },
      { name: 'Writing', items: Array.from({ length: 9 }, () => word) },
      { name: 'Writing', items: [word], colour: 'red' },
    ];
    for (const input of bad) {
      const outcome = world.service.save(input);
      expect(outcome, JSON.stringify(input)).toMatchObject({ ok: false, reason: 'invalid' });
    }
    expect(world.store.writes).toBe(0);
  });

  it('are not saved under a name that cannot be said to start them: the words that say which names are allowed come back, and nothing is written', () => {
    const world = workspacesWorld();
    for (const name of ['Work (client A)', 'Work: Acme', 'Work/Study', 'New', 'workspace 2']) {
      expect(world.service.save({ name, items: [word] }), name).toEqual({
        ok: false,
        reason: 'invalid',
        message: SAYABLE_NAME_RULE,
      });
    }
    expect(world.store.writes).toBe(0);
  });

  it('keep, list and take away a workspace that was kept under a name that cannot be said, before there was such a rule, and keep it changed only by a name that can', () => {
    const old = workspace('Work (client A)', [word], 1);
    const world = workspacesWorld({ workspaces: [old] });
    expect(world.service.list().map((one) => one.name)).toEqual(['Work (client A)']);
    expect(world.service.find('work  (CLIENT a)')?.id).toBe(idOf(1));
    expect(world.service.save({ id: idOf(1), name: 'Work (client A)', items: [chrome] })).toEqual({
      ok: false,
      reason: 'invalid',
      message: SAYABLE_NAME_RULE,
    });
    expect(world.service.save({ id: idOf(1), name: 'Work client A', items: [chrome] })).toEqual({
      ok: true,
      workspace: { id: idOf(1), name: 'Work client A', items: [chrome] },
      replaced: true,
    });

    const other = workspacesWorld({ workspaces: [old] });
    expect(other.service.remove(idOf(1))).toMatchObject({ ok: true });
    expect(other.service.list()).toEqual([]);
  });

  it('do not take an id that a person typed: an id is made for a new one, and a workspace that is changed is named by its own', () => {
    const world = workspacesWorld({ workspaces: [workspace('Writing', [word], 1)] });
    const outcome = world.service.save({ id: '../../x', name: 'Other', items: [word] });
    expect(outcome).toMatchObject({ ok: false, reason: 'unknown' });
    expect(world.store.writes).toBe(0);
  });

  it('are not saved twice under one name, unless that is what is asked: then the one that is kept is changed and keeps its id', () => {
    const world = workspacesWorld({ workspaces: [workspace('Writing', [word], 1)] });
    expect(world.service.save({ name: ' WRITING', items: [chrome] })).toEqual({
      ok: false,
      reason: 'exists',
    });
    const replaced = world.service.save({ name: 'writing', items: [chrome] }, { replace: true });
    expect(replaced).toEqual({
      ok: true,
      workspace: { id: idOf(1), name: 'writing', items: [chrome] },
      replaced: true,
    });
    expect(world.service.list()).toHaveLength(1);
  });

  it("are changed by their id, and named again, unless the name is another one's", () => {
    const world = workspacesWorld({
      workspaces: [workspace('Writing', [word], 1), workspace('Reading', [chrome], 2)],
    });
    expect(world.service.save({ id: idOf(1), name: 'Drafting', items: [word, plan] })).toEqual({
      ok: true,
      workspace: { id: idOf(1), name: 'Drafting', items: [word, plan] },
      replaced: true,
    });
    expect(world.service.save({ id: idOf(1), name: 'reading', items: [word] })).toEqual({
      ok: false,
      reason: 'exists',
    });
    expect(world.service.save({ id: idOf(1), name: 'DRAFTING', items: [word] })).toMatchObject({
      ok: true,
    });
    expect(world.service.list().map((one) => one.name)).toEqual(['DRAFTING', 'Reading']);
  });

  it('are twenty at most', () => {
    const world = workspacesWorld({
      workspaces: Array.from({ length: 20 }, (_unused, index) =>
        workspace(`Space ${String(index)}`, [word], index + 1),
      ),
    });
    expect(world.service.save({ name: 'One more', items: [word] })).toEqual({
      ok: false,
      reason: 'too-many',
    });
    expect(world.service.save({ id: idOf(3), name: 'Renamed', items: [word] })).toMatchObject({
      ok: true,
    });
  });

  it('are taken away by their id, and what is not there is said not to be', () => {
    const world = workspacesWorld({
      workspaces: [workspace('Writing', [word], 1), workspace('Reading', [chrome], 2)],
    });
    expect(world.service.remove(idOf(1))).toMatchObject({
      ok: true,
      workspace: { name: 'Writing' },
    });
    expect(world.service.list().map((one) => one.name)).toEqual(['Reading']);
    expect(world.service.remove(idOf(1))).toEqual({ ok: false, reason: 'unknown' });
    expect(world.service.remove('nonsense')).toEqual({ ok: false, reason: 'unknown' });
  });

  it('are neither changed nor said to be empty while the file cannot be read', () => {
    const world = workspacesWorld({ workspaces: [workspace('Writing', [word], 1)] });
    world.store.locked = true;
    expect(world.service.ready()).toBe(false);
    expect(world.service.save({ name: 'New', items: [word] })).toEqual({
      ok: false,
      reason: 'locked',
    });
    expect(world.service.remove(idOf(1))).toEqual({ ok: false, reason: 'locked' });
    expect(world.store.writes).toBe(0);
    world.store.locked = false;
    expect(world.store.read().workspaces).toHaveLength(1);
  });

  it("can be taken away, and looked at, whatever the switch and read-only mode say: they are the person's own list", () => {
    const world = workspacesWorld({
      workspaces: [workspace('Writing', [word], 1)],
      policy: { enabled: false, readOnly: true },
    });
    expect(world.service.list()).toHaveLength(1);
    expect(world.service.remove(idOf(1))).toMatchObject({ ok: true });
    expect(world.service.save({ name: 'Kept', items: [word] })).toMatchObject({ ok: true });
  });

  it('say why they cannot be started: the switch of Settings > Tools is off, or read-only mode is on', () => {
    const world = workspacesWorld({ policy: { enabled: false } });
    expect(world.service.unavailable()).toBe('off');
    world.policy.enabled = true;
    expect(world.service.unavailable()).toBeNull();
    world.policy.readOnly = true;
    expect(world.service.unavailable()).toBe('read-only');
  });
});

describe('starting a workspace', () => {
  const writing = workspace('Writing', [word, plan, docs], 1);

  function written() {
    const world = workspacesWorld({ workspaces: [writing] });
    world.open.apps.set('word', [found(shortcut('Word', 'winword'))]);
    return world;
  }

  it('does nothing, and asks the PC nothing, while the switch is off or read-only mode is on, or for a name that is none', async () => {
    const world = written();
    world.policy.enabled = false;
    expect(await world.service.start(idOf(1), world.open, world.signal)).toEqual({
      ok: false,
      reason: 'off',
    });
    world.policy.enabled = true;
    world.policy.readOnly = true;
    expect(await world.service.start(idOf(1), world.open, world.signal)).toEqual({
      ok: false,
      reason: 'read-only',
    });
    world.policy.readOnly = false;
    expect(await world.service.start(idOf(9), world.open, world.signal)).toEqual({
      ok: false,
      reason: 'unknown',
    });
    const stopped = new AbortController();
    stopped.abort();
    expect(await world.service.start(idOf(1), world.open, stopped.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
    expect(world.open.queries).toEqual([]);
    expect(world.open.launched).toEqual([]);
  });

  it('opens each item, in order, the app by its name, the file by its path and the page by its address', async () => {
    const world = written();
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toEqual({
      ok: true,
      workspace: writing,
      items: [
        { item: word, result: 'opened' },
        { item: plan, result: 'opened' },
        { item: docs, result: 'opened' },
      ],
      slots: [],
    });
    expect(world.open.queries).toEqual(['word']);
    expect(world.open.launched).toEqual(['Word']);
    expect(world.open.files).toEqual([plan.kind === 'file' ? plan.path : '']);
    expect(world.open.urls).toEqual(['https://docs.example.com/plan']);
  });

  it('starts what the person was asked about, and nothing else: a workspace that changed, or was deleted, since is not started', async () => {
    const world = written();
    const asked = { workspace: writing, session: world.service.session() };
    expect(await world.service.start(idOf(1), world.open, world.signal, asked)).toMatchObject({
      ok: true,
    });
    world.open.launched.length = 0;
    world.service.save({ id: idOf(1), name: 'Writing', items: [word, docs] });
    expect(await world.service.start(idOf(1), world.open, world.signal, asked)).toEqual({
      ok: false,
      reason: 'changed',
    });
    // Put back as it was, and then named again: that is a change too.
    world.service.save({ id: idOf(1), name: 'Writing', items: [word, plan, docs] });
    world.service.save({ id: idOf(1), name: 'Writing 2', items: [word, plan, docs] });
    expect(await world.service.start(idOf(1), world.open, world.signal, asked)).toEqual({
      ok: false,
      reason: 'changed',
    });
    world.service.remove(idOf(1));
    expect(await world.service.start(idOf(1), world.open, world.signal, asked)).toEqual({
      ok: false,
      reason: 'unknown',
    });
    expect(world.open.launched).toEqual([]);
    expect(world.open.files).toHaveLength(1);
  });

  it('is not started by a yes that was given to a question that the switch or the mode has gone off and on since', async () => {
    const world = written();
    const asked = () => ({ workspace: writing, session: world.service.session() });
    const first = asked();
    world.policy.enabled = false;
    world.service.refresh();
    world.policy.enabled = true;
    expect(await world.service.start(idOf(1), world.open, world.signal, first)).toEqual({
      ok: false,
      reason: 'changed',
    });
    const second = asked();
    world.policy.readOnly = true;
    world.service.refresh();
    world.policy.readOnly = false;
    expect(await world.service.start(idOf(1), world.open, world.signal, second)).toEqual({
      ok: false,
      reason: 'changed',
    });
    const third = asked();
    world.service.refresh();
    expect(await world.service.start(idOf(1), world.open, world.signal, third)).toMatchObject({
      ok: true,
    });
    expect(world.open.launched).toEqual(['Word']);
  });

  it('finds an app that was kept by the name of its program among the apps that start that program, and asks what is called so only when none does', async () => {
    const world = workspacesWorld({
      workspaces: [workspace('Writing', [{ kind: 'app', app: 'winword.exe' }], 1)],
    });
    world.open.install('Word', 'winword');
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, items: [{ result: 'opened' }] });
    expect(world.open.programQueries).toEqual(['winword']);
    expect(world.open.queries).toEqual([]);
    expect(world.open.launched).toEqual(['Word']);

    // A name that no program has is looked for by what it is called, after the programs.
    const named = workspacesWorld({ workspaces: [workspace('Writing', [word], 1)] });
    named.open.apps.set('word', [found(shortcut('Word', 'winword'))]);
    await named.service.start(idOf(1), named.open, named.signal);
    expect(named.open.programQueries).toEqual(['word']);
    expect(named.open.queries).toEqual(['word']);
    expect(named.open.launched).toEqual(['Word']);
  });

  it('opens the app that starts the program whose name also fits when several do', async () => {
    const world = workspacesWorld({
      workspaces: [workspace('Work', [{ kind: 'app', app: 'chrome' }], 1)],
    });
    world.open.programs.set('chrome', [
      found(shortcut('Google Chrome', 'chrome'), 0.98),
      found(shortcut('Gmail', 'chrome'), 0.5),
      found(shortcut('YouTube', 'chrome'), 0.5),
    ]);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, items: [{ result: 'opened' }] });
    expect(world.open.launched).toEqual(['Google Chrome']);
  });

  it('does not take the only app that starts a program for it when its name does not say so: what is called so is opened, and nothing when there is none', async () => {
    const world = workspacesWorld({
      workspaces: [
        workspace(
          'Work',
          [
            { kind: 'app', app: 'cmd' },
            { kind: 'app', app: 'devenv' },
          ],
          1,
        ),
      ],
    });
    world.open.programs.set('cmd', [found(shortcut('Deploy', 'cmd'), 0.5)]);
    world.open.apps.set('cmd', [found(shortcut('Command Prompt', 'cmd'), 0.98)]);
    world.open.programs.set('devenv', [found(shortcut('Visual Studio 2022', 'devenv'), 0.5)]);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'not-found' }],
    });
    expect(world.open.queries).toEqual(['cmd', 'devenv']);
    expect(world.open.launched).toEqual(['Command Prompt']);
  });

  it('keeps a window by the name of the only app that starts its program, however little the name says of it, and opens that app by that name', async () => {
    const world = workspacesWorld({
      windows: [listed('1', 'devenv.exe', snapRect(FULL.work, 'left'))],
    });
    const studio = shortcut('Visual Studio 2022', 'devenv');
    world.open.programs.set('devenv', [found(studio, 0.5)]);
    world.open.apps.set('visual studio 2022', [found(studio, 1)]);
    const made = await world.service.capture('Work', world.open, world.signal);
    expect(made).toMatchObject({
      ok: true,
      workspace: { items: [{ kind: 'app', app: 'Visual Studio 2022', slot: 'left' }] },
    });
    if (!made.ok) throw new Error('The workspace was not made.');
    const outcome = await world.service.start(made.workspace.id, world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, items: [{ result: 'opened' }] });
    expect(world.open.launched).toEqual(['Visual Studio 2022']);
  });

  it('says that more than one app comes to a program that two apps start alike, and opens none of them, whatever the names say of it', async () => {
    const world = workspacesWorld({
      workspaces: [workspace('Work', [{ kind: 'app', app: 'wfica32' }], 1)],
    });
    world.open.programs.set('wfica32', [
      found(shortcut('Citrix Workspace', 'wfica32'), 0.5),
      found(shortcut('Citrix Receiver', 'wfica32'), 0.5),
    ]);
    world.open.apps.set('wfica32', [found(shortcut('Citrix Workspace', 'wfica32'), 0.95)]);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, items: [{ result: 'unclear' }] });
    expect(world.open.launched).toEqual([]);
  });

  it('never opens an app that only comes close when two do, and says so, and says when there is none', async () => {
    const world = workspacesWorld({
      workspaces: [
        workspace(
          'Writing',
          [
            { kind: 'app', app: 'note' },
            { kind: 'app', app: 'excel' },
          ],
          1,
        ),
      ],
    });
    world.open.apps.set('note', [
      found(shortcut('Notepad', 'notepad'), 0.6),
      found(shortcut('Notes', 'notes'), 0.58),
    ]);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'unclear' }, { result: 'not-found' }],
    });
    expect(world.open.launched).toEqual([]);
  });

  it('takes the name of a site for no program, and opens nothing for it', async () => {
    const world = workspacesWorld({
      workspaces: [workspace('Videos', [{ kind: 'app', app: 'youtube' }], 1)],
    });
    world.open.apps.set('youtube', []);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, items: [{ result: 'not-found' }] });
    expect(world.open.launched).toEqual([]);
  });

  it('goes on with the next item when one cannot be opened, and opens nothing in its place', async () => {
    const world = written();
    world.open.failLaunch.add('Word');
    world.open.fileAnswers.set(plan.kind === 'file' ? plan.path : '', { ok: false, reason: 'off' });
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'failed' }, { result: 'refused', why: 'off' }, { result: 'opened' }],
    });
    expect(world.open.urls).toEqual(['https://docs.example.com/plan']);
    expect(world.open.launched).toEqual([]);
  });

  it('says that a file could not be opened when the files service says no and says why not nothing', async () => {
    const world = written();
    world.open.fileAnswers.set(plan.kind === 'file' ? plan.path : '', { ok: true, value: false });
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, items: [{}, { result: 'failed' }, {}] });
  });

  it('does not open a web address that is not https, whatever the document holds', async () => {
    const bad = workspace(
      'Bad',
      [
        { kind: 'url', url: 'http://example.com' },
        { kind: 'url', url: `${'javascript'}:alert(1)` },
      ],
      1,
    );
    const world = workspacesWorld({ workspaces: [bad] });
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'refused' }, { result: 'refused' }],
    });
    expect(world.open.urls).toEqual([]);
  });

  it('never names more than the kind and the name of what it opened, and never the title of a window', async () => {
    const world = written();
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(JSON.stringify(outcome)).not.toContain('title');
  });

  it('does one start at a time, in the order in which they were asked', async () => {
    const world = written();
    let release: () => void = () => undefined;
    world.open.findGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = world.service.start(idOf(1), world.open, world.signal);
    const second = world.service.start(idOf(1), world.open, world.signal);
    await new Promise((resolve) => setImmediate(resolve));
    // Only the first has begun: it is held at its first look for the app.
    expect(world.open.programQueries).toEqual(['word']);
    expect(world.open.queries).toEqual([]);
    world.open.findGate = null;
    release();
    await Promise.all([first, second]);
    expect(world.open.programQueries).toEqual(['word', 'word']);
    expect(world.open.queries).toEqual(['word', 'word']);
    expect(world.open.launched).toEqual(['Word', 'Word']);
  });
});

describe('starting a workspace, while the switch or read-only mode turns', () => {
  const writing = workspace('Writing', [word, plan, docs], 1);
  const prepared = () => {
    const world = workspacesWorld({ workspaces: [writing] });
    world.open.apps.set('word', [found(shortcut('Word', 'winword'))]);
    return world;
  };

  it('opens no more once read-only mode is turned on between two items, says so, and leaves the rest as it is', async () => {
    const world = prepared();
    world.open.beforeLaunch = () => undefined;
    const original = world.open.launchApp.bind(world.open);
    world.open.launchApp = async (app, signal, last) => {
      await original(app, signal, last);
      world.policy.readOnly = true;
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toEqual({
      ok: true,
      workspace: writing,
      items: [
        { item: word, result: 'opened' },
        { item: plan, result: 'stopped' },
        { item: docs, result: 'stopped' },
      ],
      slots: [],
      halted: 'read-only',
    });
    expect(world.open.files).toEqual([]);
    expect(world.open.urls).toEqual([]);
  });

  it('does not start an app that was looked for while the switch was turned off, and opens nothing', async () => {
    const world = prepared();
    let release: () => void = () => undefined;
    world.open.findGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = world.service.start(idOf(1), world.open, world.signal);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.enabled = false;
    release();
    const outcome = await pending;
    expect(outcome).toMatchObject({ ok: true, halted: 'off' });
    expect(world.open.launched).toEqual([]);
    expect(world.open.files).toEqual([]);
    expect(world.open.urls).toEqual([]);
  });

  it('gives the program a last look that says no when read-only mode came since the app was chosen', async () => {
    const world = prepared();
    world.open.beforeLaunch = () => {
      world.policy.readOnly = true;
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      halted: 'read-only',
      items: [{ result: 'stopped' }, { result: 'stopped' }, { result: 'stopped' }],
    });
    expect(world.open.launched).toEqual([]);
  });

  it('does not hand a file over after a stop, whatever the switch and the mode say', async () => {
    const world = workspacesWorld({ workspaces: [workspace('Files', [plan], 1)] });
    const stop = new AbortController();
    const hand = world.open.openFile.bind(world.open);
    world.open.openFile = (path, signal, before) => {
      stop.abort();
      return hand(path, signal, before);
    };
    const outcome = await world.service.start(idOf(1), world.open, stop.signal);
    expect(world.open.files).toEqual([]);
    expect(outcome).toMatchObject({ ok: true, items: [{ result: 'stopped' }] });
    expect(outcome).not.toHaveProperty('halted');
  });

  it('hands the file over only while the switch and the mode allow it, as the last word', async () => {
    const world = workspacesWorld({ workspaces: [workspace('Files', [plan], 1)] });
    world.open.fileAnswers.clear();
    const hand = world.open.openFile.bind(world.open);
    world.open.openFile = (path, signal, before) => {
      world.policy.readOnly = true;
      return hand(path, signal, before);
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    // What stopped it is the mode, and not the file: it is told as the mode and as not reached.
    expect(outcome).toMatchObject({
      ok: true,
      halted: 'read-only',
      items: [{ result: 'stopped' }],
    });
    expect(world.open.files).toEqual([]);
  });

  it('ends the signal that a launch was given when the switch or the mode is told to the service, though the launch never asks the last look that it was given', async () => {
    for (const turn of [
      (policy: { enabled: boolean; readOnly: boolean }) => {
        policy.readOnly = true;
      },
      (policy: { enabled: boolean; readOnly: boolean }) => {
        policy.enabled = false;
      },
    ]) {
      const world = prepared();
      // The guard of read-only mode puts a look of its own in the place of this one, so that what ends the launch is the signal.
      world.open.asksLastLook = false;
      world.open.beforeLaunch = () => {
        turn(world.policy);
        world.service.refresh();
      };
      await world.service.start(idOf(1), world.open, world.signal);
      expect(world.open.signals[0]?.aborted).toBe(true);
      expect(world.open.launched).toEqual([]);
    }
  });

  it('opens no web page once the mode or the switch has turned, or a stop has come, since the page before it was opened', async () => {
    const more: WorkspaceItem = { kind: 'url', url: 'https://docs.example.com/notes' };
    const pages = workspace('Pages', [docs, more], 1);
    const cases: { name: string; end: (world: ReturnType<typeof workspacesWorld>) => void }[] = [
      {
        name: 'read-only mode',
        end: (world) => {
          world.policy.readOnly = true;
        },
      },
      {
        name: 'the switch',
        end: (world) => {
          world.policy.enabled = false;
        },
      },
    ];
    for (const { name, end } of cases) {
      const world = workspacesWorld({ workspaces: [pages] });
      const original = world.open.openUrl.bind(world.open);
      world.open.openUrl = async (url) => {
        const opened = await original(url);
        end(world);
        return opened;
      };
      const outcome = await world.service.start(idOf(1), world.open, world.signal);
      expect(outcome, name).toMatchObject({
        ok: true,
        items: [{ result: 'opened' }, { result: 'stopped' }],
      });
      expect(world.open.urls, name).toEqual(['https://docs.example.com/plan']);
    }

    const world = workspacesWorld({ workspaces: [pages] });
    const stop = new AbortController();
    const original = world.open.openUrl.bind(world.open);
    world.open.openUrl = async (url) => {
      const opened = await original(url);
      stop.abort();
      return opened;
    };
    const outcome = await world.service.start(idOf(1), world.open, stop.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'stopped' }],
    });
    expect(world.open.urls).toEqual(['https://docs.example.com/plan']);
  });

  it('opens no more once it is stopped, and says nothing of the switch or the mode', async () => {
    const world = prepared();
    const stop = new AbortController();
    const original = world.open.launchApp.bind(world.open);
    world.open.launchApp = async (app, signal, last) => {
      await original(app, signal, last);
      stop.abort();
    };
    const outcome = await world.service.start(idOf(1), world.open, stop.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'stopped' }, { result: 'stopped' }],
    });
    expect(outcome).not.toHaveProperty('halted');
  });

  it('does not say that it was ended when everything was done before the mode turned', async () => {
    const world = workspacesWorld({ workspaces: [workspace('One', [docs], 1)] });
    const original = world.open.openUrl.bind(world.open);
    world.open.openUrl = async (url) => {
      const opened = await original(url);
      world.policy.readOnly = true;
      world.service.refresh();
      return opened;
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, items: [{ result: 'opened' }] });
    expect(outcome).not.toHaveProperty('halted');
  });
});

describe('the windows of a workspace', () => {
  const placed = [
    { kind: 'app', app: 'word', slot: 'left' },
    { kind: 'app', app: 'chrome', slot: 'right' },
    { kind: 'app', app: 'notepad' },
  ] satisfies WorkspaceItem[];
  const writing = workspace('Writing', placed, 1);

  function arranged(windows: ReturnType<typeof listed>[] = []) {
    const world = workspacesWorld({ workspaces: [writing], windows });
    world.open.apps.set('word', [found(shortcut('Word', 'winword'))]);
    world.open.apps.set('chrome', [found(shortcut('Chrome', 'chrome'))]);
    world.open.apps.set('notepad', [found(shortcut('Notepad', 'notepad'))]);
    return world;
  }

  it('are put in their places once they are on the screen: the apps are all started first, and each window is waited for and then snapped', async () => {
    const world = arranged([
      listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 }),
      listed('2', 'chrome.exe', { x: 300, y: 200, width: 900, height: 700 }),
      listed('3', 'notepad.exe', { x: 500, y: 300, width: 500, height: 400 }),
    ]);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'opened' }, { result: 'opened' }],
      slots: [
        { app: 'word', slot: 'left', result: 'placed' },
        { app: 'chrome', slot: 'right', result: 'placed' },
      ],
    });
    expect(world.open.launched).toEqual(['Word', 'Chrome', 'Notepad']);
    expect(world.windows?.placer.placed).toEqual([
      { id: '1', target: { rect: snapRect(FULL.work, 'left') } },
      { id: '2', target: { rect: snapRect(FULL.work, 'right') } },
    ]);
    expect(world.sleeps).toEqual([]);
  });

  it('are waited for, half a second at a time, while the program opens them, and are put in their places when they come', async () => {
    const world = arranged();
    world.onSleep.run = (count) => {
      if (count === 3 && world.windows !== undefined) {
        world.windows.screen.windows = [
          listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 }),
        ];
        world.windows.placer.add('1', { x: 100, y: 100, width: 800, height: 600 });
      }
      if (count === 5 && world.windows !== undefined) {
        world.windows.screen.windows = [
          listed('2', 'chrome.exe', { x: 300, y: 200, width: 900, height: 700 }),
          ...(world.windows.screen.windows ?? []),
        ];
        world.windows.placer.add('2', { x: 300, y: 200, width: 900, height: 700 });
      }
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [
        { app: 'word', result: 'placed' },
        { app: 'chrome', result: 'placed' },
      ],
    });
    expect(world.sleeps.every((ms) => ms === 500)).toBe(true);
    expect(world.windows?.placer.placed.map((move) => move.id)).toEqual(['1', '2']);
  });

  it('are given up on after ten seconds in all, and said not to have come', async () => {
    const world = arranged();
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [
        { app: 'word', result: 'no-window' },
        { app: 'chrome', result: 'no-window' },
      ],
    });
    // Twenty looks of half a second at the two together, and not ten seconds for each.
    expect(world.sleeps).toHaveLength(20);
    expect(world.sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(10_000);
  });

  it('are not touched when the arranging of windows cannot be used: the apps are started, and the places are said not to have been given', async () => {
    const world = workspacesWorld({ workspaces: [writing] });
    world.open.apps.set('word', [found(shortcut('Word', 'winword'))]);
    world.open.apps.set('chrome', [found(shortcut('Chrome', 'chrome'))]);
    world.open.apps.set('notepad', [found(shortcut('Notepad', 'notepad'))]);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'opened' }, { result: 'opened' }],
      slots: [
        { app: 'word', result: 'not-arranged' },
        { app: 'chrome', result: 'not-arranged' },
      ],
    });
    expect(world.sleeps).toEqual([]);
  });

  it('are not waited for when the app did not start: no place is given for what was not opened', async () => {
    const world = arranged([listed('1', 'winword.exe')]);
    world.open.failLaunch.add('Word');
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, slots: [{ app: 'chrome', result: 'no-window' }] });
  });

  it('are put in no more places once the mode is turned on while they are waited for', async () => {
    const world = arranged();
    world.onSleep.run = (count) => {
      if (count === 2) world.policy.readOnly = true;
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      halted: 'read-only',
      slots: [
        { app: 'word', result: 'stopped' },
        { app: 'chrome', result: 'stopped' },
      ],
    });
    expect(world.windows?.placer.placeCalls).toBe(0);
  });

  it('are waited for no longer after a stop', async () => {
    const world = arranged();
    const stop = new AbortController();
    world.onSleep.run = (count) => {
      if (count === 2) stop.abort();
    };
    const outcome = await world.service.start(idOf(1), world.open, stop.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [{ result: 'stopped' }, { result: 'stopped' }],
    });
    expect(world.sleeps).toHaveLength(2);
  });

  it('are said not to have been given when the arranging of windows is off, and the apps are started all the same', async () => {
    const world = arranged([listed('1', 'winword.exe'), listed('2', 'chrome.exe')]);
    if (world.windows !== undefined) world.windows.policy.enabled = false;
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'opened' }, { result: 'opened' }],
      slots: [
        { app: 'word', result: 'windows-off' },
        { app: 'chrome', result: 'windows-off' },
      ],
    });
    expect(outcome).not.toHaveProperty('halted');
    expect(world.sleeps).toEqual([]);
    expect(world.windows?.placer.placeCalls).toBe(0);
  });

  it('are found by the program that was started, and not by the name that the workspace holds, and never by the title of a window', async () => {
    const named = workspace('Writing', [{ kind: 'app', app: 'Microsoft Word', slot: 'left' }], 1);
    const world = workspacesWorld({
      workspaces: [named],
      windows: [
        listed(
          '1',
          'notepad.exe',
          { x: 10, y: 10, width: 600, height: 400 },
          { title: 'winword tips - Notepad' },
        ),
        listed('2', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 }),
      ],
    });
    world.open.apps.set('microsoft word', [found(shortcut('Microsoft Word', 'winword'))]);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [{ app: 'Microsoft Word', slot: 'left', result: 'placed' }],
    });
    expect(world.windows?.placer.placed.map((move) => move.id)).toEqual(['2']);
  });

  it('are found by the program that a built-in app shows its windows as, which its entry of the catalog says: "File Explorer" is "explorer", the Calculator is "calculatorapp"', async () => {
    const entry = (name: string): InstalledApp => {
      const app = builtinApps().find((one) => one.name === name);
      if (app === undefined) throw new Error(`There is no built-in app called ${name}.`);
      return app;
    };
    const tools = workspace(
      'Tools',
      [
        { kind: 'app', app: 'File Explorer', slot: 'left' },
        { kind: 'app', app: 'Task Manager', slot: 'right' },
        { kind: 'app', app: 'Calculator', slot: 'top' },
      ],
      1,
    );
    const world = workspacesWorld({
      workspaces: [tools],
      windows: [
        listed('2', 'taskmgr.exe', { x: 200, y: 200, width: 700, height: 500 }),
        listed('3', 'calculatorapp.exe', { x: 300, y: 300, width: 400, height: 500 }),
      ],
    });
    for (const name of ['File Explorer', 'Task Manager', 'Calculator']) {
      world.open.apps.set(name.toLowerCase(), [found(entry(name), 1)]);
    }
    // File Explorer opens a window of its own: one that was there before is not taken for it (see below).
    world.open.beforeLaunch = (name) => {
      if (name !== 'File Explorer' || world.windows === undefined) return;
      const bounds = { x: 100, y: 100, width: 800, height: 600 };
      world.windows.placer.add('1', bounds);
      world.windows.screen.windows?.unshift(
        listed('1', 'explorer.exe', bounds, { title: 'Downloads' }),
      );
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [
        { app: 'File Explorer', slot: 'left', result: 'placed' },
        { app: 'Task Manager', slot: 'right', result: 'placed' },
        { app: 'Calculator', slot: 'top', result: 'placed' },
      ],
    });
    expect(world.arranged.map((request) => request.subject)).toEqual([
      { kind: 'apps', names: ['explorer'], byProgram: true, notAmong: new Set(['2', '3']) },
      { kind: 'apps', names: ['taskmgr'], byProgram: true },
      { kind: 'apps', names: ['calculatorapp'], byProgram: true },
    ]);
    expect(world.windows?.placer.placed.map((move) => move.id)).toEqual(['1', '2', '3']);
  });

  it.each([
    ['a new window of File Explorer comes', true],
    ['none comes', false],
  ])(
    'never moves a window of explorer.exe that was on the screen before File Explorer was opened, as the Control Panel is one, when %s',
    async (_what, opens) => {
      const explorer = builtinApps().find((one) => one.name === 'File Explorer');
      const bounds = { x: 100, y: 100, width: 800, height: 600 };
      const world = workspacesWorld({
        workspaces: [workspace('Files', [{ kind: 'app', app: 'File Explorer', slot: 'left' }], 1)],
        windows: [listed('1', 'explorer.exe', bounds, { title: 'Control Panel' })],
      });
      world.open.apps.set('file explorer', [found(explorer as InstalledApp, 1)]);
      world.onSleep.run = (count) => {
        if (!opens || count !== 2 || world.windows === undefined) return;
        world.windows.placer.add('2', bounds);
        world.windows.screen.windows?.push(listed('2', 'explorer.exe', bounds, { title: 'Home' }));
      };
      const outcome = await world.service.start(idOf(1), world.open, world.signal);
      expect(outcome).toMatchObject({
        ok: true,
        slots: [{ result: opens ? 'placed' : 'no-window' }],
      });
      expect(world.windows?.placer.placed.map((move) => move.id)).toEqual(opens ? ['2'] : []);
    },
  );

  it('moves no window for File Explorer when the windows on the screen before it was opened could not be told', async () => {
    const explorer = builtinApps().find((one) => one.name === 'File Explorer');
    const bounds = { x: 100, y: 100, width: 800, height: 600 };
    const world = workspacesWorld({
      workspaces: [workspace('Files', [{ kind: 'app', app: 'File Explorer', slot: 'left' }], 1)],
      windows: [],
    });
    world.open.apps.set('file explorer', [found(explorer as InstalledApp, 1)]);
    if (world.windows === undefined) throw new Error('The windows were not made.');
    const screen = world.windows.screen;
    screen.windows = null;
    world.open.beforeLaunch = () => {
      world.windows?.placer.add('1', bounds);
      screen.windows = [listed('1', 'explorer.exe', bounds)];
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, slots: [{ result: 'not-arranged' }] });
    expect(world.windows.placer.placed).toEqual([]);
  });

  it('are found by the name that the workspace holds when the app tells no program: a packaged app of the Store, a shortcut that leads to no program that can be told', async () => {
    const reading = workspace(
      'Reading',
      [
        { kind: 'app', app: 'microsoft.photos', slot: 'left' },
        { kind: 'app', app: 'viewer.exe', slot: 'right' },
        { kind: 'app', app: 'odd', slot: 'top' },
      ],
      1,
    );
    const world = workspacesWorld({
      workspaces: [reading],
      windows: [
        listed('1', 'microsoft.photos.exe'),
        listed('2', 'viewer.exe'),
        listed('3', 'odd.exe'),
      ],
    });
    world.open.apps.set('microsoft.photos', [
      found(
        {
          name: 'Photos',
          key: 'photos',
          kind: 'uwp',
          target: 'Microsoft.Windows.Photos_8wekyb3d8bbwe!App',
        },
        1,
      ),
    ]);
    world.open.apps.set('viewer', [found(shortcut('Viewer', null), 1)]);
    world.open.apps.set('odd', [found(shortcut('Odd', ''), 1)]);
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [{ result: 'placed' }, { result: 'placed' }, { result: 'placed' }],
    });
    expect(world.arranged.map((request) => request.subject)).toEqual([
      { kind: 'apps', names: ['microsoft.photos'], byProgram: true },
      { kind: 'apps', names: ['viewer'], byProgram: true },
      { kind: 'apps', names: ['odd'], byProgram: true },
    ]);
  });

  it('says that arranging windows was turned off while the windows were waited for, and not that the workspace was stopped', async () => {
    const world = arranged();
    world.onSleep.run = (count) => {
      if (count === 2 && world.windows !== undefined) world.windows.policy.enabled = false;
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [
        { app: 'word', result: 'windows-off' },
        { app: 'chrome', result: 'windows-off' },
      ],
    });
    expect(outcome).not.toHaveProperty('halted');
  });

  it('says that arranging windows was turned off while a window was being put in its place, and not that the workspace was stopped', async () => {
    const world = arranged([
      listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 }),
      listed('2', 'chrome.exe', { x: 300, y: 200, width: 900, height: 700 }),
    ]);
    const windows = world.windows;
    if (windows === undefined) throw new Error('there are windows');
    windows.placer.during = () => {
      windows.policy.enabled = false;
      windows.arranger.refresh();
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [
        { app: 'word', result: 'windows-off' },
        { app: 'chrome', result: 'windows-off' },
      ],
    });
    expect(outcome).not.toHaveProperty('halted');
  });

  it('says that a window was not put in its place when Windows would not move it, and does not say that it was', async () => {
    const world = arranged([
      listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 }),
      listed('2', 'chrome.exe', { x: 300, y: 200, width: 900, height: 700 }),
    ]);
    world.windows?.placer.answers.set('1', { ok: false, reason: 'refused' });
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [
        { app: 'word', result: 'not-arranged' },
        { app: 'chrome', result: 'placed' },
      ],
    });
  });

  it('says that a window was stopped, and not that Windows would not move it, when a stop comes while it is being put in its place', async () => {
    const world = arranged([
      listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 }),
      listed('2', 'chrome.exe', { x: 300, y: 200, width: 900, height: 700 }),
    ]);
    const windows = world.windows;
    if (windows === undefined) throw new Error('there are windows');
    const stop = new AbortController();
    let moves = 0;
    windows.placer.during = () => {
      moves += 1;
      if (moves === 2) stop.abort();
    };
    const outcome = await world.service.start(idOf(1), world.open, stop.signal);
    expect(outcome).toMatchObject({
      ok: true,
      slots: [
        { app: 'word', result: 'placed' },
        { app: 'chrome', result: 'stopped' },
      ],
    });
    // A stop of the person is no turn of the switch or of the mode.
    expect(outcome).not.toHaveProperty('halted');
  });

  it('says that the workspace was turned off, and not that Windows would not move the windows, when its switch is turned off while the first one is being put in its place', async () => {
    const world = arranged([
      listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 }),
      listed('2', 'chrome.exe', { x: 300, y: 200, width: 900, height: 700 }),
    ]);
    const windows = world.windows;
    if (windows === undefined) throw new Error('there are windows');
    windows.placer.during = () => {
      world.policy.enabled = false;
      world.service.refresh();
    };
    const outcome = await world.service.start(idOf(1), world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      halted: 'off',
      slots: [
        { app: 'word', result: 'stopped' },
        { app: 'chrome', result: 'stopped' },
      ],
    });
  });

  it('are put back by one "put my windows back", whatever the number of programs that were placed', async () => {
    const world = arranged([
      listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 }),
      listed('2', 'chrome.exe', { x: 300, y: 200, width: 900, height: 700 }),
      listed('3', 'notepad.exe', { x: 500, y: 300, width: 500, height: 400 }),
    ]);
    await world.service.start(idOf(1), world.open, world.signal);
    expect(world.windows?.placer.placed).toHaveLength(2);
    const undone = await world.windows?.arranger.undo(world.signal);
    expect(undone).toEqual({
      ok: true,
      windows: [
        { app: 'chrome', result: 'restored' },
        { app: 'winword', result: 'restored' },
      ],
    });
    expect(world.windows?.arranger.hasUndo()).toBe(false);
  });
});

describe('the workspace that the windows on the screen make', () => {
  const screen = () => [
    listed('1', 'winword.exe', snapRect(FULL.work, 'left')),
    listed('2', 'chrome.exe', snapRect(FULL.work, 'right')),
    listed(
      '3',
      'notepad.exe',
      { x: 200, y: 200, width: 600, height: 400 },
      { title: 'Secret plan.docx' },
    ),
  ];

  function capturing(options: { found?: boolean } = {}) {
    const world = workspacesWorld({ windows: screen() });
    if (options.found !== false) {
      world.open.install('Word', 'winword', 0.8);
      world.open.install('Google Chrome', 'chrome', 0.8);
    }
    return world;
  }

  it('is saved under the name that was given, with an item for each program and the place of its window', async () => {
    const world = capturing();
    const outcome = await world.service.capture('Writing', world.open, world.signal);
    expect(outcome).toEqual({
      ok: true,
      workspace: {
        id: idOf(101),
        name: 'Writing',
        items: [
          { kind: 'app', app: 'Word', slot: 'left' },
          { kind: 'app', app: 'Google Chrome', slot: 'right' },
          { kind: 'app', app: 'notepad' },
        ],
      },
      replaced: false,
      left: 0,
      onDisk: true,
    });
    expect(world.store.file.workspaces).toHaveLength(1);
  });

  it('says whether the file has what was kept, and asks it only when something was kept', async () => {
    const world = capturing();
    world.store.onDisk = false;
    expect(await world.service.capture('Writing', world.open, world.signal)).toMatchObject({
      ok: true,
      onDisk: false,
    });
    // It is kept all the same, and the file was asked once.
    expect(world.service.list()).toHaveLength(1);
    expect(world.store.flushes).toBe(1);

    world.policy.readOnly = true;
    expect(await world.service.capture('Other', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'read-only',
    });
    world.policy.readOnly = false;
    if (world.windows !== undefined) world.windows.screen.windows = [];
    expect(await world.service.capture('Other', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
    expect(world.store.flushes).toBe(1);
  });

  it('keeps the name of the program when no installed app leads to it, and never a title', async () => {
    const world = capturing({ found: false });
    const outcome = await world.service.capture('Writing', world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      workspace: {
        items: [
          { kind: 'app', app: 'winword', slot: 'left' },
          { kind: 'app', app: 'chrome', slot: 'right' },
          { kind: 'app', app: 'notepad' },
        ],
      },
    });
    expect(JSON.stringify(world.store.file)).not.toContain('Secret');
    expect(JSON.stringify(world.store.file)).not.toContain('docx');
  });

  it('keeps the name of the program when the app that leads to it has a name that no workspace can hold', async () => {
    const world = capturing();
    world.open.programs.set('winword', [found(shortcut('Word: the 2021 edition', 'winword'), 0.8)]);
    const outcome = await world.service.capture('Writing', world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, workspace: { items: [{ app: 'winword' }, {}, {}] } });
  });

  it('keeps the name of the program when the name of the app would come to another app when it is started', async () => {
    const world = capturing();
    // "Word" is the name of an app that starts another program than the one that was seen.
    world.open.apps.set('word', [found(shortcut('Word Viewer', 'wordview'), 0.9)]);
    const outcome = await world.service.capture('Writing', world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      workspace: { items: [{ app: 'winword' }, { app: 'Google Chrome' }, { app: 'notepad' }] },
    });
  });

  it('keeps the name of the program when two apps start it and neither is clearly the one', async () => {
    const world = capturing();
    world.open.programs.set('chrome', [
      found(shortcut('Google Chrome', 'chrome'), 0.5),
      found(shortcut('Chrome Canary', 'chrome'), 0.5),
    ]);
    const outcome = await world.service.capture('Writing', world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      workspace: { items: [{ app: 'Word' }, { app: 'chrome' }, { app: 'notepad' }] },
    });
  });

  it('names a built-in app as its entry of the catalog does, and keeps the name of the program of a packaged app, which tells none', async () => {
    const explorer = builtinApps().find((one) => one.name === 'File Explorer');
    if (explorer === undefined) throw new Error('There is no File Explorer in the catalog.');
    const world = workspacesWorld({
      windows: [
        listed('1', 'explorer.exe', snapRect(FULL.work, 'left'), { title: 'Downloads' }),
        listed('2', 'windowsterminal.exe', snapRect(FULL.work, 'right')),
      ],
    });
    world.open.programs.set('explorer', [found(explorer, 0.98)]);
    world.open.apps.set('file explorer', [found(explorer, 1)]);
    const terminal: InstalledApp = {
      name: 'Windows Terminal',
      key: 'windows terminal',
      kind: 'uwp',
      target: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App',
    };
    world.open.programs.set('windowsterminal', [found(terminal, 0.98)]);
    world.open.apps.set('windows terminal', [found(terminal, 1)]);
    const outcome = await world.service.capture('Tools', world.open, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      workspace: {
        items: [
          { kind: 'app', app: 'File Explorer', slot: 'left' },
          { kind: 'app', app: 'windowsterminal', slot: 'right' },
        ],
      },
    });
  });

  it('is not saved over a name that is kept, unless that is asked', async () => {
    const world = capturing();
    world.service.save({ name: 'Writing', items: [{ kind: 'app', app: 'old' }] });
    expect(await world.service.capture(' writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'exists',
    });
    const [kept] = world.service.list();
    if (kept === undefined) throw new Error('Nothing was kept.');
    const outcome = await world.service.capture('Writing', world.open, world.signal, {
      replacing: kept,
    });
    expect(outcome).toMatchObject({ ok: true, replaced: true, workspace: { id: kept.id } });
    expect(world.service.list()).toHaveLength(1);
    expect(world.service.list()[0]?.items).toHaveLength(3);
  });

  it('replaces only the workspace that it was agreed to replace, as it was: one that was changed or deleted since, or while the programs were looked for, is left as it is', async () => {
    const excel: WorkspaceItem = { kind: 'app', app: 'excel' };
    const changes: Record<string, (world: ReturnType<typeof capturing>, kept: Workspace) => void> =
      {
        changed: (world, kept) => world.service.save({ ...kept, items: [excel] }),
        'deleted and made again': (world, kept) => {
          world.service.remove(kept.id);
          world.service.save({ name: kept.name, items: [excel] });
        },
        deleted: (world, kept) => world.service.remove(kept.id),
      };
    for (const [how, change] of Object.entries(changes)) {
      for (const when of ['before', 'during'] as const) {
        const world = capturing();
        const saved = world.service.save({ name: 'Writing', items: [chrome] });
        if (!saved.ok) throw new Error('Nothing was kept.');
        let release: () => void = () => undefined;
        world.open.findGate = new Promise<void>((resolve) => {
          release = resolve;
        });
        if (when === 'before') change(world, saved.workspace);
        const pending = world.service.capture('Writing', world.open, world.signal, {
          replacing: saved.workspace,
        });
        await new Promise((resolve) => setImmediate(resolve));
        if (when === 'during') change(world, saved.workspace);
        const held = world.service.list();
        release();
        expect(await pending, `${how} ${when}`).toEqual({ ok: false, reason: 'changed' });
        expect(world.service.list(), `${how} ${when}`).toEqual(held);
        // Nothing is looked at for one that is known to be changed already.
        if (when === 'before') expect(world.open.programQueries).toEqual([]);
      }
    }
  });

  it('replaces the workspace when only another one changed meanwhile, and says that the file cannot be used when it cannot be read any more', async () => {
    const world = capturing();
    const saved = world.service.save({ name: 'Writing', items: [chrome] });
    if (!saved.ok) throw new Error('Nothing was kept.');
    let release: () => void = () => undefined;
    const gated = (): void => {
      world.open.findGate = new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    gated();
    const pending = world.service.capture('Writing', world.open, world.signal, {
      replacing: saved.workspace,
    });
    await new Promise((resolve) => setImmediate(resolve));
    world.service.save({ name: 'Reading', items: [word] });
    release();
    expect(await pending).toMatchObject({ ok: true, replaced: true });

    gated();
    const locked = world.service.capture('Writing', world.open, world.signal, {
      replacing: world.service.find('writing') ?? saved.workspace,
    });
    await new Promise((resolve) => setImmediate(resolve));
    world.store.locked = true;
    release();
    expect(await locked).toEqual({ ok: false, reason: 'locked' });
  });

  it('is refused while the switch is off or read-only mode is on, and when the windows cannot be looked at, or there are none', async () => {
    const world = capturing();
    world.policy.enabled = false;
    expect(await world.service.capture('Writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'off',
    });
    world.policy.enabled = true;
    world.policy.readOnly = true;
    expect(await world.service.capture('Writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'read-only',
    });
    world.policy.readOnly = false;
    if (world.windows !== undefined) world.windows.screen.windows = null;
    expect(await world.service.capture('Writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'cannot-look',
    });
    if (world.windows !== undefined) world.windows.screen.windows = [];
    expect(await world.service.capture('Writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
    expect(world.store.writes).toBe(0);
  });

  it('is refused for a name that is none or that cannot be said, and when the arranging of windows is not there', async () => {
    const world = capturing();
    for (const name of ['   ', 'Work (client A)', 'New']) {
      expect(await world.service.capture(name, world.open, world.signal), name).toMatchObject({
        ok: false,
        reason: 'invalid',
      });
    }
    expect(world.store.writes).toBe(0);
    const without = workspacesWorld();
    expect(await without.service.capture('Writing', without.open, without.signal)).toEqual({
      ok: false,
      reason: 'windows-off',
    });
  });

  it('is not saved when read-only mode is turned on while the windows are being looked at, or the file cannot be written', async () => {
    const world = capturing();
    let release: () => void = () => undefined;
    if (world.windows !== undefined) {
      world.windows.probe.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    const pending = world.service.capture('Writing', world.open, world.signal);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.readOnly = true;
    release();
    expect(await pending).toEqual({ ok: false, reason: 'read-only' });
    expect(world.store.writes).toBe(0);

    world.policy.readOnly = false;
    if (world.windows !== undefined) world.windows.probe.gate = null;
    world.store.locked = true;
    expect(await world.service.capture('Writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'locked',
    });
  });

  it('is not kept when a private session begins, or read-only mode is turned on, while the apps that the programs belong to are looked for', async () => {
    const cases = [
      {
        reason: 'private',
        turn: (world: ReturnType<typeof capturing>) => {
          world.privateSession.on = true;
        },
      },
      {
        reason: 'read-only',
        turn: (world: ReturnType<typeof capturing>) => {
          world.policy.readOnly = true;
        },
      },
    ] as const;
    for (const { reason, turn } of cases) {
      const world = capturing();
      let release: () => void = () => undefined;
      world.open.findGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = world.service.capture('Writing', world.open, world.signal);
      await new Promise((resolve) => setImmediate(resolve));
      turn(world);
      release();
      expect(await pending, reason).toEqual({ ok: false, reason });
      expect(world.store.writes, reason).toBe(0);
    }
  });

  it('has at most eight items, the ones on top, and says how many programs did not fit', async () => {
    const many = Array.from({ length: 12 }, (_unused, index) =>
      listed(String(index + 1), `app${String(index)}.exe`),
    );
    const world = workspacesWorld({ windows: many });
    const outcome = await world.service.capture('Everything open', world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, left: 4 });
    expect(outcome.ok ? outcome.workspace.items.length : 0).toBe(8);
  });

  it('says that there is no window to keep when every program on the screen has a name that no workspace may hold, and not that the name is wrong', async () => {
    const world = workspacesWorld({
      windows: [listed('1', 'odd:name.exe'), listed('2', 'star*name.exe')],
    });
    expect(await world.service.capture('Writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
    expect(world.store.writes).toBe(0);
  });

  it('says that no program was left out when all of them fit', async () => {
    const world = capturing();
    expect(await world.service.capture('Writing', world.open, world.signal)).toMatchObject({
      ok: true,
      left: 0,
    });
  });

  it('keeps the one program that is open as a workspace of its own', async () => {
    const world = workspacesWorld({ windows: [listed('1', 'Notepad.exe')] });
    const outcome = await world.service.capture('Writing', world.open, world.signal);
    expect(outcome).toMatchObject({ ok: true, left: 0 });
    expect(outcome.ok ? outcome.workspace.items : []).toEqual([{ kind: 'app', app: 'notepad' }]);
  });

  it('is refused while a private session is on: which programs are open is a record of what was done, and a private session keeps none', async () => {
    const world = capturing();
    world.privateSession.on = true;
    expect(await world.service.capture('Writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'private',
    });
    expect(world.windows?.placer.readCalls).toBe(0);
    expect(world.store.writes).toBe(0);
  });

  it('is not kept when a private session begins while the windows are being looked at, even when it ends before the look is over', async () => {
    for (const ends of [false, true]) {
      const world = capturing();
      let release: () => void = () => undefined;
      if (world.windows !== undefined) {
        world.windows.probe.gate = new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      const pending = world.service.capture('Writing', world.open, world.signal);
      await new Promise((resolve) => setImmediate(resolve));
      world.privateSession.on = true;
      world.service.refresh();
      if (ends) {
        world.privateSession.on = false;
        world.service.endPrivateSession();
      }
      release();
      expect(await pending, ends ? 'a session that ended' : 'a session that goes on').toEqual({
        ok: false,
        reason: 'private',
      });
      expect(world.store.writes).toBe(0);
    }
  });

  it('is not kept when the switch is turned off and on again while the windows are being looked at', async () => {
    const world = capturing();
    let release: () => void = () => undefined;
    if (world.windows !== undefined) {
      world.windows.probe.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    const pending = world.service.capture('Writing', world.open, world.signal);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.enabled = false;
    world.service.refresh();
    world.policy.enabled = true;
    release();
    expect(await pending).toEqual({ ok: false, reason: 'stopped' });
    expect(world.store.writes).toBe(0);
  });

  it('is refused, and says that it is the arranging of windows that is off, when the windows cannot be looked at for that', async () => {
    const world = capturing();
    if (world.windows !== undefined) world.windows.policy.enabled = false;
    expect(await world.service.capture('Writing', world.open, world.signal)).toEqual({
      ok: false,
      reason: 'windows-off',
    });
    expect(world.store.writes).toBe(0);
  });

  it('has a store that is only touched once, when the capture is made', async () => {
    const world = capturing();
    await world.service.capture('Writing', world.open, world.signal);
    expect(world.store.writes).toBe(1);
  });
});

describe('the stretch of time that a question belongs to', () => {
  it('moves on when the switch or the mode forbids workspaces, and when a private session begins or ends, and stands still otherwise', () => {
    const world = workspacesWorld();
    const start = world.service.session();
    world.service.refresh();
    expect(world.service.session()).toBe(start);
    world.policy.enabled = false;
    world.service.refresh();
    const afterSwitch = world.service.session();
    expect(afterSwitch).toBeGreaterThan(start);
    world.policy.enabled = true;
    world.policy.readOnly = true;
    world.service.refresh();
    const afterMode = world.service.session();
    expect(afterMode).toBeGreaterThan(afterSwitch);
    world.policy.readOnly = false;
    world.privateSession.on = true;
    const afterBegin = world.service.session();
    expect(afterBegin).toBeGreaterThan(afterMode);
    world.privateSession.on = false;
    expect(world.service.session()).toBeGreaterThan(afterBegin);
  });

  it('moves on when a session is told to have ended, though nobody looked while it was on', () => {
    const world = workspacesWorld();
    const before = world.service.session();
    world.privateSession.on = true;
    world.privateSession.on = false;
    world.service.endPrivateSession();
    expect(world.service.session()).toBeGreaterThan(before);
  });
});

describe('what a change of the list says of the disk', () => {
  it('is told by the store: what was written is on the disk, or it is not yet', async () => {
    const world = workspacesWorld();
    world.service.save({ name: 'Writing', items: [word] });
    expect(await world.service.flush()).toBe(true);
    world.store.onDisk = false;
    expect(await world.service.flush()).toBe(false);
    expect(world.store.flushes).toBe(2);
  });
});
