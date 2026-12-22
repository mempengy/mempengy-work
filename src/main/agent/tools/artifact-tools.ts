import { tool } from 'langchain';
import { z } from 'zod';
import type { ArtifactStore } from '../../artifacts';
import type { ArtifactKind } from '../../../shared/ipc';
import type { Actor } from '../../../shared/actor';
import type { CommentStore } from '../../comments';
import type { ClaimStore } from '../../claims';
import { CLAIM_TTL_MS } from '../../../shared/huddle/hats';
import { buildOutline, fillSection, pendingCount } from '../../../shared/outline';
import { blankDoc } from '../../../shared/blank-doc';
import { docLinkMarker } from '../../../shared/doc-link';
import { applyFlowOps, flowLinkMarker, parseFlow, serializeFlow } from '../../../shared/flow';
import { A2UI_COMPONENT_TYPES, a2uiLinkMarker, parseA2UI, serializeA2UI } from '../../../shared/a2ui';
import { htmlLinkMarker, validateHtml } from '../../../shared/html';
import { safe, threadOf, type ToolConfig } from './tool-helpers';
import { formatFindings, lintDoc } from '../office/doc-lint';

export const authorArg = z
  .string()
  .optional()
  .describe(
    'Who the artifact is by, when that is not you: "user" if the content is the user\'s own (they wrote or dictated it and you are only putting it in place), or the name of the huddle member whose work it is. Leave out when you wrote it.'
  );

const replaceArg = z.boolean().optional().describe('Only when the user asked to start over: replace the artifact that already has this title.');
const baseVersionArg = z
  .number()
  .int()
  .optional()
  .describe('The version you read (artifact_read shows it). Pass it whenever you replace the whole text, so changes made since are kept or reported.');

const idArg = z.number().optional().describe('Artifact id from artifact_list. Required when the chat has more than one artifact.');

const flowNodeArg = z.object({
  id: z.string().describe('Unique node id'),
  label: z.string().describe('Short visible label'),
  type: z.enum(['default', 'input', 'output', 'decision']).optional().describe('Visual role of the node'),
  description: z.string().optional().describe('Optional short subtitle inside the node')
});

const flowEdgeArg = z.object({
  source: z.string().describe('Source node id'),
  target: z.string().describe('Target node id'),
  label: z.string().optional().describe('Optional label on the edge'),
  animated: z.boolean().optional()
});

const flowOpArg = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_node'), node: flowNodeArg.describe('A new node with an id no other node has') }),
  z.object({
    op: z.literal('update_node'),
    id: z.string().describe('Id of the node to change'),
    changes: flowNodeArg.omit({ id: true }).partial().describe('The fields to set; others stay as they are')
  }),
  z.object({ op: z.literal('remove_node'), id: z.string().describe('Id of the node to remove; its edges go too') }),
  z.object({ op: z.literal('add_edge'), edge: flowEdgeArg }),
  z.object({ op: z.literal('remove_edge'), source: z.string(), target: z.string().describe('The edge to remove, by its two ends') })
]);

const a2uiComponentArg = z.object({
  id: z.string().describe('Unique component id'),
  type: z.enum(A2UI_COMPONENT_TYPES as unknown as [string, ...string[]]).describe('Allowed catalog component type'),
  children: z.array(z.string()).optional().describe('Child component ids (for Column, Row, Grid, Card, Tabs)'),
  props: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Component props; string values starting with @ read from the surface data model (e.g. "@user.name")'),
  action: z.string().optional().describe('Optional action name for interactive controls (e.g. Button)')
});

