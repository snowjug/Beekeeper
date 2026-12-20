/**
 * What the reading of the throw-away form says of its boxes that hold a secret, and the check of it that `npm run verify:windows`
 * makes on Windows (`tests/windows/support/redaction.ts`). The helper lists such a box by its kind and its place alone, with no
 * name, so the check cannot look for the box by its name (as it once did, and failed on every PC): it finds the two boxes that give
 * no name, by where they lie. The form is here a tree of stand-ins for UI Automation of the shape of the real one, read by the
 * real script in PowerShell 7 and by the real reader, so that the check is held to what the script says. Skipped where there is
 * no PowerShell 7.
 */
import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { asRead } from '@shared/guardian/text';
import type { UiControl, UiWindow } from '@shared/hive/ui';
import { createWindowReader } from '@main/hive/ui/reader';
import { problemsOfSecretBox, unnamedBoxes } from '../../../windows/support/redaction';
import { FIXTURE } from '../../../windows/support/throwawayWindow';
import {
  pwsh7Path,
  runUiTreeCases,
  unixPrivateEnv,
  type WalkCase,
  type WalkRect,
} from '../../support/uiTreeDriver';
import { createFakeLogger } from '../commands/helpers';

const at = (y: number, width = 300): WalkRect => ({ x: 20, y, width, height: 20 });

/** The form of the checks, as UI Automation gives it: a button, a plain box, a password box, a box called PIN with a hidden character, a long box. */
const FORM: WalkCase = {
  key: 'the throw-away form',
  nodes: [
    { id: 'Press', parent: 'root', kind: 'Button', name: FIXTURE.button.name, rect: at(20, 120) },
    {
      id: 'Plain',
      parent: 'root',
      kind: 'Edit',
      name: FIXTURE.plainBox.name,
      ranges: [FIXTURE.plainBox.text],
      rect: at(70),
    },
    {
      id: 'Password',
      parent: 'root',
      kind: 'Edit',
      name: FIXTURE.password.name,
      password: true,
      value: FIXTURE.password.text,
      rect: at(110),
    },
    {
      id: 'Pin',
      parent: 'root',
      kind: 'Edit',
      name: FIXTURE.pin.name,
      value: FIXTURE.pin.text,
      rect: at(150),
    },
    {
      id: 'Long',
      parent: 'root',
      kind: 'Edit',
      name: FIXTURE.longBox.name,
      value: `${FIXTURE.longBox.start}${FIXTURE.longBox.filler.repeat(FIXTURE.longBox.fillerCount)}${FIXTURE.longBox.end}`,
      rect: at(190, 140),
    },
  ],
  facts: {},
};

