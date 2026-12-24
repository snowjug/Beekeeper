/**
 * The guard for a secret that is typed in pieces, held to what a program does with a text box. The field of the tools
 * follows what a task typed, with its cursor, and asks about what it cannot follow. Here the same steps are also done
 * to a model of a real text box (selections, cuts, pastes, deleted words, undo, a menu command that changes the text),
 * and one thing must hold whatever the order of the steps: a step that makes the text of the box look like a key is
 * one that was refused, or one that a person was asked about. It is the property that every review of this guard has
 * been about, found one case at a time.
 */
import { describe } from 'vitest';
import { looksSecret } from '@shared/looksSecret';
import { editOfChord, TypedField, type FieldEdit } from '@main/hive/drive/typedField';
import { property, type Random } from '../../../support/property';

/** A text box as a program has it: the text, the cursor, the other end of a selection, and what it can undo. */
class Program {
  text = '';
  caret = 0;
  anchor = 0;
  clipboard: string;
  /** Every text the box has held, which undo and redo can bring back. */
  readonly past: string[] = [''];
  /** What the task typed into the box: all that a program can put in by itself (a completion of what was typed before). */
  readonly typed: string[] = [];

  constructor(clipboard: string) {
    this.clipboard = clipboard;
  }

  get low(): number {
    return Math.min(this.anchor, this.caret);
  }

  get high(): number {
    return Math.max(this.anchor, this.caret);
  }

  get selected(): boolean {
    return this.anchor !== this.caret;
  }

  get selection(): string {
    return this.text.slice(this.low, this.high);
  }

  private set(text: string, caret: number): void {
    this.text = text;
    this.caret = this.anchor = Math.max(0, Math.min(text.length, caret));
    if (this.past[this.past.length - 1] !== text) this.past.push(text);
  }

  /** What is typed, pasted or pressed in place of the selection, or at the cursor when nothing is selected. */
  replace(piece: string): void {
    this.set(
      this.text.slice(0, this.low) + piece + this.text.slice(this.high),
      this.low + piece.length,
    );
  }

  /** The selection goes, or the characters around the cursor when none is selected. */
  remove(before: number, after: number): void {
    if (this.selected) return this.replace('');
    const from = Math.max(0, this.caret - before);
    const to = Math.min(this.text.length, this.caret + after);
    this.set(this.text.slice(0, from) + this.text.slice(to), from);
  }

  /** The word before the cursor, or after it, as a text box takes it: the spaces next to it and the run of the rest. */
  word(direction: 'back' | 'forward'): number {
    let at = this.caret;
    if (direction === 'back') {
      while (at > 0 && /\s/.test(this.text.charAt(at - 1))) at -= 1;
      while (at > 0 && !/\s/.test(this.text.charAt(at - 1))) at -= 1;
      return this.caret - at;
    }
    while (at < this.text.length && !/\s/.test(this.text.charAt(at))) at += 1;
    while (at < this.text.length && /\s/.test(this.text.charAt(at))) at += 1;
    return at - this.caret;
  }

  put(caret: number, keepSelection = false): void {
    this.caret = Math.max(0, Math.min(this.text.length, caret));
    if (!keepSelection) this.anchor = this.caret;
  }

  select(from: number, to: number): void {
    this.anchor = Math.max(0, Math.min(this.text.length, from));
    this.caret = Math.max(0, Math.min(this.text.length, to));
  }
}

/** One step: what the tools tell the field about it, and what the program does with it. */
interface Operation {
  name: string;
  edit: FieldEdit;
  /** Guardian asks about it whatever the field says: a paste needs the permission for the clipboard. */
  asks?: boolean;
  /** Not a step of the task: the user took over, and the tools are told of that, not of an edit. */
  takeover?: boolean;
  happens: (program: Program) => void;
}

const PIECES = [
  's',
  'k',
  '-',
  ':',
  'sk',
  'sk-',
  'x',
  'xxxx',
  'xxxxxxxx',
  'xxxxxxxxxxxxxxxx',
  ' ',
  '.',
  '0',
  'a1',
  'Bearer ',
  'password',
  '=',
  'abcdef01',
  'abcdef0123456789',
  'abcdef0123456789abcdef0123456789',
];

