import { tool } from 'langchain';
import { z } from 'zod';
import { buildOutline, describeOutline, fillSection, pendingCount, readSections } from '../../../shared/outline';
import { docLinkMarker } from '../../../shared/doc-link';
import { artifactKinds } from '../../../shared/artifact-kinds';
import { fileFormats, toolGroupOfFile } from '../../file-engine';
import { safe, type ToolConfig } from './tool-helpers';
import type { TextEdit } from '../../artifact-text-edits';
import { formatFindings, lintDoc } from '../documents/doc-lint';
import { titleArg, authorArg, replaceArg, baseVersionArg, idArg } from './artifact-args';
import type { ArtifactSession } from './artifact-session';
import type { Artifact } from '../../../shared/ipc';
import { linkMarkerFor, renameNote } from './artifact-session';
import { artifactBlockTool } from './artifact-block-tool';
import { fillSectionWrites, readSectionBlocks } from './section-writes';

function artifactCreateTool(session: ArtifactSession) {
  const { store, taskOf, lintNote, guardReplace, creating } = session;

  return tool(
    safe(async ({ title, markdown, outline, replace, base_version, author }, cfg) => {
      if (!markdown && !outline?.length) {
        throw new Error('Give either an outline or the full markdown.');
      }

      const body = markdown ?? buildOutline(title, outline!);
      const taskId = taskOf(cfg);
      const fills = await guardReplace(taskId, { title, kind: 'doc', replace, edit: 'artifact_block or artifact_section' });
      const before = (await store.list(taskId)).length;
      const lost = session.lostComments();
      const artifact = (await store.create(taskId, title, body, {
        kind: 'doc',
        ...creating(cfg, taskId, author, fills),
        baseVersion: base_version,
        onLost: lost.onLost
      }));
      const made = (await store.list(taskId)).length > before;
      const left = pendingCount(artifact.markdown);

      return `${made ? 'Created' : 'Replaced'} artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}). If you link this document in chat, put ${docLinkMarker(artifact.id, artifact.title)} alone on a line.${left ? ` ${left} sections are pending: write them one by one with artifact_section.` : ''}${lost.note()}${await lintNote(taskId, artifact)}`;
    }),
    {
      name: 'artifact_create',
      description:
        'Create an artifact, the deliverable the user reads and edits beside the chat (a report, brief, plan, summary), in GitHub-flavored Markdown: headings, lists, tables, code blocks, bold. Inside docs, draw inline diagrams (flowcharts, sequence, ER, state, class, Gantt) with fenced ```mermaid code blocks. Small contextual visuals never go into docs or chat as fenced code: the visual tool groups that use_tools lists make them (a panel shown in chat, a diagram, a canvas), and each links to its artifact with [[<kind>:<id>|<title>]] on its own line. In chat, link documents with [[doc:<id>|<title>]] and visuals with their matching marker on its own line; these render as compact clickable links. The same visual markers inside documents render as preview cards. Use artifact_create for substantial written output instead of pasting it in chat. A chat can have several artifacts: a new title makes a new one, and a title that already exists for the same kind is refused: change that artifact with its edit or update tool instead. Change a document that exists with artifact_block. For anything longer than a couple of sections, pass an outline instead of markdown: the document appears with every section marked pending, and you then write each section with artifact_section so the user watches it take shape.',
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
      const artifact = (await store.resolve(taskId, artifact_id));
      if (!artifact) {
        throw new Error('There is no artifact yet.');
      }

      const lost = session.lostComments();
      const next =
        artifact.kind === 'doc'
          ? (await store.applyBlocks(taskId, artifact.id, fillSectionWrites(await store.listBlocks(taskId, artifact.id), heading, markdown), {
              actor: actorFor(cfg),
              onLost: lost.onLost
            }))
          : (await store.write(taskId, artifact.id, { markdown: fillSection(artifact.markdown, heading, markdown), actor: actorFor(cfg), onLost: lost.onLost }));
      (await guard.takeChanged(cfg, artifact.markdown, next));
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
      const docs = (await store.list(taskOf(cfg)));

      return docs.length
        ? docs.map((doc) => `#${doc.id} [${doc.kind}] "${doc.title}" (version ${doc.version}${byLine(doc)})`).join('\n')
        : 'There are no artifacts yet.';
    }),
    {
      name: 'artifact_list',
      description: `List this chat's artifacts with their ids, kinds (${artifactKinds().join(', ')}; file is a file of the formats ${fileFormats().join(', ') || 'no feature makes'}), and titles.`,
      schema: z.object({})
    }
  );
}

/** A document as the model reads it: each block with its ID. */
const showBlocks = (blocks: { id: string; text: string }[]) => blocks.map((block) => `[${block.id}] ${block.text}`).join('\n\n');

/** The whole text, or the part of it that was asked for. A document comes as blocks with their IDs, the others as text. */
function partOf(artifact: Artifact, { isOutline, sections }: { isOutline?: boolean; sections?: string[] }, blocks?: { id: string; text: string }[]): string {
  if (!isOutline && !sections?.length) {
    return blocks ? showBlocks(blocks) : artifact.markdown;
  }

  if (artifact.kind !== 'doc' && artifact.kind !== 'file') {
    throw new Error(`Artifact #${artifact.id} "${artifact.title}" is a ${artifact.kind} artifact, which has no sections. Read it without outline or sections.`);
  }

  if (sections?.length) {
    return blocks ? showBlocks(readSectionBlocks(blocks, sections)) : readSections(artifact.markdown, sections);
  }

  return describeOutline(artifact.markdown) || 'There are no headings, so read it without outline.';
}

