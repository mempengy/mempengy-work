import { describeOpenComments } from '../../comment-text';
import { anchorForFile, commentGuides, commentTargets } from '../../file-engine';
import { tool } from 'langchain';
import { z } from 'zod';
import { CLAIM_TTL_MS, type ClaimRow } from '../../claims';
import type { Identified } from '@mempengy/shared/block-ids';
import { loose } from '@mempengy/shared/block-merge';
import { safe } from './tool-helpers';
import { idArg } from './artifact-args';
import { isSamePart, labelOf, resolvePart } from './claim-rules';
import type { ArtifactSession } from './artifact-session';

function artifactClaimTool(session: ArtifactSession) {
  const { store, claims, taskOf, actorFor } = session;

  return tool(
    safe(async ({ artifact_id, part }, cfg) => {
      if (!claims) {
        throw new Error('Claims are not available here.');
      }

      const artifact = await store.resolve(taskOf(cfg), artifact_id);
      if (!artifact) {
        throw new Error('There is no artifact with that id in this chat.');
      }

      const blocks = artifact.kind === 'doc' ? await store.listBlocks(taskOf(cfg), artifact.id) : [];
      const wanted = resolvePart(part, artifact, blocks);
      const parts = wanted.blockIds.map((blockId) => ({ part: wanted.part, blockId }));
      // All of them or none: every one is checked before any is taken.
      for (const each of parts) {
        await session.assertNoOverlap(cfg, artifact.id, each, blocks);
      }

      const [claimed] = await Promise.all(parts.map((each) => claims.store.claim(artifact.id, each, actorFor(cfg), CLAIM_TTL_MS)));
      claims.changed(taskOf(cfg));

      return `Claimed ${claimed.part} of #${artifact.id} "${artifact.title}" until ${new Date(claimed.expiresAt).toTimeString().slice(0, 5)}. Release it with artifact_release when done.`;
    }),
    {
      name: 'artifact_claim',
      description:
        'Say you are working on one part of an artifact: heading:<heading text> for a document section (add #2 for the second of two with one heading), block:<some of its words> for one paragraph, list item, table or code block, slide:<number>, range:<Sheet>!<A1:C9> for a spreadsheet, node:<id> for a flow node, or page for a whole canvas or surface. The claim lasts ten minutes unless renewed. Claiming a part another member holds is refused.',
      schema: z.object({ artifact_id: idArg, part: z.string().min(1) })
    }
  );
}

/** Whether `wanted` names this claim's block otherwise than by its part. */
function isNamedBy(claim: ClaimRow, wanted: string, blocks: Identified[]): boolean {
  const quote = /^block:\s*([\s\S]+)$/i.exec(wanted)?.[1];
  if (quote) {
    const text = blocks.find((block) => block.id === claim.blockId)?.text ?? '';

    return claim.part.startsWith('block:') && loose(text).toLowerCase().includes(loose(quote).toLowerCase());
  }

  const label = labelOf(claim, blocks);

  return label.includes('#') && isSamePart(label, wanted);
}

function artifactReleaseTool(session: ArtifactSession) {
  const { store, claims, taskOf, actorFor } = session;

  return tool(
    safe(async ({ artifact_id, part }, cfg) => {
      if (!claims) {
        throw new Error('Claims are not available here.');
      }

      const artifact = await store.resolve(taskOf(cfg), artifact_id);
      if (!artifact) {
        throw new Error('There is no artifact with that id in this chat.');
      }

      const mine = (await claims.store.list(artifact.id)).filter((claim) => claim.actor === actorFor(cfg));
      const wanted = part.replace(/:\s+/, ':').trim();
      const blocks = artifact.kind === 'doc' ? await store.listBlocks(taskOf(cfg), artifact.id) : [];
      const held = mine.find((claim) => isSamePart(claim.part, wanted));
      // `heading:Notes#2` gives up one of two sections so headed, and `block:` any words of the paragraph held.
      const one = held ? undefined : mine.find((claim) => isNamedBy(claim, wanted, blocks));
      const released = held ?? one;
      if (!released && (await claims.store.line.leave(artifact.id, actorFor(cfg), wanted))) {
        return `You left the line for ${wanted} of #${artifact.id}.`;
      }

      if (!released) {
        const holding = mine.map((claim) => labelOf(claim, blocks)).join(', ') || 'nothing';
        throw new Error(`You hold no claim on "${part.trim()}" of #${artifact.id}. You hold: ${holding}.`);
      }

      await claims.store.release(artifact.id, released.part, released.actor, one?.blockId);
      claims.changed(taskOf(cfg));

      return `Released ${one ? labelOf(one, blocks) : released.part} of #${artifact.id}.`;
    }),
    {
      name: 'artifact_release',
      description: 'Give up a claim you made with artifact_claim, once your change to that part is saved.',
      schema: z.object({ artifact_id: idArg, part: z.string().min(1) })
    }
  );
}

