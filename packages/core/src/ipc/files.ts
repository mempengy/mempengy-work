import type { Deps, Handlers } from './types';
import type { IpcInvoke } from '@mempengy/shared/ipc';
import type { FirstHalves, SecondHalves } from './split';
import { requireDesktop } from './electron-ui';
import { blankFile, textOfFile, untitledFile } from '../file-engine';
import { writeDocx } from '../agent/documents/docx-writer';
import { writeArtifactPdf } from '../export/artifact-pdf';
import { BLANK_DOC } from '@mempengy/shared/blank-doc';
import { installedApps, openInApp, repositoryUrl } from '../folder-actions';
import { copy } from '@mempengy/themes/active';
import { anchorFor } from '../anchor-follow';

const openFolderOf = async ({ rootIfAny }: Pick<Deps, 'rootIfAny'>, threadId: string) => {
  const folder = await rootIfAny(threadId);
  if (!folder) {
    throw new Error(copy.system.openFolderFirst);
  }

  return folder;
};

/** The channels for what can be done with the folder a chat works in. */
const folderHandlers = ({ rootIfAny, projects, threads }: Pick<Deps, 'rootIfAny' | 'projects' | 'threads'>) => {
  const folderOf = (threadId: string) => openFolderOf({ rootIfAny }, threadId);

  return {
    'folder:details': async (_e, threadId) => {
      const folder = await folderOf(threadId);
      const isHere = projects.isHere(folder, threads.cached(threadId)?.workspaceId ?? '');

      return { repositoryUrl: isHere ? await repositoryUrl(folder) : null, apps: installedApps() };
    },
    'folder:openRepository': async (_e, threadId) => {
      const url = await repositoryUrl(await folderOf(threadId));
      if (url) {
        await requireDesktop('Open repository').shell.openExternal(url);
      }
    }
  } satisfies Partial<Handlers>;
};

/** The channels for the files and repository a chat works in. */
const workspaceHandlers = ({
  threads,
  files,
  fileSearch,
  rootIfAny,
  tracker,
  git
}: Pick<Deps, 'threads' | 'files' | 'fileSearch' | 'rootIfAny' | 'tracker' | 'git'>) =>
  ({
    'files:search': (_e, ...[query, mode, currentThreadId]) => fileSearch.find(query, mode, currentThreadId),
    'files:read': (_e, path, threadId) => files.read(path, threadId),
    'files:upload': (_e, path, bytes, threadId) => files.upload(path, bytes, threadId),
    'files:delete': (_e, path, threadId) => files.delete(path, threadId),
    'files:tree': (_e, threadId) => files.tree(threadId),
    'files:changes': async (_e, id) => {
      const root = await rootIfAny(id);
      const taskId = await threads.resourceThreadId(id);

      return root ? tracker.changes(taskId, root) : [];
    },
    'git:state': async (_e, id) => {
      const root = await rootIfAny(id);

      return root ? git.state(root) : null;
    },
    'git:changes': (_e, id) => files.gitChanges(id),
    'files:turnChange': (_e, ...[id, start, end, path]) => files.turnChange(id, start, end, path)
  }) satisfies Partial<Handlers>;

/** The channels for a chat's documents and their comments. */
const documentHandlers = ({ artifacts, comments }: Pick<Deps, 'artifacts' | 'comments'>) =>
  ({
    'artifacts:list': (_e, id) => artifacts.list(id),
    'artifacts:search': (_e, query, mode) => artifacts.search(query, mode),
    'artifacts:get': (_e, id, doc) => artifacts.get(id, doc),
    'artifacts:new': async (_e, id, what) => {
      const made =
        what === 'doc'
          ? await (async () => {
              const title = await artifacts.freeTitle(id, copy.system.files.untitledDocument, 'doc');

              return artifacts.create(id, title, BLANK_DOC, { kind: 'doc', actor: 'user' });
            })()
          : await (async () => {
              const bytes = await blankFile(what);

              return artifacts.createFile(id, await artifacts.freeTitle(id, untitledFile(what), 'file', what), {
                format: what,
                bytes,
                markdown: (await textOfFile(bytes, what)) || '',
                actor: 'user'
              });
            })();
      const summary = (await artifacts.list(id)).find((document) => document.id === made.id);
      if (!summary) {
        throw new Error(copy.system.files.notListed);
      }

      return summary;
    },
    'artifacts:blank': (_e, format) => blankFile(format),
    'artifacts:rename': async (_e, id, doc, title) => {
      await artifacts.rename(id, doc, title, { actor: 'user' });

      return (await artifacts.list(id)).find((document) => document.id === doc)!;
    },
    'artifacts:delete': (_e, id, doc) => artifacts.remove(id, doc),
    'artifacts:save': (_e, ...[id, doc, md, base]) => artifacts.save(id, doc, md, base),
    'artifacts:saveBlocks': (_e, ...[id, doc, operations]) => artifacts.saveBlocks(id, doc, operations),
    'artifacts:holdCursor': (_e, ...[id, doc, cursor]) => artifacts.holdCursor(id, doc, cursor),
    'artifacts:getBytes': (_e, id, doc, version) => artifacts.getBytes(id, doc, version),
    'artifacts:exportDocx': async (_e, id, doc) => {
      const artifact = await artifacts.get(id, doc);

      return artifact?.kind === 'doc' ? writeDocx(artifact.markdown, 'uint8array') : null;
    },
    'artifacts:exportPdf': async (_e, id, doc) => {
      const artifact = await artifacts.get(id, doc);
      const bytes = await artifacts.getBytes(id, doc);

      return writeArtifactPdf(artifact, () => bytes);
    },
    'artifacts:saveBytes': async (_e, ...[id, doc, bytes, byUser]) => {
      const artifact = await artifacts.get(id, doc);
      // If the engine cannot read the file, keep the old text rather than blanking it.
      const text = artifact?.kind === 'file' && artifact.format ? (await textOfFile(bytes, artifact.format)) || undefined : undefined;
      await artifacts.saveBytes(id, doc, { bytes, markdown: text, byUser });
    },
    'artifacts:versions': (_e, id, doc) => artifacts.versions(id, doc),
    'artifacts:restore': (_e, id, doc, version) => artifacts.restore(id, doc, version, { actor: 'user' }),
    'comments:list': (_e, id, doc) => comments.list(id, doc),
    'comments:pin': async (_e, id, commentId, spot) => {
      const comment = (await comments.list(id)).find((candidate) => candidate.id === commentId && candidate.parentId === null);
      const placed = comment && (await anchorFor(artifacts, id, comment.docId, spot));
      if (placed) {
        await comments.setPin(id, commentId, placed.anchor, placed.quote);
      }
    },
    'comments:resolve': (_e, id, commentId, isResolved) => comments.resolve(id, commentId, isResolved),
    'comments:anchor': (_e, ...[id, commentId, anchor, quote]) => comments.setAnchor(id, commentId, anchor, quote)
  }) satisfies Partial<Handlers>;

