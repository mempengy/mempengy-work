import { tool } from 'langchain';
import { z } from 'zod';
import { CLAIM_TTL_MS } from '../../claims';
import { safe } from './tool-helpers';
import { idArg } from './artifact-args';
import { isSamePart, resolvePart } from './claim-rules';
import type { ArtifactSession } from './artifact-session';

function artifactClaimTool(session: ArtifactSession) {
  const { store, claims, taskOf, actorFor } = session;

  return tool(
    safe(async ({ artifact_id, part }, cfg) => {
      if (!claims) {
        throw new Error('Claims are not available here.');
      }

      const artifact = store.resolve(taskOf(cfg), artifact_id);
      if (!artifact) {
        throw new Error('There is no artifact with that id in this chat.');
      }

      const wanted = resolvePart(part, artifact);
      session.assertNoOverlap(cfg, artifact, wanted);
      const claimed = claims.store.claim(artifact.id, wanted, actorFor(cfg), CLAIM_TTL_MS);
      claims.changed(taskOf(cfg));

      return `Claimed ${claimed.part} of #${artifact.id} "${artifact.title}" until ${new Date(claimed.expiresAt).toTimeString().slice(0, 5)}. Release it with artifact_release when done.`;
    }),
    {
      name: 'artifact_claim',
      description:
        'Say you are working on one part of an artifact: heading:<heading text> for a document section, slide:<number>, range:<Sheet>!<A1:C9> for a spreadsheet, node:<id> for a flow node, or page for a whole canvas or surface. The claim lasts ten minutes unless renewed. Claiming a part another member holds is refused.',
      schema: z.object({ artifact_id: idArg, part: z.string().min(1) })
    }
  );
}

function artifactReleaseTool(session: ArtifactSession) {
  const { store, claims, taskOf, actorFor } = session;

  return tool(
    safe(async ({ artifact_id, part }, cfg) => {
      if (!claims) {
        throw new Error('Claims are not available here.');
      }

      const artifact = store.resolve(taskOf(cfg), artifact_id);
      if (!artifact) {
        throw new Error('There is no artifact with that id in this chat.');
      }

      const mine = claims.store.list(artifact.id).filter((claim) => claim.actor === actorFor(cfg));
      const held = mine.find((claim) => isSamePart(claim.part, part.replace(/:\s+/, ':').trim()));
      if (!held) {
        const holding = mine.map((claim) => claim.part).join(', ') || 'nothing';
        throw new Error(`You hold no claim on "${part.trim()}" of #${artifact.id}. You hold: ${holding}.`);
      }

      claims.store.release(artifact.id, held.part, held.actor);
      claims.changed(taskOf(cfg));

      return `Released ${held.part} of #${artifact.id}.`;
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

      return comments.describeOpen(taskId, titles(taskId));
    }),
    {
      name: 'artifact_comments',
      description:
        "List the open comment threads on all of this chat's artifacts: thread id, which artifact, the quoted text each is about, and the conversation. Check this when the user mentions a comment. On a spreadsheet the quote is the cell or range the comment is on, such as Sheet1!B2 or 'Q3 Sales'!A1:C4: read those cells with office_read, and when asked to change them, do it with xlsx_write before replying. On a presentation the quote is the slide, like Slide 3: read it with office_read and change it with pptx_edit or pptx_replace_slide.",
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
        comments.move(taskOf(cfg), id, quote);
      }

      comments.reply(taskOf(cfg), id, text, actorFor(cfg));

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
      comments.resolveByAgent(taskOf(cfg), id);

      return `Resolved comment #${id}.`;
    }),
    {
      name: 'artifact_comment_resolve',
      description:
        "Mark a comment thread that you or another expert started resolved, once it is settled. The user's own threads are theirs to resolve: reply in them with what you did instead.",
      schema: z.object({ id: z.number() })
    }
  );
}

function artifactCommentAddTool(session: ArtifactSession) {
  const { store, comments, taskOf, actorFor, guard } = session;

  return tool(
    safe(async ({ artifact_id, quote, text }, cfg) => {
      const taskId = taskOf(cfg);
      const artifact = store.resolve(taskId, artifact_id);
      if (!artifact) {
        return 'There is no artifact to comment on. Create one first.';
      }

      guard.renew(cfg, artifact.id);
      const comment = comments.add(taskId, artifact.id, { quote, body: text, author: actorFor(cfg) });

      return `Added comment #${comment.id} on artifact #${artifact.id}.`;
    }),
    {
      name: 'artifact_comment_add',
      description:
        'Leave a comment on a passage of an artifact, for review feedback or a question for the user. quote is the exact passage as it appears in the text, long enough to stand in only one place; for a spreadsheet it is the cell or range, like Sheet1!B2, and for a presentation the slide, like Slide 3.',
      schema: z.object({ artifact_id: idArg, quote: z.string(), text: z.string() })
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