/** Tools for the chat's artifacts: markdown documents (`doc`), interactive React Flow graphs (`flow`), declarative A2UI surfaces (`a2ui`), and sandboxed HTML/CSS mockups (`html`). A chat can hold several. */
export function artifactTools(
  store: ArtifactStore,
  comments: CommentStore,
  resourceThreadId: (threadId: string) => string = (id) => id,
  actorOf: (threadId: string) => Actor = () => 'persona',
  claims?: {
    store: ClaimStore;
    huddleOn: (threadId: string) => boolean;
    /** The window hears of a claim change in this chat. */ changed: (threadId: string) => void;
  }
) {
  const titles = (t: string) => new Map(store.list(t).map((d) => [d.id, d.title]));
  const taskOf = (cfg: any) => threadOf(cfg, resourceThreadId);
  /** The actor of a call is the chat that is working (not the one that owns the documents): a member's own thread writes as the member. */
  const actorFor = (cfg: ToolConfig) => actorOf(threadOf(cfg));
  /**
   * While a huddle runs in the chat, a member that replaces a whole canvas or surface must hold its page claim first: two members
   * rewriting the same page would lose one another's work.
   */
  // A claim's owner is named from the huddle the chat is in; the window's names are the same ones.
  const claimName = (a: Actor) => (claims ? claims.store.nameOf(a) : 'a member');
  const pageRule = (cfg: ToolConfig, artifactId: number) => {
    if (!claims || !claims.huddleOn(taskOf(cfg)) || !actorFor(cfg).startsWith('member:')) {
      return;
    }

    const actor = actorFor(cfg);
    if (!claims.store.holds(artifactId, 'page', actor)) {
      throw new Error('Claim this page first with artifact_claim part page.');
    }
  };

  /** Appended to a write's result, so broken syntax is fixed without anyone asking for a check. A failed check never fails the write. */
  const lintNote = async (t: string, a: { kind: ArtifactKind; markdown: string }) => {
    if (a.kind !== 'doc') {
      return '';
    }

    try {
      const problems = (await lintDoc(a.markdown, store.list(t))).filter((f) => f.level !== 'note');

      return problems.length ? `\n\nProblems found in this document; fix them with artifact_edit:\n${formatFindings(problems)}` : '';
    } catch {
      return '';
    }
  };

  /** A create with a title in use would swap out what the user may be editing, so it has to be asked for. An empty or untouched placeholder one can be filled. */
  const guardReplace = (t: string, title: string, kind: ArtifactKind, replace: boolean | undefined, edit: string) => {
    const same = store.list(t).find((d) => d.kind === kind && d.title.toLowerCase() === title.trim().toLowerCase());
    const text = same ? store.get(t, same.id)?.markdown.trim() : '';
    if (!replace && same && text && !(kind === 'doc' && text === blankDoc(same.title).trim())) {
      throw new Error(
        `#${same.id} "${same.title}" already exists, so nothing was changed. Change it with ${edit}. Pass replace: true only if the user asked you to start it over, or use another title for a separate one.`
      );
    }

    // An empty one that is filled now takes its author from this call; a written one that is replaced keeps its own.
    return !!same && (!text || (kind === 'doc' && text === blankDoc(same.title).trim()));
  };

  /** How a create writes: by the chat that is working, for the author it names. */
  const creating = (cfg: ToolConfig, t: string, author: string | undefined, reauthor: boolean) => ({
    actor: actorFor(cfg),
    author: store.authorNamed(t, author),
    reauthor
  });
  const byLine = (d: { author?: Actor | null; authorName?: string }) =>
    d.author
      ? `, by ${d.author === 'user' ? 'the user' : d.author === 'persona' ? (store.people?.nameOf('persona') ?? 'you') : (store.people?.nameOf(d.author) ?? d.authorName ?? 'a member')}`
      : '';

  return [
    tool(
      safe(async ({ title, markdown, outline, replace, base_version, author }, cfg) => {
        if (!markdown && !outline?.length) {
          throw new Error('Give either an outline or the full markdown.');
        }

        markdown = markdown ?? buildOutline(title, outline!);
        const t = taskOf(cfg);
        const fills = guardReplace(t, title, 'doc', replace, 'artifact_edit or artifact_section');
        const before = store.list(t).length;
        const a = store.create(t, title, markdown, 'doc', { ...creating(cfg, t, author, fills), baseVersion: base_version });
        const made = store.list(t).length > before;
        const left = pendingCount(a.markdown);

        return `${made ? 'Created' : 'Replaced'} artifact #${a.id} "${a.title}" (version ${a.version}). If you link this document in chat, put ${docLinkMarker(a.id, a.title)} alone on a line.${left ? ` ${left} sections are pending: write them one by one with artifact_section.` : ''}${await lintNote(t, a)}`;
      }),
      {
        name: 'artifact_create',
        description:
          'Create an artifact, the deliverable the user reads and edits beside the chat (a report, brief, plan, summary), in GitHub-flavored Markdown: headings, lists, tables, code blocks, bold. Inside docs, draw inline diagrams (flowcharts, sequence, ER, state, class, Gantt) with fenced ```mermaid code blocks. Small contextual visuals never go into docs or chat as fenced code: show one in chat with a2ui_show, and put one inside a doc by creating it with a2ui_create (or a2ui_show plus a2ui_create) and placing [[a2ui:<id>|<title>]] on its own line. For standalone artifacts: use flow_create for pan/zoom node-and-edge diagrams (link with [[flow:<id>|<title>]]), a2ui_create for standalone structured visual artifacts/wireframes (link with [[a2ui:<id>|<title>]]), and html_create for standalone Canvases (bespoke freeform visual designs/prototypes rendered in a sandboxed iframe; link with [[html:<id>|<title>]]). In chat, link documents with [[doc:<id>|<title>]] and visuals with their matching marker on its own line; these render as compact clickable links. The same visual markers inside documents render as preview cards. Use artifact_create for substantial written output instead of pasting it in chat. A chat can have several artifacts: a new title makes a new one, and a title that already exists for the same kind is refused: change that artifact with its edit or update tool instead. Prefer artifact_edit for small changes. For anything longer than a couple of sections, pass an outline instead of markdown: the document appears with every section marked pending, and you then write each section with artifact_section so the user watches it take shape.',
        schema: z.object({
          title: z.string().describe('Short document title'),
          markdown: z.string().optional().describe('The full document in Markdown. Omit when giving an outline.'),
          replace: replaceArg,
          author: authorArg,
          base_version: baseVersionArg,
          outline: z
            .array(
              z.object({
                heading: z.string(),
                intent: z.string().optional().describe('One line on what the section will cover'),
                level: z.number().min(2).max(4).optional()
              })
            )
            .optional()
            .describe('Section headings to start from; each is created pending.')
        })
      }
    ),
    tool(
      safe(async ({ artifact_id, heading, markdown }, cfg) => {
        const t = taskOf(cfg);
        const a = store.resolve(t, artifact_id);
        if (!a) {
          throw new Error('There is no artifact yet.');
        }

        const next = store.write(t, a.id, undefined, fillSection(a.markdown, heading, markdown), undefined, { actor: actorFor(cfg) });
        const left = pendingCount(next.markdown);

        return `Wrote "${heading}" in artifact #${next.id} (version ${next.version}). Link it in chat with ${docLinkMarker(next.id, next.title)} on its own line. ${left ? `${left} sections still pending.` : 'No sections pending.'}${await lintNote(t, next)}`;
      }),
      {
        name: 'artifact_section',
        description:
          'Write the body of one pending section of an artifact, by its heading text. Do not repeat the heading in markdown. Works only on sections still marked pending, so it never overwrites what the user wrote; use artifact_edit for changes to written text. Fill sections top to bottom.',
        schema: z.object({
          artifact_id: idArg,
          heading: z.string().describe('The section heading, as written'),
          markdown: z.string().describe('The section body in Markdown, without its heading')
        })
      }
    ),
    tool(
      safe(async ({ title, direction, nodes, edges, replace, author }, cfg) => {
        const json = serializeFlow({ direction, nodes, edges });
        const t = taskOf(cfg);
        const fills = guardReplace(t, title, 'flow', replace, 'flow_update');
        const before = store.list(t).length;
        const a = store.create(t, title, json, 'flow', creating(cfg, t, author, fills));
        const made = store.list(t).length > before;

        return `${made ? 'Created' : 'Replaced'} flow artifact #${a.id} "${a.title}" (version ${a.version}). Link it in chat or a doc with ${flowLinkMarker(a.id, a.title)} on its own line.`;
      }),
      {
        name: 'flow_create',
        description:
          'Create an interactive React Flow diagram artifact (nodes and edges with automatic layout). Users can pan, zoom, drag, add, and edit nodes and create or edit connections. You do not need to supply x/y coordinates. Link it in chat or in a doc by placing [[flow:<id>|<title>]] on its own line; chat renders a compact link and docs render a preview card.',
        schema: z.object({
          title: z.string().describe('Short diagram title'),
          replace: replaceArg,
          author: authorArg,
          direction: z.enum(['LR', 'TB', 'RL', 'BT']).optional().describe('Layout direction (default LR)'),
          nodes: z.array(flowNodeArg).min(1),
          edges: z.array(flowEdgeArg).default([])
        })
      }
    ),
    tool(
      safe(async ({ artifact_id, title, direction, nodes, edges, reset_layout, base_version }, cfg) => {
        const t = taskOf(cfg);
        const cur = store.resolve(t, artifact_id);
        if (!cur) {
          throw new Error('There is no flow artifact yet. Call flow_create first.');
        }

        if (cur.kind !== 'flow') {
          throw new Error(`Artifact #${cur.id} "${cur.title}" is a doc, not a flow. Use artifact_edit for docs.`);
        }

        const prevPos = new Map<string, { x?: number; y?: number }>();
        if (!reset_layout) {
          try {
            for (const n of parseFlow(cur.markdown).nodes) {
              prevPos.set(n.id, { x: n.x, y: n.y });
            }
          } catch {
            // ignore malformed prior payload
          }
        }

        const mergedNodes = nodes.map((n: any) => {
          const old = prevPos.get(n.id);

          return old && old.x !== undefined && old.y !== undefined ? { ...n, x: old.x, y: old.y } : n;
        });
        const json = serializeFlow({ direction, nodes: mergedNodes, edges });
        const next = store.write(t, cur.id, title, json, 'flow', { actor: actorFor(cfg), baseVersion: base_version });

        return `Updated flow artifact #${next.id} "${next.title}" (version ${next.version}). Link it in chat or a doc with ${flowLinkMarker(next.id, next.title)} on its own line.`;
      }),
      {
        name: 'flow_update',
        description:
          'Update an existing flow artifact. Existing node positions are kept for nodes with matching ids unless reset_layout is true. To change a few nodes or edges, use flow_patch instead.',
        schema: z.object({
          artifact_id: idArg,
          title: z.string().optional(),
          direction: z.enum(['LR', 'TB', 'RL', 'BT']).optional(),
          nodes: z.array(flowNodeArg).min(1),
          edges: z.array(flowEdgeArg).default([]),
          reset_layout: z.boolean().optional().describe('Set true to recompute automatic layout for all nodes'),
          base_version: baseVersionArg
        })
      }
    ),
    tool(
      safe(async ({ artifact_id, ops }, cfg) => {
        const t = taskOf(cfg);
        const cur = store.resolve(t, artifact_id);
        if (!cur) {
          throw new Error('There is no flow artifact yet. Call flow_create first.');
        }

        if (cur.kind !== 'flow') {
          throw new Error(`Artifact #${cur.id} "${cur.title}" is a ${cur.kind}, not a flow.`);
        }

        // Read, change and write with nothing in between, so the flow cannot change under the patch.
        const json = serializeFlow(applyFlowOps(parseFlow(cur.markdown), ops));
        const next = store.write(t, cur.id, undefined, json, 'flow', { actor: actorFor(cfg) });

        return `Patched flow artifact #${next.id} "${next.title}" with ${ops.length} change${ops.length === 1 ? '' : 's'} (version ${next.version}). Link it in chat or a doc with ${flowLinkMarker(next.id, next.title)} on its own line.`;
      }),
      {
        name: 'flow_patch',
        description:
          'Change a few nodes or edges of a flow artifact without resending the whole flow. Changes apply in order; if one cannot apply, none is made and the message says which. Removing a node also removes its edges. Other nodes keep their positions.',
        schema: z.object({ artifact_id: idArg, ops: z.array(flowOpArg).min(1) })
      }
    ),
    tool(
      safe(async ({ title, root, components, data, replace, author }, cfg) => {
        const json = serializeA2UI({ root, components, data } as any);
        const t = taskOf(cfg);
        const fills = guardReplace(t, title, 'a2ui', replace, 'a2ui_update');
        const before = store.list(t).length;
        const a = store.create(t, title, json, 'a2ui', creating(cfg, t, author, fills));
        const made = store.list(t).length > before;

        return `${made ? 'Created' : 'Replaced'} visual artifact #${a.id} "${a.title}" (version ${a.version}). Link it in chat or a doc with ${a2uiLinkMarker(a.id, a.title)} on its own line.`;
      }),
      {
        name: 'a2ui_create',
        description: `Create a standalone structured visual artifact (wireframe, form, dashboard, settings screen, or interactive widget) that the user opens in its own tab, with version history. Uses only allowlisted native components styled with the app theme—no raw HTML/CSS/JS needed. Use it when the visual is the deliverable (the user asked for a UI/dashboard/form/screen/wireframe/mockup), when it is large (more than about a dozen components or has multiple tabs/sections), or when the user will likely iterate on it. For a quick, small contextual visual in chat, call a2ui_show instead. Link it in chat or inside a doc with [[a2ui:<id>|<title>]] on its own line; chat renders a compact link and docs render a preview card. For bespoke visual mockups (custom brand styling, landing pages, gradients, custom SVGs), use html_create instead. Component types: ${A2UI_COMPONENT_TYPES.join(', ')}. Surface shape: { root: "<id>", components: [{ id, type, children?, props?, action? }], data?: { ... } }.`,
        schema: z.object({
          title: z.string().describe('Short UI title'),
          replace: replaceArg,
          author: authorArg,
          root: z.string().describe('Id of the root component'),
          components: z.array(a2uiComponentArg).min(1).describe('Flat list of components referencing children by id'),
          data: z.record(z.string(), z.unknown()).optional().describe('Optional initial data model bound via @path in component props')
        })
      }
    ),
    tool(
      safe(async ({ title, root, components, data }) => {
        // Validation happens in serializeA2UI: a broken surface returns a precise message the model can fix.
        serializeA2UI({ title, root, components, data } as any);

        return 'Rendered the visual in chat. To put the same visual inside a doc artifact instead, create it with a2ui_create and link it with [[a2ui:<id>|<title>]].';
      }),
      {
        name: 'a2ui_show',
        description: `Show a small, contextual visual (KPI stat grid, comparison cards, compact table, progress bars, status panel, small widget) directly in the chat reply. The surface is validated before it is shown: when something is wrong, you get a precise message and can call again with fixed arguments. Uses only allowlisted components styled with the app theme—no raw HTML/CSS/JS. Not a versioned artifact: keep it small (at most a handful of components); anything larger or meant to be iterated on is a job for a2ui_create. Component types: ${A2UI_COMPONENT_TYPES.join(', ')}. Surface shape: { title?: "<heading>", root: "<id>", components: [{ id, type, children?, props?, action? }], data?: { ... } }.`,
        schema: z.object({
          title: z.string().optional().describe('Optional short heading shown as the card title above the visual'),
          root: z.string().describe('Id of the root component'),
          components: z.array(a2uiComponentArg).min(1).describe('Flat list of components referencing children by id'),
          data: z.record(z.string(), z.unknown()).optional().describe('Optional initial data model bound via @path in component props')
        })
      }
    ),
    tool(
      safe(async ({ artifact_id, title, root, components, data, base_version }, cfg) => {
        const t = taskOf(cfg);
        const cur = store.resolve(t, artifact_id);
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

        const nextSurface = { root, components, data: data ?? prevData };
        const json = serializeA2UI(nextSurface as any);
        const next = store.write(t, cur.id, title, json, 'a2ui', { actor: actorFor(cfg), baseVersion: base_version });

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
          data: z.record(z.string(), z.unknown()).optional(),
          base_version: baseVersionArg
        })
      }
    ),
    tool(
      safe(async ({ title, html, replace, author }, cfg) => {
        const content = validateHtml(html);
        const t = taskOf(cfg);
        const fills = guardReplace(t, title, 'html', replace, 'html_update or artifact_edit');
        const before = store.list(t).length;
        const a = store.create(t, title, content, 'html', creating(cfg, t, author, fills));
        const made = store.list(t).length > before;

        return `${made ? 'Created' : 'Replaced'} canvas #${a.id} "${a.title}" (version ${a.version}). Link it in chat or a doc with ${htmlLinkMarker(a.id, a.title)} on its own line.`;
      }),
      {
        name: 'html_create',
        description:
          'Create a standalone Canvas rendered in a sandboxed iframe with a strict CSP (no network access, no external CDNs, no remote images/fonts). Use this for bespoke visual designs: custom landing pages, marketing heroes, brand explorations, custom CSS layouts, inline SVG art, and interactive prototypes with vanilla JS. Always inline all CSS (<style>), SVG icons, and JS (<script>); use system font stacks. For structured, theme-consistent product wireframes, forms, or dashboards—or UI embedded directly inside a doc or chat—prefer a2ui_create or fenced ```a2ui blocks instead. Link it in chat or inside a doc with [[html:<id>|<title>]] on its own line; chat renders a compact link and docs render a preview card.',
        schema: z.object({
          title: z.string().describe('Short mockup title'),
          replace: replaceArg,
          author: authorArg,
          html: z.string().describe('Self-contained HTML document (or fragment) with inline CSS/SVG and optional vanilla JS. No external URLs or CDNs.')
        })
      }
    ),
    tool(
      safe(async ({ artifact_id, title, html, base_version }, cfg) => {
        const t = taskOf(cfg);
        const cur = store.resolve(t, artifact_id);
        if (!cur) {
          throw new Error('There is no canvas artifact yet. Call html_create first.');
        }

        if (cur.kind !== 'html') {
          throw new Error(`Artifact #${cur.id} "${cur.title}" is a ${cur.kind}, not a canvas.`);
        }

        pageRule(cfg, cur.id);
        const next = store.write(t, cur.id, title, validateHtml(html), 'html', { actor: actorFor(cfg), baseVersion: base_version });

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
    ),
    tool(
      safe(async ({ artifact_id, part }, cfg) => {
        if (!claims) {
          throw new Error('Claims are not available here.');
        }

        const a = store.resolve(taskOf(cfg), artifact_id);
        if (!a) {
          throw new Error('There is no artifact with that id in this chat.');
        }

        const c = claims.store.claim(a.id, part.trim(), actorFor(cfg), CLAIM_TTL_MS);
        claims.changed(taskOf(cfg));

        return `Claimed ${c.part} of #${a.id} "${a.title}" until ${new Date(c.expiresAt).toTimeString().slice(0, 5)}. Release it with artifact_release when done.`;
      }),
      {
        name: 'artifact_claim',
        description:
          'Say you are working on one part of an artifact: heading:<heading text> for a document section, slide:<number>, range:<Sheet>!<A1:C9> for a spreadsheet, node:<id> for a flow node, or page for a whole canvas or surface. The claim lasts ten minutes unless renewed. Claiming a part another member holds is refused.',
        schema: z.object({ artifact_id: idArg, part: z.string().min(1) })
      }
    ),
    tool(
      safe(async ({ artifact_id, part }, cfg) => {
        if (!claims) {
          throw new Error('Claims are not available here.');
        }

        const a = store.resolve(taskOf(cfg), artifact_id);
        if (!a) {
          throw new Error('There is no artifact with that id in this chat.');
        }

        claims.store.release(a.id, part.trim(), actorFor(cfg));
        claims.changed(taskOf(cfg));

        return `Released ${part.trim()} of #${a.id}.`;
      }),
      {
        name: 'artifact_release',
        description: 'Give up a claim you made with artifact_claim, once your change to that part is saved.',
        schema: z.object({ artifact_id: idArg, part: z.string().min(1) })
      }
    ),
    tool(
      safe(async (_i, cfg) => {
        const l = store.list(taskOf(cfg));

        return l.length ? l.map((d) => `#${d.id} [${d.kind}] "${d.title}" (version ${d.version}${byLine(d)})`).join('\n') : 'There are no artifacts yet.';
      }),
      {
        name: 'artifact_list',
        description: "List this chat's artifacts with their ids, kinds (doc, flow, a2ui, html, or office for Word, Excel and PowerPoint files), and titles.",
        schema: z.object({})
      }
    ),
    tool(
      safe(async ({ artifact_id }, cfg) => {
        const t = taskOf(cfg);
        const a = store.resolve(t, artifact_id);
        if (!a) {
          return 'There is no artifact yet.';
        }

        const note =
          a.kind === 'office' ? ` — text of a ${String(a.format).toUpperCase()} file; change the file with the office_*, pptx_* and xlsx_write tools` : '';
        const live = claims ? claims.store.list(a.id) : [];
        const lines = live.map(
          (c) => `Being edited: ${c.part.replace(/^heading:/, '')} by ${claimName(c.actor)} (until ${new Date(c.expiresAt).toTimeString().slice(0, 5)}).`
        );
        const head = `# artifact #${a.id} "${a.title}" (version ${a.version}${byLine(a)})${note}`;

        return `${head}${lines.length ? `\n${lines.join('\n')}` : ''}\n\n${a.markdown}`;
      }),
      {
        name: 'artifact_read',
        description: 'Read an artifact, including any edits the user made. Do this before editing it.',
        schema: z.object({ artifact_id: idArg })
      }
    ),
    tool(
      safe(async ({ artifact_id }, cfg) => {
        const t = taskOf(cfg);
        const a = store.resolve(t, artifact_id);
        if (!a) {
          return 'There is no artifact yet.';
        }

        if (a.kind !== 'doc') {
          throw new Error(`Artifact #${a.id} "${a.title}" is a ${a.kind} artifact; only documents can be linted.`);
        }

        const found = await lintDoc(a.markdown, store.list(t));

        return found.length
          ? `Artifact #${a.id} "${a.title}" (version ${a.version}):\n${formatFindings(found)}`
          : `No problems found in artifact #${a.id} "${a.title}" (version ${a.version}).`;
      }),
      {
        name: 'artifact_lint',
        description:
          'Check a document artifact for faulty syntax: Mermaid diagrams that do not parse, unclosed code fences, broken or misplaced [[flow:]], [[a2ui:]] and [[html:]] links, unsupported blocks, table rows with extra cells, and sections still pending. artifact_create, artifact_section and artifact_edit already report these, so use this after the user has edited the document or when asked to check it.',
        schema: z.object({ artifact_id: idArg })
      }
    ),
    tool(
      safe(async ({ artifact_id, old_text, new_text }, cfg) => {
        const t = taskOf(cfg);
        const a = store.edit(t, artifact_id, old_text, new_text, { actor: actorFor(cfg) });
        const link =
          a.kind === 'flow'
            ? flowLinkMarker(a.id, a.title)
            : a.kind === 'a2ui'
              ? a2uiLinkMarker(a.id, a.title)
              : a.kind === 'html'
                ? htmlLinkMarker(a.id, a.title)
                : docLinkMarker(a.id, a.title);

        return `Artifact #${a.id} updated to version ${a.version}. Link it in chat with ${link} on its own line.${await lintNote(t, a)}`;
      }),
      {
        name: 'artifact_edit',
        description:
          "Replace one exact piece of an artifact's text with new text. old_text must appear exactly once; include surrounding text if needed. To append, replace the last line with itself plus the new content. When linking the updated document in chat, use [[doc:<id>|<title>]] alone on a line.",
        schema: z.object({ artifact_id: idArg, old_text: z.string(), new_text: z.string() })
      }
    ),
    tool(
      safe(async ({ artifact_id, title }, cfg) => {
        const t = taskOf(cfg);
        const cur = store.resolve(t, artifact_id);
        if (!cur) {
          return 'There is no artifact to rename.';
        }

        const a = store.rename(t, cur.id, title, { actor: actorFor(cfg) });

        return `Renamed artifact #${a.id} to "${a.title}".`;
      }),
      {
        name: 'artifact_rename',
        description:
          "Rename an artifact of any kind (document, flow, visual, canvas, Excel, PowerPoint) without changing its content. Refused if another artifact of the same kind already has that name. A document's first heading is renamed with it.",
        schema: z.object({ artifact_id: idArg, title: z.string().describe('The new name, up to 120 characters') })
      }
    ),
    tool(
      safe(async (_i, cfg) => {
        const t = taskOf(cfg);

        return comments.describeOpen(t, titles(t));
      }),
      {
        name: 'artifact_comments',
        description:
          "List the open comment threads on all of this chat's artifacts: thread id, which artifact, the quoted text each is about, and the conversation. Check this when the user mentions a comment. On a spreadsheet the quote is the cell or range the comment is on, such as Sheet1!B2 or 'Q3 Sales'!A1:C4: read those cells with office_read, and when asked to change them, do it with xlsx_write before replying. On a presentation the quote is the slide, like Slide 3: read it with office_read and change it with pptx_edit or pptx_replace_slide.",
        schema: z.object({})
      }
    ),
    tool(
      safe(async ({ id, text }, cfg) => {
        comments.reply(taskOf(cfg), id, text, actorFor(cfg));

        return `Replied on comment #${id}.`;
      }),
      {
        name: 'artifact_comment_reply',
        description: 'Reply in a comment thread, for example to explain what you changed or to answer a question.',
        schema: z.object({ id: z.number().describe('Thread id from artifact_comments'), text: z.string() })
      }
    ),
    tool(
      safe(async ({ id }, cfg) => {
        comments.resolve(taskOf(cfg), id, true);

        return `Resolved comment #${id}.`;
      }),
      {
        name: 'artifact_comment_resolve',
        description: 'Mark a comment thread resolved once you have addressed it. Reply first if the user needs to know what you did.',
        schema: z.object({ id: z.number() })
      }
    ),
    tool(
      safe(async ({ artifact_id, quote, text }, cfg) => {
        const t = taskOf(cfg);
        const a = store.resolve(t, artifact_id);
        if (!a) {
          return 'There is no artifact to comment on. Create one first.';
        }

        const c = comments.add(t, a.id, quote, text, actorFor(cfg));

        return `Added comment #${c.id} on artifact #${a.id}.`;
      }),
      {
        name: 'artifact_comment_add',
        description:
          'Leave a comment on a passage of an artifact, for review feedback or a question for the user. quote is the exact passage as it appears in the text; for a spreadsheet it is the cell or range, like Sheet1!B2, and for a presentation the slide, like Slide 3.',
        schema: z.object({ artifact_id: idArg, quote: z.string(), text: z.string() })
      }
    )
  ];
}