function artifactCommentsTool(session: ArtifactSession) {
  const { comments, titles, taskOf } = session;

  return tool(
    safe(async (_i, cfg) => {
      const taskId = taskOf(cfg);

      return describeOpenComments(await comments.list(taskId), await titles(taskId));
    }),
    {
      name: 'artifact_comments',
      description: `List the open comment threads on all of this chat's artifacts: thread id, which artifact, the quoted text each is about, and the conversation. Check this when the user mentions a comment. ${commentGuides().join(' ')}`,
      schema: z.object({})
    }
  );
}

function artifactCommentReplyTool(session: ArtifactSession) {
  const { comments, taskOf, actorFor } = session;

  return tool(
    safe(async ({ id, text, quote }, cfg) => {
      // First, so that a wording that cannot be placed stores no reply.
      if (quote?.trim()) {
        await comments.move(taskOf(cfg), id, quote);
      }

      await comments.reply(taskOf(cfg), id, text, actorFor(cfg));

      return `Replied on comment #${id}.`;
    }),
    {
      name: 'artifact_comment_reply',
      description:
        'Reply in a comment thread, for example to explain what you changed or to answer a question. Keep it to a few sentences: longer writing belongs in the document.',
      schema: z.object({
        id: z.number().describe('Thread id from artifact_comments'),
        text: z.string(),
        quote: z
          .string()
          .optional()
          .describe('Only if you rewrote the commented passage of a document: its new wording, exactly as it now stands, so the comment moves to it.')
      })
    }
  );
}

function artifactCommentResolveTool(session: ArtifactSession) {
  const { comments, taskOf } = session;

  return tool(
    safe(async ({ id }, cfg) => {
      await comments.resolveByAgent(taskOf(cfg), id);

      return `Resolved comment #${id}.`;
    }),
    {
      name: 'artifact_comment_resolve',
      description:
        "Mark a comment thread that you or another member started resolved, once it is settled. The user's own threads are theirs to resolve: reply in them with what you did instead.",
      schema: z.object({ id: z.number() })
    }
  );
}

function artifactCommentAddTool(session: ArtifactSession) {
  const { store, comments, taskOf, actorFor, guard } = session;

  return tool(
    safe(async ({ artifact_id, quote, text, target, words }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = await store.resolve(taskId, artifact_id);
      if (!artifact) {
        return 'There is no artifact to comment on. Create one first.';
      }

      await guard.renew(cfg, artifact.id);
      const bytes = artifact.format ? await store.getBytes(taskId, artifact.id) : null;
      const pin = artifact.format && bytes ? await anchorForFile(artifact.format, bytes, { quote, target, words }) : undefined;
      const comment = await comments.add(taskId, artifact.id, { quote, body: text, author: actorFor(cfg), pin });

      return `Added comment #${comment.id} on artifact #${artifact.id}.`;
    }),
    {
      name: 'artifact_comment_add',
      description:
        'Leave a comment on a passage of an artifact, for review feedback or a question for the user. quote is the exact passage as it appears in the text, long enough to stand in only one place; for a file it is the place the file tools name, such as a cell or range, or a slide, with target when it is about one thing there.',
      schema: z.object({
        artifact_id: idArg,
        quote: z.string(),
        text: z.string(),
        target: z
          .string()
          .optional()
          .describe(commentTargets().join(' ') || 'Files only: what in the quote the comment is about, when the file tools name such a thing.'),
        words: z.string().optional().describe('With target: the words in it the comment is about, to point at their line.')
      })
    }
  );
}

export function artifactCollabTools(session: ArtifactSession) {
  return [
    artifactClaimTool(session),
    artifactReleaseTool(session),
    artifactCommentsTool(session),
    artifactCommentReplyTool(session),
    artifactCommentResolveTool(session),
    artifactCommentAddTool(session)
  ];
}
