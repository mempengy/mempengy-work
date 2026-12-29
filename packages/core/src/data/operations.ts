// Every operation on the core's data, named once. The type fails the build when a method of a family has no entry here, or an entry is
// left behind after its method is removed.
import { z } from 'zod';
import { read, write, type OperationTable } from './operation-table';
import type { CoreData } from './types';

/** Lengths that are far above anything the app makes, and far below what would hurt the database. */
const id = z.string().min(1).max(200);
const actor = z.custom<`agent:${string}` | 'user' | 'persona'>((value) => typeof value === 'string' && value.length > 0 && value.length <= 200);
const part = z.string().max(2000);
/** Empty for a part that is not a block. */
const blockId = z.string().max(200);
const rowId = z.number().int().nonnegative();
const time = z.number().nonnegative();
const count = z.number().int().nonnegative();
const actors = z.array(actor).max(1000);
const wait = z.strictObject({ artifactId: rowId, part, blockId, actor });

const words = z.string().max(1_000_000);
const quoteAnchor = z.strictObject({ prefix: z.string().max(10_000), suffix: z.string().max(10_000), offset: count, copies: count });
/** A file comment's pin is its file kind's own, so only its being JSON is checked here; the request's length bounds it. */
const fileAnchor = z.record(z.string(), z.json());
const newComment = z.strictObject({ quote: words, body: words, author: actor, anchor: quoteAnchor.optional(), pin: fileAnchor.optional() });

const tree = z.string().max(200).nullable();
const turnTrees = z.strictObject({
  start: tree.optional(),
  end: tree.optional(),
  root: z.string().max(10_000).optional(),
  folders: z.record(z.string().max(10_000), z.strictObject({ start: tree, end: tree })).optional()
});
const scope = id.nullable().optional();
const transcriptSearch = z.strictObject({
  projectId: scope,
  workspaceId: scope,
  parentThreadId: scope,
  threadId: scope,
  includeInternal: z.boolean().optional(),
  limit: z.number().int().positive().max(1000).optional()
});

const name = z.string().max(10_000);
const path = z.string().max(10_000);
const paths = z.array(path).max(100);

const usageCall = z.strictObject({
  threadId: id.nullable(),
  provider: id,
  model: z.string().max(500),
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  reported: z.boolean()
});

export const CORE_OPERATIONS: OperationTable<CoreData> = {
  'usage.record': write(z.tuple([usageCall, time.optional()])),
  'usage.spentBy': read(z.tuple([z.array(id).max(1000), time])),
  'usage.byModel': read(z.tuple([id])),
  'usage.daily': read(z.tuple([z.number(), time.optional()])),

  'claims.list': read(z.tuple([rowId])),
  'claims.lapsingHolders': read(z.tuple([time])),
  'claims.renew': write(z.tuple([actor, rowId.optional()])),
  'claims.claim': write(z.tuple([z.strictObject({ artifactId: rowId, part, blockId, actor, ttlMs: time }), actors])),
  'claims.release': write(z.tuple([z.strictObject({ artifactId: rowId, part, actor, blockId: blockId.optional() }), actors])),
  'claims.releaseAll': write(z.tuple([actor, actors])),
  'claims.releaseIn': write(z.tuple([z.array(rowId).max(10_000), actor, actors])),
  'claims.follow': write(z.tuple([rowId, actors])),
  'claims.joinLine': write(z.tuple([wait, actor, actors])),
  'claims.leaveLine': write(z.tuple([actor, rowId.nullable().optional(), part.optional()])),
  'claims.waitsOf': read(z.tuple([actor])),
  'claims.holdersAhead': read(z.tuple([actor, actors])),

  'comments.list': read(z.tuple([id, rowId.optional()])),
  'comments.add': write(z.tuple([id, rowId, newComment]), 3_000_000),
  'comments.setAnchor': write(z.tuple([id, rowId, quoteAnchor, words])),
  'comments.setPin': write(z.tuple([id, rowId, fileAnchor, words.optional()])),
  'comments.reply': write(z.tuple([id, rowId, words, actor]), 3_000_000),
  'comments.move': write(z.tuple([id, rowId, words])),
  'comments.resolveByAgent': write(z.tuple([id, rowId])),
  'comments.resolve': write(z.tuple([id, rowId, z.boolean()])),
  'comments.delete': write(z.tuple([id, rowId])),
  'comments.copyThread': write(z.tuple([id, id, z.array(z.tuple([rowId, rowId])).max(10_000)])),

  'transcripts.append': write(z.tuple([id, z.strictObject({ kind: z.enum(['user', 'event']), json: z.string().max(50_000_000), at: time })]), 60_000_000),
  'transcripts.setTurnTrees': write(z.tuple([rowId, turnTrees])),
  'transcripts.turnOf': read(z.tuple([rowId])),
  'transcripts.latestUserItem': read(z.tuple([id])),
  'transcripts.turnsFrom': read(z.tuple([id, z.number().int()])),
  'transcripts.trailingCompactionCut': read(z.tuple([id])),
  'transcripts.userRow': read(z.tuple([id, z.number().int()])),
  'transcripts.focusAfter': read(z.tuple([id, z.number().int()])),
  'transcripts.truncateFromItem': write(z.tuple([id, rowId])),
  'transcripts.has': read(z.tuple([id, z.string().max(1000)])),
  'transcripts.rename': write(z.tuple([id, z.array(z.tuple([id, id])).max(10_000)])),
  'transcripts.load': read(z.tuple([id])),
  'transcripts.orphanedRuns': read(z.tuple([])),
  'transcripts.search': read(z.tuple([words, rowId])),
  'transcripts.searchScoped': read(z.tuple([words, transcriptSearch])),
  'transcripts.mentions': read(z.tuple([id])),
  'transcripts.copy': write(z.tuple([id, id, rowId.optional()])),

  'projects.seed': write(z.tuple([])),
  'projects.tree': read(z.tuple([])),
  'projects.get': read(z.tuple([id])),
  'projects.createWorkspace': write(z.tuple([name])),
  'projects.renameWorkspace': write(z.tuple([id, name])),
  'projects.deleteWorkspace': write(z.tuple([id])),
  'projects.createProject': write(
    z.tuple([
      z.strictObject({
        workspaceId: id,
        name,
        instructions: words,
        folderPath: path.nullable(),
        mode: z.enum(['work', 'code']),
        extraFolders: paths
      })
    ]),
    3_000_000
  ),
  'projects.updateProject': write(
    z.tuple([
      id,
      z.strictObject({
        name: name.optional(),
        instructions: words.optional(),
        folderPath: path.nullable().optional(),
        extraFolders: paths.optional(),
        workspaceId: id.optional(),
        allowedCommands: z.array(z.string().max(10_000)).max(1000).optional()
      })
    ]),
    3_000_000
  ),
  'projects.deleteProject': write(z.tuple([id])),
  'projects.allowCommand': write(z.tuple([id, z.string().max(10_000)])),
  'projects.placeOf': read(z.tuple([id]))
};
