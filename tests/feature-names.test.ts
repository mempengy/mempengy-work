// A ratchet on the core naming features (ARCHITECTURE.md: "the core never names a feature"). `src/` may not name a feature's tools, types or
// components more often than the baseline allows, and a new file may name none. Moving a feature out lowers the count: run
// `UPDATE_FEATURE_BASELINE=1 npm test` to record it, so it cannot creep back. `tests/architecture.test.ts` holds the strict rules for the
// features that are fully out (the huddle, the browser and computer tools, kinds of artifact); this covers the rest, and the residue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const baselineFile = join(import.meta.dirname, 'feature-names-baseline.json');

/**
 * What names a feature, by feature: its tool names, its components and types, and its id where the id is no ordinary word. Words that
 * are also plain English or Electron's own (`BrowserWindow`, "flow", "html") are left out, so a hit means a real dependency.
 */
export const FEATURES: Record<string, RegExp> = {
  a2ui: /a2ui/i,
  browser: /\bbrowser_[a-z]|\bcontrib:browser\b|\bBrowser(?:Manager|Service|Tab|Card|Info|Event|Api)\b|\bbrowser(?:Api|Info|Previews)\b/,
  codegraph: /codegraph/i,
  computer: /\bcomputer_[a-z]|\bcontrib:computer\b|\bcomputer(?:Access|Apps|Mode)\b|\bComputer(?:Mode|Banner|Card|Access)\b|desktop-control|'computer'/,
  flow: /\bflow_[a-z]|\bFlow(?:Editor|LinkCard)\b|@xyflow|reactflow/,
  git: /\bgit_[a-z]+/,
  html: /\bhtml_[a-z]+|\bHtml(?:Preview|LinkCard)\b/,
  huddle: /huddle|\bexperts?\b|isReservedName|expertName|[Ff]acilitator/i,
  lsp: /\blsp_[a-z]+|\bLanguageServer/i,
  memory: /\bmemory_(?:save|forget)\b|MemoryStore|MemoryNote|memory:(?:list|remove|clear)|memory\.json/,
  office: /\boffice_[a-z]+|\bOffice(?:Editor|Live)\b|\b(?:pptx|xlsx)_[a-z]+|\bpptx\b|\bxlsx\b|'slide:|ooxml|'office'/i,
  visuals: /\bshow_(?:image|frame)\b|ShownStore|ShownBlock|ShownImage|kind: 'shown'/,
  web: /\bweb_(?:search|fetch)\b|SEARCH_PROVIDERS|SearchProvider|searchSecret|(?:set|clear)SearchKey|settings:setSearch|searxng/i,
  worker: /\bworker_(?:spawn|status|merge|discard)\b|\bspawn_worker\b|background worker|\bworkers\b/i
};

/**
 * Why each file in the baseline may still name a feature. A new entry needs a reason: the core is the platform, the product itself, or
 * moving the thing out costs more than it gains. Anything else belongs in `contrib/`.
 */
const REASONS: Record<string, string> = {
  'src/main/plugins/contents.ts':
    'Says which parts of a plugin the app cannot run, with the words "language servers" (the pattern for lsp matches the plain phrase).',
  'src/renderer/src/dev/fake-demos.ts':
    'Scripted chat for the dev preview with no model. It plays the web and memory tool calls as they look; a demo has no code of the feature to call.',
  'src/themes/pengy-default/copy/en/system.ts': 'The plugin message "language servers" (see above); it is a plain phrase, not the lsp feature.',
  'src/feature-api/main.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/feature-api/shared.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/agent/documents/documents.ts':
    "Reads .xlsx and .pptx files for read_document and attachments: the agent reading the user's own files, with or without the Office feature.",
  'src/main/agent/roots.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/agent/tool-groups.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/agent/tools/artifact-collab-tools.ts':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/agent/tools/chat-tools.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/agent/tools/doc-tools.ts': 'read_document names the file types it can read (.xlsx, .pptx); see documents.ts.',
  'src/main/boot/handlers.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/boot/stores.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/capture-choice.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/comment-asks.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/contrib-host/privileged.ts': 'Says which feature may hold which capabilities; the one place the host may name a feature.',
  'src/main/contrib-host/types.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/core-tools.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/first-party.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/ipc/index.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/ipc/settings.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/ipc/types.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/memory.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/message-submission.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/settings/index.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/settings/preferences.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/settings/public.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/settings/secrets.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/settings/stored.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/shown-protocol.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/shown.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/transfer/format.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/main/transfer/service.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/actors/ClaimNote.tsx':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/components/FilePreview.tsx': 'Previews .pptx files in the Files tab: the workspace file browser, not the Office artifact.',
  'src/renderer/src/components/chat/Blocks.tsx':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/components/chat/ShownBlock.tsx':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/components/comments/use-mentions.ts':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/components/file-format.ts': 'Says which workspace files open in a preview, by extension; see FilePreview.tsx.',
  'src/renderer/src/components/settings/advanced.tsx':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/components/settings/memory.tsx':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/dev/fake-extensions.ts':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/dev/fake-files.ts': 'Dev preview with no main process: it hands out sample Excel and PowerPoint files so their editors can be tried.',
  'src/renderer/src/dev/fake-settings.ts':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/renderer/src/tabs.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/shared/attachments.ts': 'The MIME types of the files a user may attach, .xlsx and .pptx among them.',
  'src/shared/ipc/common.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/shared/ipc/settings-channels.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/shared/ipc/settings.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/shared/policy-summary.ts': 'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/themes/pengy-default/copy/en/common.ts':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/themes/pengy-default/copy/en/editor.ts':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.',
  'src/themes/pengy-default/copy/en/pane.ts':
    'Residue found in the audit of 2026-12-25; it moves to its feature in the follow-up PRs, and this entry goes with it.'
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const entryPath = join(dir, entry);

    if (statSync(entryPath).isDirectory()) {
      return sources(entryPath);
    }

    return /\.tsx?$/.test(entry) && !entry.endsWith('.d.ts') ? [entryPath] : [];
  });
}

