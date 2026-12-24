import { tool } from 'langchain';
import { z } from 'zod';
import { A2UI_COMPONENT_TYPES, a2uiLinkMarker, parseA2UI, serializeA2UI, type A2UISurface } from '../../../shared/a2ui';
import { htmlLinkMarker, validateHtml } from '../../../shared/html';
import { safe } from './tool-helpers';
import { titleArg, authorArg, replaceArg, baseVersionArg, idArg, a2uiComponentArg } from './artifact-args';
import type { ArtifactSession } from './artifact-session';

function a2uiCreateTool(session: ArtifactSession) {
  const { store, taskOf, guardReplace, creating, replaceGuard } = session;

  return tool(
    safe(async ({ title, root, components, data: dataModel, replace, author }, cfg) => {
      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
      const json = serializeA2UI({ root, components, data: dataModel } as A2UISurface);
      const taskId = taskOf(cfg);
      const fills = guardReplace(taskId, { title, kind: 'a2ui', replace, edit: 'a2ui_update' });
      const before = store.list(taskId).length;
      const artifact = store.create(taskId, title, json, {
        kind: 'a2ui',
        ...creating(cfg, taskId, author, fills),
        guard: replaceGuard(cfg, title, 'a2ui')
      });
      const made = store.list(taskId).length > before;

      return `${made ? 'Created' : 'Replaced'} visual artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}). Link it in chat or a doc with ${a2uiLinkMarker(artifact.id, artifact.title)} on its own line.`;
    }),
    {
      name: 'a2ui_create',
      description: `Create a standalone structured visual artifact (wireframe, form, dashboard, settings screen, or interactive widget) that the user opens in its own tab, with version history. Uses only allowlisted native components styled with the app theme—no raw HTML/CSS/JS needed. Use it when the visual is the deliverable (the user asked for a UI/dashboard/form/screen/wireframe/mockup), when it is large (more than about a dozen components or has multiple tabs/sections), or when the user will likely iterate on it. For a quick, small contextual visual in chat, call a2ui_show instead. Link it in chat or inside a doc with [[a2ui:<id>|<title>]] on its own line; chat renders a compact link and docs render a preview card. For bespoke visual mockups (custom brand styling, landing pages, gradients, custom SVGs), use html_create instead. Component types: ${A2UI_COMPONENT_TYPES.join(', ')}. Surface shape: { root: "<id>", components: [{ id, type, children?, props?, action? }], data?: { ... } }.`,
      schema: z.object({
        title: titleArg('Short UI title'),
        replace: replaceArg,
        author: authorArg,
        root: z.string().describe('Id of the root component'),
        components: z.array(a2uiComponentArg).min(1).describe('Flat list of components referencing children by id'),
        // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
        data: z.record(z.string(), z.unknown()).optional().describe('Optional initial data model bound via @path in component props')
      })
    }
  );
}

function a2uiShowTool() {
  return tool(
    safe(async ({ title, root, components, data: dataModel }) => {
      // Validation happens in serializeA2UI: a broken surface returns a precise message the model can fix.
      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
      serializeA2UI({ title, root, components, data: dataModel } as A2UISurface);

      return 'Rendered the visual in chat. To put the same visual inside a doc artifact instead, create it with a2ui_create and link it with [[a2ui:<id>|<title>]].';
    }),
    {
      name: 'a2ui_show',
      description: `Show a small, contextual visual (KPI stat grid, comparison cards, compact table, progress bars, status panel, small widget) directly in the chat reply. The surface is validated before it is shown: when something is wrong, you get a precise message and can call again with fixed arguments. Uses only allowlisted components styled with the app theme—no raw HTML/CSS/JS. Not a versioned artifact: keep it small (at most a handful of components); anything larger or meant to be iterated on is a job for a2ui_create. Component types: ${A2UI_COMPONENT_TYPES.join(', ')}. Surface shape: { title?: "<heading>", root: "<id>", components: [{ id, type, children?, props?, action? }], data?: { ... } }.`,
      schema: z.object({
        title: z.string().optional().describe('Optional short heading shown as the card title above the visual'),
        root: z.string().describe('Id of the root component'),
        components: z.array(a2uiComponentArg).min(1).describe('Flat list of components referencing children by id'),
        // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
        data: z.record(z.string(), z.unknown()).optional().describe('Optional initial data model bound via @path in component props')
      })
    }
  );
}

