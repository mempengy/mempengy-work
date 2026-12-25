// What a theme controls stays in src/themes: colours, the app's names, and the theme folder's own name. Literal text in
// components has its own test (copy.test.ts). Something that is not the app's look, such as a colour that goes into the
// user's document, or an identifier saved data depends on, is listed below with the reason.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { parse } from '@babel/parser';

const root = join(import.meta.dirname, '..');

const COLOR = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])|\b(?:rgba?|hsla?|oklch|oklab)\([^)]*\)/g;
const PALETTE =
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|shadow|decoration|divide|caret|accent)-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|white|black)\b/g;
const BRAND = /Mempengy|Pengy(?![A-Za-z])/g;

/** The colours a file may hold. */
const COLORS_ALLOWED: Record<string, { why: string; values: string[] }> = {
  'contrib/office/common/engine/office.ts': { why: 'the contact sheet of slides drawn for the model', values: ['#8a8f98', '#ffffff'] },
  'contrib/browser/renderer.ts': { why: 'the stand-in page drawn when there is no main process (a plain browser tab)', values: ['#fff', '#222'] },
  'src/main/window.ts': { why: 'a transparent window', values: ['#00000000'] },
  'contrib/office/window/PptxPane.tsx': {
    why: "selectors that match the slide library's own inline styles",
    values: ['rgb(226, 232, 240)', 'rgb(238, 241, 245)']
  },
  'contrib/office/window/PptxToolbar.tsx': {
    why: "swatches for the user's slides, and the pattern that stands for no colour",
    values: ['#111111', '#6B6B6B', '#C0392B', '#E67E22', '#D4A017', '#2E8B57', '#2F6FED', '#8E44AD', '#f1efea', '#fff', '#e5e7eb']
  },
  'contrib/office/window/XlsxToolbar.tsx': {
    why: "swatches for the user's spreadsheet",
    values: [
      '#111111',
      '#6B6B6B',
      '#C0392B',
      '#E67E22',
      '#D4A017',
      '#2E8B57',
      '#2F6FED',
      '#8E44AD',
      '#FFFFFF',
      '#ffffff',
      '#F1EFEA',
      '#FDE9E7',
      '#FDF0E1',
      '#FBF3D0',
      '#E4F3EA',
      '#E3EEFB',
      '#EFE6F7'
    ]
  }
};

/** Identifiers that carry the brand. Saved data is matched against them, so no theme renames them. */
const IDENTIFIERS: { files: RegExp; pattern: RegExp }[] = [
  // The prefix of the app's own notes to the model, saved in checkpoints. `\[` is how a regular expression spells it.
  { files: /^(src\/main|contrib\/[a-z]+\/server)\//, pattern: /\\?\[Mempengy\\?\]/g },
  // The colour scheme name written into decks and read back.
  { files: /^contrib\/office\/common\/engine\/pptx-theme\.ts$/, pattern: /name="Pengy |^\$1Pengy /g },
  // The old persona name that saved settings are moved away from.
  { files: /^src\/main\/settings\/stored\.ts$/, pattern: /^Mempengy$/g }
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const entryPath = join(dir, entry);
    if (statSync(entryPath).isDirectory()) {
      return entry === 'themes' || entry === 'dev' ? [] : sources(entryPath);
    }

    return /\.(tsx?|css|html)$/.test(entry) && !entry.endsWith('.d.ts') ? [entryPath] : [];
  });
}

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

/** The pieces of a file that can reach the screen: its strings and JSX text, or for CSS and HTML all but the comments. */
function texts(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  if (/\.(css|html)$/.test(file)) {
    return [source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '')];
  }

  const found: string[] = [];
  const visit = (node: Node) => {
    if (node.type === 'StringLiteral' || node.type === 'JSXText') {
      found.push(String(node['value']));
    }

    if (node.type === 'TemplateElement') {
      found.push((node['value'] as { raw: string }).raw);
    }

    if (node.type === 'RegExpLiteral') {
      found.push(String(node['pattern']));
    }

    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isNode(child)) {
          visit(child);
        }
      }
    }
  };

  visit(parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] }).program as unknown as Node);

  return found;
}

const files = [...sources(join(root, 'src')), ...sources(join(root, 'contrib'))].map((path) => ({ name: relative(root, path), texts: texts(path) }));
const hits = (list: string[], pattern: RegExp) => list.flatMap((text) => text.match(pattern) ?? []);

test('colours come from the theme', () => {
  const found = files.flatMap((file) =>
    hits(file.texts, COLOR)
      .filter((color) => !COLORS_ALLOWED[file.name]?.values.includes(color))
      .map((color) => `${file.name}: ${color}`)
  );
  assert.deepEqual(found, [], 'Add a token to the theme (tokens.css, or theme.ts where code needs the value).');
});

test('the colour allowlist is not out of date', () => {
  const stale = Object.entries(COLORS_ALLOWED).flatMap(([name, { values }]) => {
    const used = hits(files.find((file) => file.name === name)?.texts ?? [], COLOR);

    return values.filter((value) => !used.includes(value)).map((value) => `${name}: ${value}`);
  });
  assert.deepEqual(stale, [], 'Take these off the list.');
});

test('no palette class is used', () => {
  const found = files.flatMap((file) => hits(file.texts, PALETTE).map((color) => `${file.name}: ${color}`));
  assert.deepEqual(found, [], "Use one of the theme's colour names, such as bg-card or text-danger.");
});

test("the app's names come from the theme", () => {
  const found = files.flatMap((file) => {
    const allowed = IDENTIFIERS.filter((i) => i.files.test(file.name));
    const rest = file.texts.map((file) => allowed.reduce((stripped, i) => stripped.replace(i.pattern, ''), file));

    return hits(rest, BRAND).map((match) => `${file.name}: ${match}`);
  });
  assert.deepEqual(found, [], 'Use theme.brand.');
});

test('the theme is reached through the active files', () => {
  const themes = readdirSync(join(root, 'src/themes'), { withFileTypes: true })
    .filter((directory) => directory.isDirectory())
    .map((directory) => directory.name);
  const found = [...sources(join(root, 'src')), ...sources(join(root, 'contrib'))].flatMap((path) =>
    themes.filter((name) => readFileSync(path, 'utf8').includes(`themes/${name}/`)).map((name) => `${relative(root, path)}: ${name}`)
  );
  assert.deepEqual(found, [], 'Import from themes/active, active-visuals, active-icon or active-html.');
});
