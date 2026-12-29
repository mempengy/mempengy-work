// Every operation on the core's data, named once. The type fails the build when a method of a family has no entry here, or an entry is
// left behind after its method is removed.
import { z } from 'zod';
import { PERMISSION_MODES, type PermissionMode } from '@mempengy/shared/events';
import { isArtifactKind } from '@mempengy/shared/artifact-kinds';
import type { ArtifactKind } from '@mempengy/shared/ipc';
import { isRemoteGitUrl } from '../git-remote';
import { DEFAULT_REQUEST_LENGTH, read, write, type OperationTable } from './operation-table';
import type { CoreData } from './types';

/**
 * One message or event with all it holds, pasted text and tool results included. Far above what the app makes (a window's request to a
 * server is at most 16 MiB): a limit that is reached loses somebody's work.
 */
const MESSAGE_LENGTH = 100_000_000;
/** One file, far above the 30 MB the app takes. */
const MAX_FILE_BYTES = 150_000_000;
const PERMISSION_MODE_IDS = PERMISSION_MODES.map((mode) => mode.id) as [PermissionMode, ...PermissionMode[]];

/** Lengths that are far above anything the app makes, and far below what would hurt the database. */
const id = z.string().min(1).max(200);
const actor = z.custom<`agent:${string}` | 'user' | 'persona'>((value) => typeof value === 'string' && value.length > 0 && value.length <= 200);
const part = z.string().max(2000);
/** Empty for a part that is not a block. */
const blockId = z.string().max(200);
const rowId = z.number().int().nonnegative();
const checkpointId = z.string().min(1).max(200);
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
const remoteUrl = z.custom<string>(isRemoteGitUrl);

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

const threadMode = z.enum(['work', 'code']);
/** The mode a search looks in. A value that is no mode finds nothing, as it did before there was anything to check it against. */
const searchedMode = z.custom<'work' | 'code'>((value) => typeof value === 'string' && value.length <= 20);
const permission = z.enum(PERMISSION_MODE_IDS);
const sideSource = z.strictObject({ type: z.enum(['chat', 'doc', 'general']), label: words, quote: words });
const attachment = z.strictObject({ id, name, kind: z.enum(['image', 'text', 'document']), mime: name, size: count });
/** Messages typed while the agent is busy: as long as what a person can paste. */
const queue = z.strictObject({
  items: z.array(z.strictObject({ id, text: z.string().max(MESSAGE_LENGTH), attachments: z.array(attachment).max(100), to: id.optional() })).max(1000),
  paused: z.boolean()
});
const newChat = z.strictObject({
  title: name,
  titleSource: z.enum(['default', 'provisional', 'generated', 'user']),
  workspace: path.nullable(),
  model: z.string().max(500),
  projectId: id.nullable(),
  parentId: id.nullable(),
  workspaceId: id.nullable(),
  mode: threadMode,
  permission: permission.nullable(),
  sandbox: z.boolean().nullable()
});
const chatFork = z.strictObject({
  title: name,
  titleSource: z.enum(['default', 'provisional', 'generated', 'user']),
  parentId: id.nullable(),
  items: z.strictObject({ beforeItemId: rowId.optional() }).optional(),
  upToCheckpointId: checkpointId.nullable().optional(),
  hasDocuments: z.boolean().optional(),
  sideSource: sideSource.optional()
});
const chatFilter = z.strictObject({
  projectId: scope,
  workspaceId: scope,
  parentThreadId: scope,
  includeInternal: z.boolean().optional(),
  limit: z.number().int().positive().max(10_000).optional()
});

