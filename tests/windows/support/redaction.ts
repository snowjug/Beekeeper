/**
 * What the real reading of the throw-away form must say of its boxes that hold a secret. The helper lists such a box by its kind
 * and its place alone (no name, no id, no state, none of its words), so the box is not found by what it is called but by where it
 * lies: the form has two boxes that give no name, the password box above the PIN box. Kept apart from the checks so that the
 * unit tests can hold it to what the script says of a form of that shape without Windows.
 */
import { asRead } from '@shared/guardian/text';
import type { UiControl, UiWindow } from '@shared/hive/ui';
import { FIXTURE } from './throwawayWindow';

/** The boxes that give no name, the one that lies highest first. */
export function unnamedBoxes(ui: UiWindow): UiControl[] {
  return ui.controls
    .filter((control) => control.kind === 'edit box' && control.name === '')
    .sort((left, right) => left.rect.y - right.rect.y);
}

/**
 * What is wrong with what was read of one of the secret boxes of the form, in words, or nothing: it is the one of the two unnamed
 * boxes that lies where the form puts it, it has no id and no state, and neither what it holds, nor its name, nor anything that is
 * called by its name is in what was read.
 */
export function problemsOfSecretBox(ui: UiWindow, which: 'password' | 'pin'): string[] {
  const secret = FIXTURE[which];
  const problems: string[] = [];
  const boxes = unnamedBoxes(ui);
  if (boxes.length !== 2) {
    problems.push(
      `Two boxes of the form must give no name (the password box, and the PIN box under it), and ${String(boxes.length)} do.`,
    );
  }
  const box = boxes[which === 'password' ? 0 : 1];
  if (box === undefined) {
    problems.push(`The ${which} box is not among the controls that give no name.`);
  } else {
    if (box.id !== '') problems.push(`The ${which} box was listed with an id: "${box.id}".`);
    if (box.state !== '')
      problems.push(`The ${which} box was listed with a state: "${box.state}".`);
  }
  const everything = JSON.stringify(ui);
  if (everything.includes(secret.text)) problems.push(`What the ${which} box holds was told.`);
  // The reader gives a name as a person reads it, with what cannot be seen taken out: the name of the PIN box is told by that too.
  const called = asRead(secret.name);
  if (
    everything.includes(secret.name) ||
    ui.controls.some((control) => asRead(control.name) === called)
  ) {
    problems.push(`The name of the ${which} box was told.`);
  }
  if (ui.texts.some((text) => asRead(text.control) === called)) {
    problems.push(`Words were given for a box that is called like the ${which} box.`);
  }
  return problems;
}
