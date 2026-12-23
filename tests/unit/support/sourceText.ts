/**
 * What a test that reads source text needs to know of a call: where its brackets close, what its code is without the text of
 * its strings, and its arguments or the properties of its object, cut at the commas that are its own. A checker that reads
 * source is tested on sample code first, so that a pass on the real tree means something.
 */

const PAIRS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

/** The index after the bracket that ends what begins at `open`, or the end of the text. */
export function closing(text: string, open: number): number {
  const stack: string[] = [];
  let at = open;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === "'" || char === '"') {
      at = endOfString(text, at, char);
      continue;
    }
    if (char === '`') {
      at = endOfTemplate(text, at);
      continue;
    }
    const wanted = PAIRS[char];
    if (wanted !== undefined) stack.push(wanted);
    else if (stack.length > 0 && char === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return at + 1;
    }
    at += 1;
  }
  return text.length;
}

function endOfString(text: string, start: number, quote: string): number {
  let at = start + 1;
  while (at < text.length && text.charAt(at) !== quote) at += text.charAt(at) === '\\' ? 2 : 1;
  return at + 1;
}

/** Past the template literal that begins at `start`: its substitutions may hold strings and templates of their own. */
function endOfTemplate(text: string, start: number): number {
  let at = start + 1;
  while (at < text.length && text.charAt(at) !== '`') {
    if (text.charAt(at) === '\\') at += 2;
    else if (text.startsWith('${', at)) at = closing(text, at + 1);
    else at += 1;
  }
  return at + 1;
}

/** The code of a call, without the text of its string literals: what stays is what is computed. */
export function codeOf(text: string): string {
  let out = '';
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === "'" || char === '"') {
      at = endOfString(text, at, char);
      out += '""';
    } else if (char === '`') {
      const end = endOfTemplate(text, at);
      const literal = text.slice(at, end);
      // The substitutions of a template are code, and are looked at as such.
      for (let inside = 1; inside < literal.length; inside += 1) {
        if (literal.startsWith('${', inside)) {
          const stop = closing(literal, inside + 1);
          out += ` ${codeOf(literal.slice(inside + 2, stop - 1))} `;
          inside = stop - 1;
        } else if (literal.charAt(inside) === '\\') {
          inside += 1;
        }
      }
      out += '""';
      at = end;
    } else {
      out += char;
      at += 1;
    }
  }
  return out;
}

/** The code without the calls of `names`: what they say of what they are given is of a kind that the checker accepts. */
export function withoutCalls(code: string, names: readonly string[]): string {
  let rest = code;
  for (const name of names) {
    for (;;) {
      const found = new RegExp(`\\b${name}\\(`).exec(rest);
      if (found === null) break;
      const end = closing(rest, found.index + name.length);
      rest = `${rest.slice(0, found.index)} ${rest.slice(end)}`;
    }
  }
  return rest;
}

/** `text` cut at the commas that are not inside a bracket, a string or a template: the arguments of a call, the properties of an object. */
export function topLevelParts(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === "'" || char === '"') {
      at = endOfString(text, at, char);
      continue;
    }
    if (char === '`') {
      at = endOfTemplate(text, at);
      continue;
    }
    if (char in PAIRS) depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(from, at));
      from = at + 1;
    }
    at += 1;
  }
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

/** Where the first colon that is not inside a bracket, a string or a template is, or -1: the end of the key of a property. */
export function firstTopLevelColon(text: string): number {
  let depth = 0;
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === "'" || char === '"') {
      at = endOfString(text, at, char);
      continue;
    }
    if (char === '`') {
      at = endOfTemplate(text, at);
      continue;
    }
    if (char in PAIRS) depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === ':' && depth === 0) return at;
    at += 1;
  }
  return -1;
}