describe.skipIf(!existsSync(pwsh7Path()))(
  'the check of the secret boxes of the throw-away form',
  () => {
    let said: string | null = null;

    beforeAll(() => {
      said =
        runUiTreeCases({
          executable: pwsh7Path(),
          flags: ['-NoProfile', '-NonInteractive'],
          env: unixPrivateEnv,
          walk: [FORM],
        }).walk[FORM.key]?.reply ?? null;
    }, 120_000);

    /** What the app makes of what the script said of the form. */
    async function read(): Promise<UiWindow> {
      if (said === null) throw new Error('The script made no reply.');
      const reply: unknown = JSON.parse(said);
      const reader = createWindowReader({
        run: () => Promise.resolve(reply),
        logger: createFakeLogger(),
      });
      return reader.read(
        { id: '1234', pid: 5678, bounds: { x: 0, y: 0, width: 800, height: 600 } },
        new AbortController().signal,
      );
    }

    /** The same, with one of the controls changed. */
    async function changed(index: number, change: Partial<UiControl>): Promise<UiWindow> {
      const ui = await read();
      const control = ui.controls[index];
      if (control === undefined) throw new Error(`The read has no control ${String(index)}.`);
      ui.controls[index] = { ...control, ...change };
      return ui;
    }

    it('lists the password box and the PIN box by their kind and their place alone, so that the two boxes that give no name are those, the one that lies higher first', async () => {
      const ui = await read();
      expect(unnamedBoxes(ui).map((box) => box.rect.y)).toEqual([110, 150]);
      for (const box of unnamedBoxes(ui)) {
        expect(box).toMatchObject({ kind: 'edit box', name: '', id: '', state: '' });
      }
    });

    it('does not list them by their names: what the check used to look for is not there', async () => {
      const ui = await read();
      expect(ui.controls.some((control) => control.name === FIXTURE.password.name)).toBe(false);
      expect(ui.controls.some((control) => control.name === asRead(FIXTURE.pin.name))).toBe(false);
      // The boxes that are not secret are listed by their names.
      expect(ui.controls.some((control) => control.name === FIXTURE.plainBox.name)).toBe(true);
      expect(ui.controls.some((control) => control.name === FIXTURE.longBox.name)).toBe(true);
    });

    it('finds nothing to complain of in what the script says of the form', async () => {
      const ui = await read();
      expect(problemsOfSecretBox(ui, 'password')).toEqual([]);
      expect(problemsOfSecretBox(ui, 'pin')).toEqual([]);
    });

    it('finds the boxes by where they lie, wherever they come in the list, and counts no control that is not an edit box', async () => {
      const ui = await read();
      ui.controls.reverse();
      ui.controls.push({
        id: '',
        name: '',
        kind: 'button',
        rect: { x: 20, y: 300, width: 100, height: 20 },
        enabled: true,
        focused: false,
        state: '',
      });
      expect(unnamedBoxes(ui).map((box) => box.rect.y)).toEqual([110, 150]);
      expect(problemsOfSecretBox(ui, 'password')).toEqual([]);
      expect(problemsOfSecretBox(ui, 'pin')).toEqual([]);
    });

    describe('complains', () => {
      const named = (name: string) => ({ name });

      it('when the password box is listed by its name, and says that two boxes must give none', async () => {
        const ui = await changed(
          (await read()).controls.findIndex((control) => control.rect.y === 110),
          named(FIXTURE.password.name),
        );
        const problems = problemsOfSecretBox(ui, 'password');
        expect(problems).toContain(
          'Two boxes of the form must give no name (the password box, and the PIN box under it), and 1 do.',
        );
        expect(problems).toContain('The name of the password box was told.');
      });

      it.each([
        ['an id', { id: '42.1' }, 'The pin box was listed with an id: "42.1".'],
        ['a state', { state: 'on' as const }, 'The pin box was listed with a state: "on".'],
      ])('when the PIN box is listed with %s', async (_what, change, problem) => {
        const index = (await read()).controls.findIndex((control) => control.rect.y === 150);
        expect(problemsOfSecretBox(await changed(index, change), 'pin')).toEqual([problem]);
      });

      it('when what a box holds is in what was read, or words are given for a box that is called like it', async () => {
        const ui = await read();
        ui.texts.push({
          control: FIXTURE.pin.name,
          text: FIXTURE.pin.text,
          rect: { x: 20, y: 150, width: 300, height: 20 },
        });
        expect(problemsOfSecretBox(ui, 'pin')).toEqual(
          expect.arrayContaining([
            'What the pin box holds was told.',
            'The name of the pin box was told.',
            'Words were given for a box that is called like the pin box.',
          ]),
        );
        expect(problemsOfSecretBox(ui, 'password')).toEqual([]);
      });

      it('when the PIN box is told by its name as a person reads it, which is not the name that was written (a character that cannot be seen is taken out by the reader)', async () => {
        expect(asRead(FIXTURE.pin.name)).not.toBe(FIXTURE.pin.name);
        const index = (await read()).controls.findIndex((control) => control.rect.y === 150);
        const named = await changed(index, { name: asRead(FIXTURE.pin.name) });
        expect(problemsOfSecretBox(named, 'pin')).toContain('The name of the pin box was told.');
        const words = await read();
        words.texts.push({
          control: asRead(FIXTURE.pin.name),
          text: 'anything at all',
          rect: { x: 20, y: 150, width: 300, height: 20 },
        });
        expect(problemsOfSecretBox(words, 'pin')).toEqual([
          'Words were given for a box that is called like the pin box.',
        ]);
      });

      it('when a third box gives no name, or the box is not among them', async () => {
        const ui = await read();
        ui.controls.push({
          id: '',
          name: '',
          kind: 'edit box',
          rect: { x: 20, y: 300, width: 300, height: 20 },
          enabled: true,
          focused: false,
          state: '',
        });
        expect(problemsOfSecretBox(ui, 'password')).toContain(
          'Two boxes of the form must give no name (the password box, and the PIN box under it), and 3 do.',
        );
        const none: UiWindow = { ...ui, controls: [] };
        expect(problemsOfSecretBox(none, 'pin')).toContain(
          'The pin box is not among the controls that give no name.',
        );
      });
    });
  },
);