function a2uiUpdateTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, pageRule, guard } = session;

  return tool(
    safe(async ({ artifact_id, title, root, components, data: dataModel, base_version }, cfg) => {
      const taskId = taskOf(cfg);
      const cur = store.resolve(taskId, artifact_id);
      if (!cur) {
        throw new Error('There is no A2UI artifact yet. Call a2ui_create first.');
      }

      if (cur.kind !== 'a2ui') {
        throw new Error(`Artifact #${cur.id} "${cur.title}" is a ${cur.kind}, not an a2ui surface.`);
      }

      pageRule(cfg, cur.id);
      let prevData: Record<string, unknown> | undefined;
      try {
        prevData = parseA2UI(cur.markdown).data;
      } catch {
        // ignore malformed prior payload
      }

      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
      const nextSurface = { root, components, data: dataModel ?? prevData };
      const json = serializeA2UI(nextSurface as A2UISurface);
      const next = store.write(taskId, cur.id, {
        title,
        markdown: json,
        kind: 'a2ui',
        actor: actorFor(cfg),
        baseVersion: base_version,
        guard: guard.forWrite(cfg, cur.id)
      });

      return `Updated A2UI artifact #${next.id} "${next.title}" (version ${next.version}). Link it in chat or a doc with ${a2uiLinkMarker(next.id, next.title)} on its own line.`;
    }),
    {
      name: 'a2ui_update',
      description: 'Update an existing A2UI artifact with a new component tree (and optional data model; preserves existing data if omitted).',
      schema: z.object({
        artifact_id: idArg,
        title: z.string().optional(),
        root: z.string().describe('Id of the root component'),
        components: z.array(a2uiComponentArg).min(1),
        // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
        data: z.record(z.string(), z.unknown()).optional(),
        base_version: baseVersionArg
      })
    }
  );
}

function htmlCreateTool(session: ArtifactSession) {
  const { store, taskOf, guardReplace, creating, replaceGuard } = session;

  return tool(
    safe(async ({ title, html, replace, author }, cfg) => {
      const content = validateHtml(html);
      const taskId = taskOf(cfg);
      const fills = guardReplace(taskId, { title, kind: 'html', replace, edit: 'html_update or artifact_edit' });
      const before = store.list(taskId).length;
      const artifact = store.create(taskId, title, content, {
        kind: 'html',
        ...creating(cfg, taskId, author, fills),
        guard: replaceGuard(cfg, title, 'html')
      });
      const made = store.list(taskId).length > before;

      return `${made ? 'Created' : 'Replaced'} canvas #${artifact.id} "${artifact.title}" (version ${artifact.version}). Link it in chat or a doc with ${htmlLinkMarker(artifact.id, artifact.title)} on its own line.`;
    }),
    {
      name: 'html_create',
      description:
        'Create a standalone Canvas rendered in a sandboxed iframe with a strict CSP (no network access, no external CDNs, no remote images/fonts). Use this for bespoke visual designs: custom landing pages, marketing heroes, brand explorations, custom CSS layouts, inline SVG art, and interactive prototypes with vanilla JS. Always inline all CSS (<style>), SVG icons, and JS (<script>); use system font stacks. For structured, theme-consistent product wireframes, forms, or dashboards—or UI embedded directly inside a doc or chat—prefer a2ui_create or fenced ```a2ui blocks instead. Link it in chat or inside a doc with [[html:<id>|<title>]] on its own line; chat renders a compact link and docs render a preview card.',
      schema: z.object({
        title: titleArg('Short mockup title'),
        replace: replaceArg,
        author: authorArg,
        html: z.string().describe('Self-contained HTML document (or fragment) with inline CSS/SVG and optional vanilla JS. No external URLs or CDNs.')
      })
    }
  );
}

function htmlUpdateTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, pageRule, guard } = session;

  return tool(
    safe(async ({ artifact_id, title, html, base_version }, cfg) => {
      const taskId = taskOf(cfg);
      const cur = store.resolve(taskId, artifact_id);
      if (!cur) {
        throw new Error('There is no canvas artifact yet. Call html_create first.');
      }

      if (cur.kind !== 'html') {
        throw new Error(`Artifact #${cur.id} "${cur.title}" is a ${cur.kind}, not a canvas.`);
      }

      pageRule(cfg, cur.id);
      const next = store.write(taskId, cur.id, {
        title,
        markdown: validateHtml(html),
        kind: 'html',
        actor: actorFor(cfg),
        baseVersion: base_version,
        guard: guard.forWrite(cfg, cur.id)
      });

      return `Updated canvas #${next.id} "${next.title}" (version ${next.version}). Link it in chat or a doc with ${htmlLinkMarker(next.id, next.title)} on its own line.`;
    }),
    {
      name: 'html_update',
      description:
        'Replace the content of an existing Canvas artifact (previous version is saved in history). For small edits, you can also use artifact_edit.',
      schema: z.object({
        artifact_id: idArg,
        title: z.string().optional(),
        html: z.string().describe('Complete updated self-contained HTML with inline CSS/SVG and optional vanilla JS.'),
        base_version: baseVersionArg
      })
    }
  );
}

export function artifactVisualTools(session: ArtifactSession) {
  return [a2uiCreateTool(session), a2uiShowTool(), a2uiUpdateTool(session), htmlCreateTool(session), htmlUpdateTool(session)];
}
