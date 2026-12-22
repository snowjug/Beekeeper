import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What the tests of the design tokens read: the stylesheet of the tokens as it is on the disk. */
const read = (name: string): string =>
  readFileSync(join(process.cwd(), 'src/renderer/styles', name), 'utf8');

const SOURCES = join(process.cwd(), 'src/renderer');

/** Every source file of the interface that paints with classes, with the text of each. */
export function interfaceFiles(): Array<{ path: string; text: string }> {
  return (readdirSync(SOURCES, { recursive: true }) as string[])
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => ({ path: name, text: readFileSync(join(SOURCES, name), 'utf8') }));
}

export const TOKENS = read('tokens.css');
export const INDEX = read('index.css');

/** The custom properties that a block of the tokens sets, by name. */
function declarations(selector: string): Map<string, string> {
  const start = TOKENS.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`The tokens have no block for ${selector}.`);
  const body = TOKENS.slice(start, TOKENS.indexOf('\n}', start));
  const found = new Map<string, string>();
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    found.set(match[1] ?? '', (match[2] ?? '').trim());
  }
  return found;
}

export const ROOT = declarations(':root');
export const DARK = declarations(":root,\n[data-theme='dark']");
export const LIGHT = declarations("[data-theme='light']");

/** A colour of a theme as a hex, through the `var()` that names another property of the root. */
export function colourOf(theme: Map<string, string>, name: string): string {
  let value = theme.get(name) ?? ROOT.get(name) ?? '';
  while (value.startsWith('var(')) {
    const next = value.slice(4, -1);
    value = theme.get(next) ?? ROOT.get(next) ?? '';
  }
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is not a hex colour: ${value}`);
  return value;
}

/** A colour of a theme that is written as `rgba(r, g, b, a)`, as a hex and an alpha. */
export function overlayOf(
  theme: Map<string, string>,
  name: string,
): { colour: string; alpha: number } {
  const value = theme.get(name) ?? ROOT.get(name) ?? '';
  const found = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value);
  if (found === null) throw new Error(`${name} is not an rgba colour: ${value}`);
  const [red = 0, green = 0, blue = 0] = [found[1], found[2], found[3]].map(Number);
  const colour = `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
  return { colour, alpha: Number(found[4]) };
}