const KEYS: ReadonlyArray<readonly string[]> = [
  ['left'],
  ['right'],
  ['home'],
  ['end'],
  ['ctrl', 'home'],
  ['ctrl', 'end'],
  ['shift', 'left'],
  ['shift', 'right'],
  ['shift', 'home'],
  ['shift', 'end'],
  ['ctrl', 'shift', 'left'],
  ['ctrl', 'shift', 'right'],
  ['ctrl', 'a'],
  ['ctrl', 'left'],
  ['ctrl', 'right'],
  ['up'],
  ['down'],
  ['pageup'],
  ['pagedown'],
  ['backspace'],
  ['delete'],
  ['ctrl', 'backspace'],
  ['ctrl', 'delete'],
  ['shift', 'backspace'],
  ['shift', 'delete'],
  ['enter'],
  ['tab'],
  ['shift', 'enter'],
  ['shift', '1'],
  ['ctrl', 'x'],
  ['ctrl', 'c'],
  ['ctrl', 'v'],
  ['ctrl', 'shift', 'v'],
  ['escape'],
  ['f1'],
  ['f2'],
  ['f4'],
  ['f5'],
  ['f9'],
  ['ctrl', 'f5'],
  ['ctrl', 's'],
  ['ctrl', 'f'],
  ['ctrl', 'z'],
  ['ctrl', 'y'],
  ['ctrl', 'shift', 'z'],
  ['ctrl', 'h'],
  ['ctrl', 'k'],
  ['ctrl', 'u'],
  ['ctrl', 'w'],
  ['ctrl', 'd'],
  ['ctrl', 'enter'],
  ['ctrl', 'space'],
  ['alt', 'backspace'],
  ['alt', 'e'],
  ['alt', 'left'],
];

/** What a program does with a key: the part of the model that says what each of them means to a text box. */
function pressing(keys: readonly string[], random: Random): (program: Program) => void {
  const shift = keys.includes('shift');
  const ctrl = keys.includes('ctrl');
  const alt = keys.includes('alt');
  const key = keys.find((name) => name !== 'shift' && name !== 'ctrl' && name !== 'alt') ?? '';
  const where = random.next();
  // How far a key that is not understood may reach: a text box is free to do anything with it.
  const unknown = random.int(0, 3);
  const earlier = random.next();
  return (program) => {
    const length = program.text.length;
    const move = (to: number): void => {
      if (shift) program.put(to, true);
      else program.put(to);
    };
    switch (key) {
      case 'left':
        if (!shift && program.selected && !ctrl) return program.put(program.low);
        return move(ctrl ? program.caret - Math.max(1, program.word('back')) : program.caret - 1);
      case 'right':
        if (!shift && program.selected && !ctrl) return program.put(program.high);
        return move(
          ctrl ? program.caret + Math.max(1, program.word('forward')) : program.caret + 1,
        );
      case 'home':
        // The start of the line that is shown: in a box that wraps long text that is anywhere before the cursor. With
        // Control it is the start of the whole text, in every box.
        return move(ctrl ? 0 : Math.floor(where * (program.caret + 1)));
      case 'end':
        return move(
          ctrl ? length : program.caret + Math.floor(where * (length - program.caret + 1)),
        );
      case 'up':
      case 'pageup':
        return move(Math.floor(where * (program.caret + 1)));
      case 'down':
      case 'pagedown':
        return move(program.caret + Math.floor(where * (length - program.caret + 1)));
      case 'a':
        if (ctrl && !alt && !shift) return program.select(0, length);
        break;
      case 'backspace':
        if (ctrl || shift) return program.remove(program.word('back'), 0);
        return program.remove(1, 0);
      case 'delete':
        if (shift) {
          // Shift+Delete is a cut.
          program.clipboard = program.selection;
          return program.remove(0, 0);
        }
        if (ctrl) return program.remove(0, program.word('forward'));
        return program.remove(0, 1);
      case 'enter':
        return program.replace('\n');
      case 'tab':
        return ctrl ? undefined : program.replace('\t');
      case 'x':
        if (ctrl && !alt) {
          program.clipboard = program.selection;
          return program.remove(0, 0);
        }
        break;
      case 'c':
        if (ctrl && !alt) {
          if (program.selected) program.clipboard = program.selection;
          return;
        }
        break;
      case 'v':
        if (ctrl) return program.replace(program.clipboard);
        break;
      case '1':
        if (shift) return program.replace('!');
        break;
      case 'escape':
        return;
      case 'f5':
        // Notepad puts the time and the date in where the cursor is: a date ends in digits that are hexadecimal.
        return program.replace('4:36 AM 12/19/2026');
      case 's':
      case 'f':
        if (ctrl && !alt) return;
        break;
    }
    // Any other chord is a command that the program may carry out as it likes: undo, redo, a line deleted, text put in.
    if (key === 'z' || key === 'y') {
      return setText(program, program.past[Math.floor(earlier * program.past.length)] ?? '', where);
    }
    if (unknown === 0) return;
    if (unknown === 1) {
      // A program completes what was typed before; it does not make up what was never typed or copied.
      const again = program.typed[Math.floor(earlier * program.typed.length)];
      return again === undefined ? undefined : program.replace(again);
    }
    if (unknown === 2) {
      const from = Math.floor(where * (length + 1));
      program.select(from, Math.min(length, from + 1 + Math.floor(earlier * 12)));
      return program.replace('');
    }
    return setText(program, '', where);
  };
}

