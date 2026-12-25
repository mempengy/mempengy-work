import { tool } from 'langchain';
import { z } from 'zod';
import { htmlLinkMarker, validateHtml } from '../../../src/shared/html';
import { safe } from '../../../src/main/agent/tools/tool-helpers';
import { titleArg, authorArg, replaceArg, baseVersionArg, idArg } from '../../../src/main/agent/tools/artifact-args';
import type { ArtifactSession } from '../../../src/main/agent/tools/artifact-session';

function htmlCreateTool(session: ArtifactSession) {
  const { store, taskOf, guardReplace, creating } = session;

  return tool(
    safe(async ({ title, html, replace, author }, cfg) => {
      const content = validateHtml(html);
      const taskId = taskOf(cfg);
      const fills = guardReplace(taskId, { title, kind: 'html', replace, edit: 'html_update or artifact_edit' });
      const before = store.list(taskId).length;
      const artifact = store.create(taskId, title, content, {
        kind: 'html',
        ...creating(cfg, taskId, author, fills)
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
  const { store, taskOf, actorFor, pageRule } = session;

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
        baseVersion: base_version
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

export function artifactHtmlTools(session: ArtifactSession) {
  return [htmlCreateTool(session), htmlUpdateTool(session)];
}