/** What a file names, counted on the code with comments blanked out: a comment may explain where a thing went. */
export function featureNames(text: string): Record<string, number> {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const found: Record<string, number> = {};
  for (const [feature, pattern] of Object.entries(FEATURES)) {
    const count = (code.match(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`)) ?? []).length;
    if (count) {
      found[feature] = count;
    }
  }

  return found;
}

const counts: Record<string, Record<string, number>> = {};
for (const file of sources(join(root, 'src'))) {
  const found = featureNames(readFileSync(file, 'utf8'));
  if (Object.keys(found).length) {
    counts[relative(root, file)] = found;
  }
}

const flat = (table: Record<string, Record<string, number>>) =>
  Object.entries(table).flatMap(([file, features]) => Object.entries(features).map(([feature, count]) => ({ key: `${file} names ${feature}`, count })));

test('the counter finds a feature by its tools and types, and leaves plain words and comments alone', () => {
  assert.deepEqual(featureNames("const tool = 'browser_click'; type T = BrowserTab;"), { browser: 2 });
  assert.deepEqual(featureNames('const win: BrowserWindow = new BrowserWindow({}); // the browser_open tool'), {});
  assert.deepEqual(featureNames("kind: 'a2ui', huddle.start(); /* flow_create */"), { a2ui: 1, huddle: 1 });
  assert.deepEqual(featureNames('const flow = 1; const html = "<b>"; git status'), {});
});

test('no file of the core names a feature more often than before', () => {
  if (process.env['UPDATE_FEATURE_BASELINE']) {
    writeFileSync(baselineFile, `${JSON.stringify(Object.fromEntries(Object.entries(counts).sort()), null, 2)}\n`);

    return;
  }

  const base: Record<string, Record<string, number>> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const allowed = new Map(flat(base).map(({ key, count }) => [key, count]));
  const worse = flat(counts)
    .filter(({ key, count }) => count > (allowed.get(key) ?? 0))
    .map(({ key, count }) => `${key}: ${count} (allowed ${allowed.get(key) ?? 0})`);
  assert.deepEqual(
    worse,
    [],
    'The core must not name a feature. Give the feature a hook or a slot (see ARCHITECTURE.md, "What the core gives a feature") and let it fill it from `contrib/`.'
  );
});

test('the baseline is not out of date', () => {
  if (process.env['UPDATE_FEATURE_BASELINE']) {
    return;
  }

  const base: Record<string, Record<string, number>> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const now = new Map(flat(counts).map(({ key, count }) => [key, count]));
  const stale = flat(base)
    .filter(({ key, count }) => (now.get(key) ?? 0) < count)
    .map(({ key, count }) => `${key}: ${now.get(key) ?? 0} (baseline ${count})`);
  assert.deepEqual(stale, [], 'Run UPDATE_FEATURE_BASELINE=1 npm test to lower the baseline.');
});

test('each file the baseline allows says why', () => {
  const base: Record<string, Record<string, number>> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const files = Object.keys(counts);
  if (process.env['UPDATE_FEATURE_BASELINE']) {
    assert.deepEqual(
      files.filter((file) => !REASONS[file]),
      [],
      'Add a reason for it to REASONS.'
    );

    return;
  }

  assert.deepEqual(
    Object.keys(base).filter((file) => !REASONS[file]),
    [],
    'Add a reason for it to REASONS in tests/feature-names.test.ts.'
  );
  assert.deepEqual(
    Object.keys(REASONS).filter((file) => !base[file]),
    [],
    'Remove the reason: the file no longer names a feature.'
  );
});