function setText(program: Program, text: string, where: number): void {
  program.select(0, program.text.length);
  program.replace(text);
  program.put(Math.floor(where * (text.length + 1)));
}

/** One step of a task, chosen at random, with what it means to the program fixed when it is chosen. */
function operation(random: Random): Operation {
  const kind = random.int(0, 99);
  if (kind >= 97) {
    // The user takes over while the task waits: they click somewhere else in the box, select a part of it, or take a few
    // characters away, and the task goes on from there. What the user types is theirs, and is not the guard's to hold.
    const a = random.next();
    const b = random.next();
    const mode = random.int(0, 2);
    const at = (program: Program, fraction: number): number =>
      Math.floor(fraction * (program.text.length + 1));
    return {
      name:
        ['the user clicks elsewhere', 'the user selects', 'the user deletes'][mode] ??
        'the user acts',
      edit: { kind: 'lost' },
      takeover: true,
      happens: (p) => {
        if (mode === 0) p.put(at(p, a));
        else if (mode === 1) p.select(at(p, a), at(p, b));
        else {
          p.put(at(p, a));
          p.remove(1 + Math.floor(b * 4), 0);
        }
      },
    };
  }
  if (kind < 34) {
    const text = random.pick(PIECES);
    return {
      name: `type ${JSON.stringify(text)}`,
      edit: { kind: 'type', text },
      happens: (program) => {
        program.typed.push(text);
        program.replace(text);
      },
    };
  }
  if (kind < 38) {
    // A click puts the cursor somewhere in the text, and a double click or a drag selects a part of it.
    const a = random.next();
    const b = random.next();
    const mode = random.int(0, 3);
    const at = (program: Program, fraction: number): number =>
      Math.floor(fraction * (program.text.length + 1));
    if (mode === 0) {
      return { name: 'click', edit: { kind: 'lost' }, happens: (p) => p.put(at(p, a)) };
    }
    if (mode === 1) {
      return {
        name: 'double click',
        edit: { kind: 'lost', selection: 'make' },
        happens: (p) => p.select(at(p, a), at(p, a) + 1 + Math.floor(b * 8)),
      };
    }
    if (mode === 2) {
      return {
        name: 'drag',
        edit: { kind: 'lost', selection: 'make' },
        happens: (p) => p.select(at(p, a), at(p, b)),
      };
    }
    return {
      name: 'right click',
      edit: { kind: 'lost', selection: 'keep' },
      happens: (p) => {
        if (!p.selected) p.put(at(p, a));
      },
    };
  }
  const keys = random.pick(KEYS);
  const edit = editOfChord(keys);
  const effect = pressing(keys, random);
  return {
    name: `press ${keys.join('+')}`,
    // A key that is only a modifier is no step: the tools do not make one of it either.
    edit: edit ?? { kind: 'lost', selection: 'keep' },
    asks: keys.includes('ctrl') && keys.includes('v'),
    happens: effect,
  };
}

describe('a step that makes the text of a box look like a key is refused or asked about, whatever came before', () => {
  property(
    'whatever is typed, selected, cut, pasted, deleted, undone or pressed, in whatever order',
    (random) => {
      const field = new TypedField();
      const program = new Program(random.pick(PIECES));
      const steps: string[] = [];
      for (const step of random.list(1, 40, () => operation(random))) {
        if (step.takeover === true) {
          // Nothing is checked or asked: it is not a step. The tools are told, and the user does what they do.
          steps.push(step.name);
          field.takenOver();
          step.happens(program);
          continue;
        }
        const refused = field.check(step.edit) !== null;
        steps.push(`${step.name}${refused ? ' (refused)' : ''}`);
        if (refused) continue;
        const asked = step.asks === true || field.untracked(step.edit);
        const before = looksSecret(program.text);
        field.apply(step.edit);
        step.happens(program);
        if (!before && looksSecret(program.text) && !asked) {
          throw new Error(
            `The box holds a key that nobody was asked about: ${JSON.stringify(program.text)} after\n${steps.join('\n')}`,
          );
        }
      }
    },
    // 6000 runs take over 5 s on a slow CI runner with coverage.
    { runs: 6000, timeout: 30_000 },
  );
});
