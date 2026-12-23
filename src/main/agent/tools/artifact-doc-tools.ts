import { tool } from 'langchain';
import { z } from 'zod';
import { buildOutline, fillSection, pendingCount } from '../../../shared/outline';
import { docLinkMarker } from '../../../shared/doc-link';
import { safe } from './tool-helpers';
import { formatFindings, lintDoc } from '../office/doc-lint';
import { authorArg, replaceArg, baseVersionArg, idArg } from './artifact-args';
import type { ArtifactSession } from './artifact-session';
import { linkMarkerFor, renameNote } from './artifact-session';

function artifactCreateTool(session: ArtifactSession) {
  const { store, taskOf, lintNote, guardReplace, creating, claimGuard } = session;

  return tool(
    safe(async ({ title, markdown, outline, replace, base_version, author }, cfg) => {
      if (!markdown && !outline?.length) {
        throw new Error('Give either an outline or the full markdown.');
      }

      const body = markdown ?? buildOutline(title, outline!);
      const taskId = taskOf(cfg);
      const fills = guardReplace(taskId, { title, kind: 'doc', replace, edit: 'artifact_edit or artifact_section' });
      const before = store.list(taskId).length;
      const same = store.list(taskId).find((other) => other.kind === 'doc' && other.title.toLowerCase() === title.trim().toLowerCase());
      const guard = same && claimGuard(cfg, same.id);
      const artifact = store.create(taskId, title, body, { kind: 'doc', ...creating(cfg, taskId, author, fills), baseVersion: base_version, guard });
      const made = store.list(taskId).length > before;
      const left = pendingCount(artifact.markdown);

      return `${made ? 'Created' : 'Replaced'} artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}). If you link this document in chat, put ${docLinkMarker(artifact.id, artifact.title)} alone on a line.${left ? ` ${left} sections are pending: write them one by one with artifact_section.` : ''}${await lintNote(taskId, artifact)}`;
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
  );
}

function artifactSectionTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, lintNote, claimGuard } = session;

  return tool(
    safe(async ({ artifact_id, heading, markdown }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = store.resolve(taskId, artifact_id);
      if (!artifact) {
        throw new Error('There is no artifact yet.');
      }

      const guard = claimGuard(cfg, artifact.id);
      const next = store.write(taskId, artifact.id, { markdown: fillSection(artifact.markdown, heading, markdown), actor: actorFor(cfg), guard });
      const left = pendingCount(next.markdown);

      return `Wrote "${heading}" in artifact #${next.id} (version ${next.version}).${renameNote(artifact.title, next.title)} Link it in chat with ${docLinkMarker(next.id, next.title)} on its own line. ${left ? `${left} sections still pending.` : 'No sections pending.'}${await lintNote(taskId, next)}`;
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
  );
}

function artifactListTool(session: ArtifactSession) {
  const { store, taskOf, byLine } = session;

  return tool(
    safe(async (_i, cfg) => {
      const docs = store.list(taskOf(cfg));

      return docs.length
        ? docs.map((doc) => `#${doc.id} [${doc.kind}] "${doc.title}" (version ${doc.version}${byLine(doc)})`).join('\n')
        : 'There are no artifacts yet.';
    }),
    {
      name: 'artifact_list',
      description: "List this chat's artifacts with their ids, kinds (doc, flow, a2ui, html, or office for Word, Excel and PowerPoint files), and titles.",
      schema: z.object({})
    }
  );
}

function artifactReadTool(session: ArtifactSession) {
  const { store, claims, taskOf, claimName, byLine } = session;

  return tool(
    safe(async ({ artifact_id }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = store.resolve(taskId, artifact_id);
      if (!artifact) {
        return 'There is no artifact yet.';
      }

      const note =
        artifact.kind === 'office'
          ? ` — text of a ${String(artifact.format).toUpperCase()} file; change the file with the office_*, pptx_* and xlsx_write tools`
          : '';
      const live = claims ? claims.store.list(artifact.id) : [];
      const lines = live.map(
        (claim) =>
          `Being edited: ${claim.part.replace(/^heading:/, '')} by ${claimName(claim.actor)} (until ${new Date(claim.expiresAt).toTimeString().slice(0, 5)}).`
      );
      const head = `# artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}${byLine(artifact)})${note}`;

      return `${head}${lines.length ? `\n${lines.join('\n')}` : ''}\n\n${artifact.markdown}`;
    }),
    {
      name: 'artifact_read',
      description:
        "Read an artifact, including any edits the user made. Do this before editing it. A document's first # line is its name: there is no separate title.",
      schema: z.object({ artifact_id: idArg })
    }
  );
}

function artifactLintTool(session: ArtifactSession) {
  const { store, taskOf } = session;

  return tool(
    safe(async ({ artifact_id }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = store.resolve(taskId, artifact_id);
      if (!artifact) {
        return 'There is no artifact yet.';
      }

      if (artifact.kind !== 'doc') {
        throw new Error(`Artifact #${artifact.id} "${artifact.title}" is a ${artifact.kind} artifact; only documents can be linted.`);
      }

      const found = await lintDoc(artifact.markdown, store.list(taskId));

      return found.length
        ? `Artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}):\n${formatFindings(found)}`
        : `No problems found in artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}).`;
    }),
    {
      name: 'artifact_lint',
      description:
        'Check a document artifact for faulty syntax: Mermaid diagrams that do not parse, unclosed code fences, broken or misplaced [[flow:]], [[a2ui:]] and [[html:]] links, unsupported blocks, table rows with extra cells, and sections still pending. artifact_create, artifact_section and artifact_edit already report these, so use this after the user has edited the document or when asked to check it.',
      schema: z.object({ artifact_id: idArg })
    }
  );
}

function artifactEditTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, lintNote, claimGuard } = session;

  return tool(
    safe(async ({ artifact_id, old_text, new_text }, cfg) => {
      const taskId = taskOf(cfg);
      const target = store.resolve(taskId, artifact_id);
      const guard = target ? claimGuard(cfg, target.id) : undefined;
      const artifact = store.edit(taskId, artifact_id, { oldText: old_text, newText: new_text, actor: actorFor(cfg), guard });
      const link = linkMarkerFor(artifact);

      return `Artifact #${artifact.id} updated to version ${artifact.version}.${renameNote(target?.title, artifact.title)} Link it in chat with ${link} on its own line.${await lintNote(taskId, artifact)}`;
    }),
    {
      name: 'artifact_edit',
      description:
        "Replace one exact piece of an artifact's text with new text. old_text must appear exactly once; include surrounding text if needed. To append, replace the last line with itself plus the new content. A document's first # line is its name: there is no separate title, so changing that line renames the artifact. When linking the updated document in chat, use [[doc:<id>|<title>]] alone on a line.",
      schema: z.object({ artifact_id: idArg, old_text: z.string(), new_text: z.string() })
    }
  );
}

function artifactRenameTool(session: ArtifactSession) {
  const { store, taskOf, actorFor } = session;

  return tool(
    safe(async ({ artifact_id, title }, cfg) => {
      const taskId = taskOf(cfg);
      const cur = store.resolve(taskId, artifact_id);
      if (!cur) {
        return 'There is no artifact to rename.';
      }

      const artifact = store.rename(taskId, cur.id, title, { actor: actorFor(cfg) });

      return `Renamed artifact #${artifact.id} to "${artifact.title}".`;
    }),
    {
      name: 'artifact_rename',
      description:
        "Rename an artifact of any kind (document, flow, visual, canvas, Excel, PowerPoint) without changing its content. Names do not have to be unique. A document's first # line is renamed with it.",
      schema: z.object({ artifact_id: idArg, title: z.string().describe('The new name, up to 120 characters') })
    }
  );
}

export function artifactDocTools(session: ArtifactSession) {
  return [
    artifactCreateTool(session),
    artifactSectionTool(session),
    artifactListTool(session),
    artifactReadTool(session),
    artifactLintTool(session),
    artifactEditTool(session),
    artifactRenameTool(session)
  ];
}