/** The `files` channels that need stored data only: the chats' documents and comments. */
export const documentDataHandlers = documentHandlers;

/** The `files` channels that need the chat's folder. */
export const filesWorkingHandlers = (deps: Pick<Deps, 'rootIfAny' | 'projects' | 'threads' | 'files' | 'fileSearch' | 'tracker' | 'git'>) =>
  ({ ...folderHandlers(deps), ...workspaceHandlers(deps) }) satisfies Partial<Handlers>;

/** A message that mentions nobody starts nobody: it is stored and that is all. */
const mentionsNobody = (body: string) => !body.includes('@');

export const commentFirstHalves = ({ artifacts, comments }: Pick<Deps, 'artifacts' | 'comments'>) =>
  ({
    'comments:add': async (_e, ...[id, doc, passage, body]) => {
      const threadId = id as string;
      const docId = doc as number;
      const { spot, ...quoted } = passage as Parameters<IpcInvoke['comments:add']>[2];
      const placed = spot ? await anchorFor(artifacts, threadId, docId, spot) : undefined;
      const handover = { threadId, docId, passage: { ...quoted, pin: placed?.anchor }, body: body as string };

      return mentionsNobody(handover.body)
        ? { handover, alone: () => comments.add(threadId, docId, { ...handover.passage, body: handover.body, author: 'user' }) }
        : { handover };
    },
    'comments:reply': async (_e, ...[id, parent, body]) => {
      const handover = { threadId: id as string, parentId: parent as number, body: body as string };

      return mentionsNobody(handover.body)
        ? { handover, alone: () => comments.reply(handover.threadId, handover.parentId, handover.body, 'user') }
        : { handover };
    }
  }) satisfies Partial<FirstHalves>;

export const commentSecondHalves = ({ commentAsks }: Pick<Deps, 'commentAsks'>) =>
  ({
    'comments:add': (_e, { threadId, docId, passage, body }) => commentAsks.add(threadId, docId, passage, body),
    'comments:reply': (_e, { threadId, parentId, body }) => commentAsks.reply(threadId, parentId, body)
  }) satisfies Partial<SecondHalves>;

/** What is asked of the agent about a comment. */
export const commentWorkingHandlers = ({ commentAsks }: Pick<Deps, 'commentAsks'>) =>
  ({
    'comments:delete': (_e, id, commentId) => commentAsks.delete(id, commentId),
    'comments:ask': (_e, id, commentId) => commentAsks.retry(id, commentId)
  }) satisfies Partial<Handlers>;

/** The same calls with no agent: there is no answer of its to keep from coming back. */
export const commentRestHandlers = ({ comments }: Pick<Deps, 'comments'>) =>
  ({
    'comments:delete': (_e, id, commentId) => comments.delete(id, commentId)
  }) satisfies Partial<Handlers>;

/** The `files` channels that open something on this computer. */
export const filesDesktopHandlers = ({ rootIfAny, files }: Pick<Deps, 'rootIfAny' | 'files'>) => {
  const folderOf = (threadId: string) => openFolderOf({ rootIfAny }, threadId);

  return {
    'folder:reveal': async (_e, threadId) => {
      const failure = await requireDesktop('Reveal folder').shell.openPath(await folderOf(threadId));
      if (failure) {
        throw new Error(failure);
      }
    },
    'folder:openIn': async (_e, threadId, appId) => {
      requireDesktop('Open folder in app');

      return openInApp(await folderOf(threadId), appId);
    },
    'files:open': async (_e, path, threadId) => {
      const abs = await files.locate(path, threadId);
      if (!abs) {
        return;
      }

      const err = await requireDesktop('Open file').shell.openPath(abs);
      if (err) {
        throw new Error(err);
      }
    },
    'files:reveal': async (_e, path, threadId) => {
      const abs = await files.locate(path, threadId);
      if (abs) {
        requireDesktop('Reveal file').shell.showItemInFolder(abs);
      }
    }
  } satisfies Partial<Handlers>;
};