/** A document or file's text, in characters. */
const documentText = z.string().max(MESSAGE_LENGTH);
/** The bytes of a file: far above what is taken, which is checked where it is taken (30 MB for Office files and documents). */
const bytes = z.custom<Uint8Array>((value) => value instanceof Uint8Array && value.byteLength <= MAX_FILE_BYTES);
const storedBlock = z.strictObject({ id, position: z.string().max(100_000), text: documentText, tight: z.boolean(), changedIn: count });
const blocks = z.array(storedBlock).max(1_000_000);
const file = z.strictObject({ bytes, filename: name, contentType: name });
const nullableName = name.nullable();
const artifactKind = z.custom<ArtifactKind>(isArtifactKind);
const editStamp = { updatedAt: time, editor: actor, editorName: nullableName };
const newArtifact = z.strictObject({
  ...editStamp,
  title: name,
  kind: artifactKind,
  format: id.optional(),
  markdown: documentText,
  blocks,
  file: file.optional(),
  actor,
  author: actor,
  authorName: nullableName
});
const artifactBase = z.strictObject({ version: count, revision: count, fileKey: name.nullable() });
const artifactChange = z.strictObject({
  set: z.strictObject({
    updatedAt: time.optional(),
    editor: actor.optional(),
    editorName: nullableName.optional(),
    title: name.optional(),
    markdown: documentText.optional(),
    kind: artifactKind.optional(),
    version: count.optional(),
    revision: count.optional(),
    actor: actor.optional(),
    author: actor.optional(),
    authorName: nullableName.optional(),
    isUserEdited: z.boolean().optional()
  }),
  blocks: blocks.optional(),
  file: file.optional(),
  isSnapshot: z.boolean().optional()
});
/** A whole document with its blocks, or a file, as a request carries it. */
const ARTIFACT_LENGTH = 3 * MESSAGE_LENGTH;

/** A part of a chat's saved graph state: a checkpoint, a write or a message. */
const stateBytes = z.custom<Uint8Array>((value) => value instanceof Uint8Array && value.byteLength <= MESSAGE_LENGTH);
const messageHash = z.string().min(1).max(64);
const holds = z.array(messageHash).max(1_000_000).nullable();
/** Empty for the root graph; a subgraph's is its path in it. */
const namespace = z.string().max(2000);
const storedCheckpoint = z.strictObject({
  ns: namespace,
  id: checkpointId,
  parent: checkpointId.nullable(),
  checkpoint: stateBytes,
  metadata: stateBytes,
  holds
});
const storedWrite = z.strictObject({
  ns: namespace,
  checkpointId,
  taskId: id,
  index: z.number().int(),
  channel: z.string().max(2000),
  value: stateBytes,
  path: z.string().max(10_000),
  holds
});
const storedMessages = z.array(z.strictObject({ hash: messageHash, message: stateBytes })).max(1_000_000);
/** A step with all its messages, when a whole history is sent at once. */
const STATE_LENGTH = 5 * MESSAGE_LENGTH;

