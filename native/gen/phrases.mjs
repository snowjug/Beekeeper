// Collects the sentences of the command tests into gen/command-phrases.json, the corpus that the Rust command engine is
// held to (the expected results come from the TypeScript engine when gen/generate.mjs runs). Run by hand when new cases
// are wanted: node native/gen/phrases.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const sources = (dir) =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name)
        ? [join(dir, entry.name)]
        : [],
  );

const phrases = new Set();
// ASCII (the Hindi rewriting is not ported) and short enough to be a request; not a sentence of a card ("Note saved.").
const request = (text) =>
  /^[\x20-\x7e’‘“”°]{2,90}$/.test(text) &&
  /[a-z]/i.test(text) &&
  text.split(/\s+/).length <= 14 &&
  !/^[A-Z].*\.$/.test(text) &&
  !/[[\]{}=<>|\\]|^[a-z]+(?:[-_:.][a-z]+)+$/.test(text);
/** Strings that are a test's name, what a test expects, or a field of a card are not requests. */
const EXPECTS =
  /^(?:it|test|describe|it\.each|test\.each|toBe|toEqual|toContain|toMatch|toThrow|toStrictEqual|toContainEqual|toHaveBeenCalledWith|stringContaining)$/;
const CARD_FIELDS = new Set([
  'title',
  'detail',
  'summary',
  'copyText',
  'message',
  'speech',
  'label',
  'markdown',
  'kind',
  'icon',
  'tone',
  'id',
]);
const skipped = (node) => {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent)) return true;
  if (ts.isPropertyAssignment(parent) && CARD_FIELDS.has(parent.name.getText())) return true;
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression.getText();
    const last = callee.replace(/^.*\.(?=(?:to\w+|stringContaining)$)/, '');
    return EXPECTS.test(last) || EXPECTS.test(callee.replace(/\(.*$/s, ''));
  }
  return false;
};
for (const file of [...sources('tests/unit/main/commands'), 'tests/e2e/basics.spec.ts']) {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(root, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const walk = (node) => {
    if (ts.isStringLiteralLike(node) && !skipped(node) && request(node.text))
      phrases.add(node.text);
    ts.forEachChild(node, walk);
  };
  walk(source);
}
writeFileSync(
  join(here, 'command-phrases.json'),
  `${JSON.stringify([...phrases].sort(), null, 2)}\n`,
);
console.log(`${phrases.size} phrases`);

// The requests of the tests that name a path or the user's own things, which hold the Rust keeps_words to keepsWords.
const OWN =
  /[\\/]|\b[a-z]:|\b(?:my|our|documents?|downloads?|files?|folders?|pc|computer|laptop|desktop|photos?|pictures?|notes?|clipboard|history|drive)\b/i;
const own = new Set();
for (const file of ['assistant', 'ai', 'commands'].flatMap((dir) =>
  sources(`tests/unit/main/${dir}`),
)) {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(root, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const walk = (node) => {
    if (ts.isStringLiteralLike(node) && !skipped(node)) {
      const text = node.text;
      if (text.length <= 600 && /\s/.test(text) && OWN.test(text)) own.add(text);
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
}
writeFileSync(join(here, 'keeps-phrases.json'), `${JSON.stringify([...own].sort(), null, 2)}\n`);
console.log(`${own.size} phrases about the user's things`);