function artifactReadTool(session: ArtifactSession) {
  const { store, claims, taskOf, claimName, byLine, guard } = session;

  return tool(
    safe(async ({ artifact_id, outline, sections }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = (await store.resolve(taskId, artifact_id));
      if (!artifact) {
        return 'There is no artifact yet.';
      }

      (await guard.renew(cfg, artifact.id));
      const blocks = artifact.kind === 'doc' ? (await store.listBlocks(taskId, artifact.id)) : undefined;
      const text = partOf(artifact, { isOutline: outline, sections }, blocks);
      const note =
        artifact.kind === 'file'
          ? ` — text of a ${String(artifact.format).toUpperCase()} file; change the file with the tools of its group${artifact.format && toolGroupOfFile(artifact.format) ? ` (${toolGroupOfFile(artifact.format)})` : ''}`
          : '';
      const live = claims ? (await claims.store.list(artifact.id)) : [];
      const lines = live.map(
        (claim) => `Being edited: ${claim.part.replace(/^heading:/, '')} by ${claimName(claim.actor)} (${claims!.store.describeEnd(claim)}).`
      );
      const head = `# artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}${blocks ? `, revision ${artifact.revision}` : ''}${byLine(artifact)})${note}`;

      return `${head}${lines.length ? `\n${lines.join('\n')}` : ''}\n\n${text}`;
    }),
    {
      name: 'artifact_read',
      description:
        "Read an artifact, including any edits the user made. Do this before editing it. A document comes as its blocks, each with its [ID] and the document's revision: change it with artifact_block, naming those IDs and passing the revision as base_revision. Read a document whole the first time you need all of it. When you need only a part, or want to see a part again, pass sections; pass outline to find out what is in a long one. A document's first block, a # line, is its name: there is no separate title.",
      schema: z.object({
        artifact_id: idArg,
        outline: z.boolean().optional().describe('Only the headings, each with the length of its section.'),
        sections: z.array(z.string()).optional().describe('Only these sections, by their heading text, subsections included. Name all the ones you need.')
      })
    }
  );
}

function artifactLintTool(session: ArtifactSession) {
  const { store, taskOf } = session;

  return tool(
    safe(async ({ artifact_id }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = (await store.resolve(taskId, artifact_id));
      if (!artifact) {
        return 'There is no artifact yet.';
      }

      if (artifact.kind !== 'doc') {
        throw new Error(`Artifact #${artifact.id} "${artifact.title}" is a ${artifact.kind} artifact; only documents can be linted.`);
      }

      const found = await lintDoc(artifact.markdown, (await store.list(taskId)));

      return found.length
        ? `Artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}):\n${formatFindings(found)}`
        : `No problems found in artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}).`;
    }),
    {
      name: 'artifact_lint',
      description:
        'Check a document artifact for faulty syntax: Mermaid diagrams that do not parse, unclosed code fences, broken or misplaced [[kind:id]] links to other artifacts, unsupported blocks, table rows with extra cells, and sections still pending. artifact_create, artifact_section, artifact_block and artifact_edit already report these, so use this after the user has edited the document or when asked to check it.',
      schema: z.object({ artifact_id: idArg })
    }
  );
}

/** The edits of a call. */
function editsOf(edits: { old_text: string; new_text: string }[] = []): TextEdit[] {
  if (!edits.length) {
    throw new Error('Give edits: a list of { old_text, new_text }.');
  }

  return edits.map((edit) => ({ oldText: edit.old_text, newText: edit.new_text }));
}

function artifactEditTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, lintNote, guard } = session;

  return tool(
    safe(async ({ artifact_id, edits: given }: { artifact_id?: number; edits?: { old_text: string; new_text: string }[] }, cfg: ToolConfig) => {
      const edits = editsOf(given);
      const taskId = taskOf(cfg);
      const target = (await store.resolve(taskId, artifact_id));
      const lost = session.lostComments();
      const written = { edits, actor: actorFor(cfg), onLost: lost.onLost };
      const artifact = (await store.edit(taskId, artifact_id, written));
      if (target) {
        (await guard.takeChanged(cfg, target.markdown, artifact));
      }

      const link = linkMarkerFor(artifact);

      return `Artifact #${artifact.id} updated to version ${artifact.version}${edits.length > 1 ? ` with ${edits.length} edits` : ''}.${renameNote(target?.title, artifact.title)} Link it in chat with ${link} on its own line.${lost.note()}${await lintNote(taskId, artifact)}`;
    }),
    {
      name: 'artifact_edit',
      description:
        'Replace exact pieces of the text of a flow, a visual or a canvas (not a document: change a document with artifact_block). Put every change you have for this artifact in one call, as a list of edits, not one call for each. They apply in order, each to the result of the one before; if one fails, none are made. Each old_text must appear exactly once; include surrounding text if needed. To append, replace the last line with itself plus the new content. When linking the updated artifact in chat, use its link marker alone on a line.',
      schema: z.object({
        artifact_id: idArg,
        edits: z
          .array(z.object({ old_text: z.string().describe('The exact text to replace'), new_text: z.string().describe('What to put there') }))
          .max(50)
          .optional()
          .describe('All the changes to make.')
      })
    }
  );
}

function artifactRenameTool(session: ArtifactSession) {
  const { store, taskOf, actorFor } = session;

  return tool(
    safe(async ({ artifact_id, title }, cfg) => {
      const taskId = taskOf(cfg);
      const cur = (await store.resolve(taskId, artifact_id));
      if (!cur) {
        return 'There is no artifact to rename.';
      }

      const artifact = (await store.rename(taskId, cur.id, title, { actor: actorFor(cfg) }));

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