export const CORE_OPERATIONS: OperationTable<CoreData> = {
  'checkpoints.load': read(z.tuple([id])),
  'checkpoints.head': read(z.tuple([id])),
  'checkpoints.save': write(z.tuple([id, storedCheckpoint, storedMessages]), STATE_LENGTH),
  'checkpoints.saveWrites': write(z.tuple([id, z.array(storedWrite).max(10_000), storedMessages]), STATE_LENGTH),
  'checkpoints.delete': write(z.tuple([id])),

  'artifacts.list': read(z.tuple([id])),
  'artifacts.read': read(z.tuple([id, rowId.optional()])),
  'artifacts.create': write(z.tuple([id, newArtifact]), ARTIFACT_LENGTH),
  'artifacts.save': write(z.tuple([id, rowId, artifactBase, artifactChange]), ARTIFACT_LENGTH),
  'artifacts.remove': write(z.tuple([id, rowId])),
  'artifacts.versions': read(z.tuple([id, rowId])),
  'artifacts.version': read(z.tuple([id, rowId, rowId])),
  'artifacts.textAt': read(z.tuple([id, rowId, count])),
  'artifacts.bytes': read(z.tuple([id, rowId, rowId.optional()])),
  'artifacts.search': read(z.tuple([words, searchedMode, z.number().int().positive().max(1000)])),
  'artifacts.allDocuments': read(z.tuple([])),

  'attachments.add': write(z.tuple([name, name, bytes]), 2 * MAX_FILE_BYTES),
  'attachments.meta': read(z.tuple([id])),
  'attachments.bytes': read(z.tuple([id])),
  'attachments.remove': write(z.tuple([id])),

  'threads.get': read(z.tuple([id])),
  'threads.create': write(z.tuple([newChat])),
  'threads.directory': read(z.tuple([])),
  'threads.list': read(z.tuple([])),
  'threads.page': read(z.tuple([z.number(), z.number()])),
  'threads.searchTitles': read(z.tuple([words, searchedMode])),
  'threads.summary': read(z.tuple([id])),
  'threads.listScoped': read(z.tuple([chatFilter])),
  'threads.sideChats': read(z.tuple([id])),
  'threads.orphanedAgentChats': read(z.tuple([])),
  'threads.meta': read(z.tuple([id])),
  'threads.setQueue': write(z.tuple([id, queue]), 2 * MESSAGE_LENGTH),
  'threads.setUsage': write(z.tuple([id, z.strictObject({ input: z.number(), limit: z.number() }).nullable()])),
  'threads.resourceThreadId': read(z.tuple([id])),
  'threads.sandboxChoice': read(z.tuple([id])),
  'threads.sandboxFollowers': read(z.tuple([id])),
  'threads.hasMode': read(z.tuple([id, id])),
  'threads.move': write(z.tuple([id, id.nullable()])),
  'threads.moveWorkspace': write(z.tuple([id, id.nullable()])),
  'threads.setPlan': write(z.tuple([id, z.boolean()])),
  'threads.setMode': write(z.tuple([id, id, z.boolean()])),
  'threads.setPermission': write(z.tuple([id, permission])),
  'threads.setSandbox': write(z.tuple([id, z.boolean()])),
  'threads.setModel': write(z.tuple([id, z.string().max(500)])),
  'threads.setKind': write(z.tuple([id, id])),
  'threads.canRetitle': read(z.tuple([id])),
  'threads.setGeneratedTitle': write(z.tuple([id, name])),
  'threads.rename': write(z.tuple([id, name])),
  'threads.fork': write(z.tuple([id, chatFork]), 3_000_000),
  'threads.rewind': write(z.tuple([id, z.strictObject({ itemId: rowId, upToCheckpointId: checkpointId.nullable() })])),
  'threads.delete': write(z.tuple([id])),

  'usage.record': write(z.tuple([usageCall, time.optional()])),
  'usage.spentBy': read(z.tuple([z.array(id).max(1000), time])),
  'usage.byModel': read(z.tuple([id])),
  'usage.daily': read(z.tuple([z.number(), z.strictObject({ timeZone: z.string().min(1).max(100), now: time.optional() })])),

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

  'transcripts.append': write(
    z.tuple([
      id,
      z.strictObject({
        kind: z.enum(['user', 'event']),
        json: z.string().max(MESSAGE_LENGTH),
        at: time,
        isActivity: z.boolean().optional(),
        provisionalTitle: name.optional()
      })
    ]),
    // The JSON travels inside JSON, which may escape every character.
    2 * MESSAGE_LENGTH + DEFAULT_REQUEST_LENGTH
  ),
  'transcripts.setTurnTrees': write(z.tuple([rowId, turnTrees])),
  'transcripts.turnOf': read(z.tuple([rowId])),
  'transcripts.latestUserItem': read(z.tuple([id])),
  'transcripts.turnsFrom': read(z.tuple([id, z.number().int()])),
  'transcripts.trailingCompactionCut': read(z.tuple([id])),
  'transcripts.userRow': read(z.tuple([id, z.number().int()])),
  'transcripts.focusAfter': read(z.tuple([id, z.number().int()])),
  'transcripts.has': read(z.tuple([id, z.string().max(1000)])),
  'transcripts.rename': write(z.tuple([id, z.array(z.tuple([id, id])).max(10_000)])),
  'transcripts.load': read(z.tuple([id])),
  'transcripts.search': read(z.tuple([words, rowId])),
  'transcripts.searchScoped': read(z.tuple([words, transcriptSearch])),
  'transcripts.mentions': read(z.tuple([id])),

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
        extraFolders: paths,
        remoteUrl: remoteUrl.nullable().optional()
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
        allowedCommands: z.array(z.string().max(10_000)).max(1000).optional(),
        remoteUrl: remoteUrl.nullable().optional()
      })
    ]),
    3_000_000
  ),
  'projects.deleteProject': write(z.tuple([id])),
  'projects.recordRemoteUrl': write(z.tuple([id, remoteUrl])),
  'projects.allowCommand': write(z.tuple([id, z.string().max(10_000)])),
  'projects.placeOf': read(z.tuple([id]))
};
