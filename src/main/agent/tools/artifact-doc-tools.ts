import { tool } from 'langchain';
import { z } from 'zod';
import { buildOutline, describeOutline, fillSection, pendingCount, readSections } from '../../../shared/outline';
import { docLinkMarker } from '../../../shared/doc-link';
import { safe, type ToolConfig } from './tool-helpers';
import type { TextEdit } from '../../artifact-text-edits';
import { formatFindings, lintDoc } from '../office/doc-lint';
import { titleArg, authorArg, replaceArg, baseVersionArg, idArg } from './artifact-args';
import type { ArtifactSession } from './artifact-session';
import type { Artifact } from '../../../shared/ipc';
import { linkMarkerFor, renameNote } from './artifact-session';
import { artifactBlockTool } from './artifact-block-tool';
import { fillSectionWrites } from './section-writes';

function artifactCreateTool(session: ArtifactSession) {
  const { store, taskOf, lintNote, guardReplace, creating } = session;

  return tool(
    safe(async ({ title, markdown, outline, replace, base_version, author }, cfg) => {
      if (!markdown && !outline?.length) {
        throw new Error('Give either an outline or the full markdown.');
      }

      const body = markdown ?? buildOutline(title, outline!);
      const taskId = taskOf(cfg);
      const fills = guardReplace(taskId, { title, kind: 'doc', replace, edit: 'artifact_edit or artifact_section' });
      const before = store.list(taskId).length;
      const lost = session.lostComments();
      const artifact = store.create(taskId, title, body, {
        kind: 'doc',
        ...creating(cfg, taskId, author, fills),
        baseVersion: base_version,
        onLost: lost.onLost
      });
      const made = store.list(taskId).length > before;
      const left = pendingCount(artifact.markdown);

      return `${made ? 'Created' : 'Replaced'} artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}). If you link this document in chat, put ${docLinkMarker(artifact.id, artifact.title)} alone on a line.${left ? ` ${left} sections are pending: write them one by one with artifact_section.` : ''}${lost.note()}${await lintNote(taskId, artifact)}`;
    }),
    {
      name: 'artifact_create',
      description:
        'Create an artifact, the deliverable the user reads and edits beside the chat (a report, brief, plan, summary), in GitHub-flavored Markdown: headings, lists, tables, code blocks, bold. Inside docs, draw inline diagrams (flowcharts, sequence, ER, state, class, Gantt) with fenced ```mermaid code blocks. Small contextual visuals never go into docs or chat as fenced code: show one in chat with a2ui_show, and put one inside a doc by creating it with a2ui_create (or a2ui_show plus a2ui_create) and placing [[a2ui:<id>|<title>]] on its own line. For standalone artifacts: use flow_create for pan/zoom node-and-edge diagrams (link with [[flow:<id>|<title>]]), a2ui_create for standalone structured visual artifacts/wireframes (link with [[a2ui:<id>|<title>]]), and html_create for standalone Canvases (bespoke freeform visual designs/prototypes rendered in a sandboxed iframe; link with [[html:<id>|<title>]]). In chat, link documents with [[doc:<id>|<title>]] and visuals with their matching marker on its own line; these render as compact clickable links. The same visual markers inside documents render as preview cards. Use artifact_create for substantial written output instead of pasting it in chat. A chat can have several artifacts: a new title makes a new one, and a title that already exists for the same kind is refused: change that artifact with its edit or update tool instead. Prefer artifact_edit for small changes. For anything longer than a couple of sections, pass an outline instead of markdown: the document appears with every section marked pending, and you then write each section with artifact_section so the user watches it take shape.',
      schema: z.object({
        title: titleArg('Short document title'),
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
  const { store, taskOf, actorFor, lintNote, guard } = session;

  return tool(
    safe(async ({ artifact_id, heading, markdown }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = store.resolve(taskId, artifact_id);
      if (!artifact) {
        throw new Error('There is no artifact yet.');
      }

      const lost = session.lostComments();
      const next =
        artifact.kind === 'doc'
          ? store.applyBlocks(taskId, artifact.id, fillSectionWrites(store.listBlocks(taskId, artifact.id), heading, markdown), {
              actor: actorFor(cfg),
              onLost: lost.onLost
            })
          : store.write(taskId, artifact.id, { markdown: fillSection(artifact.markdown, heading, markdown), actor: actorFor(cfg), onLost: lost.onLost });
      guard.takeChanged(cfg, artifact.markdown, next);
      const left = pendingCount(next.markdown);

      return `Wrote "${heading}" in artifact #${next.id} (version ${next.version}).${renameNote(artifact.title, next.title)} Link it in chat with ${docLinkMarker(next.id, next.title)} on its own line. ${left ? `${left} sections still pending.` : 'No sections pending.'}${lost.note()}${await lintNote(taskId, next)}`;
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

/** The whole text, or the part of it that was asked for. */
function partOf(artifact: Artifact, { isOutline, sections }: { isOutline?: boolean; sections?: string[] }, blocks?: { id: string; text: string }[]): string {
  if (!isOutline && !sections?.length) {
    return blocks ? blocks.map((block) => `[${block.id}] ${block.text}`).join('\n\n') : artifact.markdown;
  }

  if (artifact.kind !== 'doc' && artifact.kind !== 'office') {
    throw new Error(`Artifact #${artifact.id} "${artifact.title}" is a ${artifact.kind} artifact, which has no sections. Read it without outline or sections.`);
  }

  if (sections?.length) {
    return readSections(artifact.markdown, sections);
  }

  return describeOutline(artifact.markdown) || 'There are no headings, so read it without outline.';
}

function artifactReadTool(session: ArtifactSession) {
  const { store, claims, taskOf, claimName, byLine, guard } = session;

  return tool(
    safe(async ({ artifact_id, outline, sections, block_ids }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = store.resolve(taskId, artifact_id);
      if (!artifact) {
        return 'There is no artifact yet.';
      }

      guard.renew(cfg, artifact.id);
      const blocks = block_ids && artifact.kind === 'doc' ? store.listBlocks(taskId, artifact.id) : undefined;
      const text = partOf(artifact, { isOutline: outline, sections }, blocks);
      const note =
        artifact.kind === 'office'
          ? ` — text of a ${String(artifact.format).toUpperCase()} file; change the file with the office_*, pptx_* and xlsx_write tools`
          : '';
      const live = claims ? claims.store.list(artifact.id) : [];
      const lines = live.map(
        (claim) => `Being edited: ${claim.part.replace(/^heading:/, '')} by ${claimName(claim.actor)} (${claims!.store.describeEnd(claim)}).`
      );
      const head = `# artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}${blocks ? `, revision ${artifact.revision}` : ''}${byLine(artifact)})${note}`;

      return `${head}${lines.length ? `\n${lines.join('\n')}` : ''}\n\n${text}`;
    }),
    {
      name: 'artifact_read',
      description:
        "Read an artifact, including any edits the user made. Do this before editing it. Read a document whole the first time you need all of it. When you need only a part, or want to see a part again, pass sections; pass outline to find out what is in a long one. A document's first # line is its name: there is no separate title.",
      schema: z.object({
        artifact_id: idArg,
        outline: z.boolean().optional().describe('Only the headings, each with the length of its section.'),
        sections: z.array(z.string()).optional().describe('Only these sections, by their heading text, subsections included. Name all the ones you need.'),
        block_ids: z.boolean().optional().describe('Show each block of a document with its ID in [brackets], to change blocks with artifact_block.')
      })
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

interface EditArgs {
  edits?: { old_text: string; new_text: string }[];
  old_text?: string;
  new_text?: string;
}

/** The edits of a call, in either form. Chats from before `edits` hold calls with a single old_text, and models repeat what they see. */
function editsOf({ edits = [], old_text, new_text }: EditArgs): TextEdit[] {
  const single = old_text !== undefined && new_text !== undefined ? [{ old_text, new_text }] : [];
  const all = [...edits, ...single];
  if (!all.length) {
    throw new Error('Give edits: a list of { old_text, new_text }.');
  }

  return all.map((edit) => ({ oldText: edit.old_text, newText: edit.new_text }));
}

function artifactEditTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, lintNote, guard } = session;

  return tool(
    safe(async ({ artifact_id, ...args }: EditArgs & { artifact_id?: number }, cfg: ToolConfig) => {
      const edits = editsOf(args);
      const taskId = taskOf(cfg);
      const target = store.resolve(taskId, artifact_id);
      const lost = session.lostComments();
      const written = { edits, actor: actorFor(cfg), onLost: lost.onLost };
      const artifact = store.edit(taskId, artifact_id, written);
      if (target) {
        guard.takeChanged(cfg, target.markdown, artifact);
      }

      const link = linkMarkerFor(artifact);

      return `Artifact #${artifact.id} updated to version ${artifact.version}${edits.length > 1 ? ` with ${edits.length} edits` : ''}.${renameNote(target?.title, artifact.title)} Link it in chat with ${link} on its own line.${lost.note()}${await lintNote(taskId, artifact)}`;
    }),
    {
      name: 'artifact_edit',
      description:
        "Replace exact pieces of an artifact's text with new text. Put every change you have for this artifact in one call, as a list of edits, not one call for each. They apply in order, each to the result of the one before; if one fails, none are made. Each old_text must appear exactly once; include surrounding text if needed. To append, replace the last line with itself plus the new content. A document's first # line is its name: there is no separate title, so changing that line renames the artifact. When linking the updated document in chat, use [[doc:<id>|<title>]] alone on a line.",
      schema: z.object({
        artifact_id: idArg,
        edits: z
          .array(z.object({ old_text: z.string().describe('The exact text to replace'), new_text: z.string().describe('What to put there') }))
          .max(50)
          .optional()
          .describe('All the changes to make. Always use this.'),
        old_text: z.string().optional().describe('Older form for a single change; use edits.'),
        new_text: z.string().optional().describe('Older form for a single change; use edits.')
      })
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
      schema: z.object({ artifact_id: idArg, title: titleArg('The new name, up to 120 characters') })
    }
  );
}

export function artifactDocTools(session: ArtifactSession) {
  return [
    artifactCreateTool(session),
    artifactSectionTool(session),
    artifactBlockTool(session),
    artifactListTool(session),
    artifactReadTool(session),
    artifactLintTool(session),
    artifactEditTool(session),
    artifactRenameTool(session)
  ];
}
