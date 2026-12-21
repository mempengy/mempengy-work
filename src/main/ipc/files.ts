import { shell } from 'electron'
import type { Deps, Handlers } from './types'
import { inWorkspace as safePath } from '../agent/doc-tools'
import { blankOffice, textOf } from '../agent/office'
import { listTree } from '../files'
import { gitChanges, gitState } from '../git-state'
import { isTree } from '../snapshots'
import { basename } from 'node:path'
import { readFileSync, statSync } from 'node:fs'

/** The `files` channels. */
export const filesHandlers = ({ threads, artifacts, officeLive, comments, rootIfAny, tracker, snapshots, workers, sessions }: Deps) =>
  ({
    'files:read': (_e, path, threadId) => {
      const root = rootIfAny(threadId)
      if (!root) throw new Error('This chat has no folder yet.')
      const abs = safePath(root, path)
      const st = statSync(abs)
      if (!st.isFile()) throw new Error('Not a file.')
      if (st.size > 30_000_000) throw new Error('That file is larger than 30 MB.')
      return { name: basename(abs), size: st.size, mtime: st.mtimeMs, bytes: new Uint8Array(readFileSync(abs)) }
    },
    'files:open': async (_e, path, threadId) => {
      const root = rootIfAny(threadId)
      if (!root) return
      const err = await shell.openPath(safePath(root, path))
      if (err) throw new Error(err)
    },
    'files:reveal': (_e, path, threadId) => {
      const root = rootIfAny(threadId)
      if (root) shell.showItemInFolder(safePath(root, path))
    },
    'files:tree': (_e, threadId) => {
      const root = rootIfAny(threadId)
      return root ? listTree(root) : []
    },
    'files:changes': (_e, id) => {
      const root = rootIfAny(id)
      const taskId = threads.resourceThreadId(id)
      return root ? tracker.changes(taskId, root) : []
    },
    'workers:list': (_e, id) => workers.info(id, (t) => sessions.snapshot(t).state.status === 'approval'),
    'git:state': (_e, id) => {
      const root = rootIfAny(id)
      return root ? gitState(root) : null
    },
    'git:changes': (_e, id) => {
      const root = rootIfAny(id)
      return root ? gitChanges(root) : []
    },
    'files:turnChange': async (_e, id, start, end, path) => {
      const root = rootIfAny(id)
      if (!root || !isTree(start) || !isTree(end)) return null
      const [before, after] = await Promise.all([snapshots.readAt(root, start, path), snapshots.readAt(root, end, path)])
      if (before === null && after === null) return null
      return { path, status: before === null ? 'A' : after === null ? 'D' : 'M', before: before ?? '', after: after ?? '' }
    },
    'artifacts:list': (_e, id) => artifacts.list(id),
    'artifacts:get': (_e, id, doc) => artifacts.get(id, doc),
    'artifacts:new': async (_e, id, what) => {
      const made =
        what === 'doc'
          ? artifacts.create(id, artifacts.freeTitle(id, 'Untitled document', 'doc'), '')
          : await (async () => {
              const base = { xlsx: 'Untitled spreadsheet', pptx: 'Untitled presentation' }[what]
              const bytes = await blankOffice(what)
              return artifacts.createOffice(id, artifacts.freeTitle(id, base, 'office', what), what, bytes, (await textOf(bytes, what)) || '')
            })()
      const s = artifacts.list(id).find((d) => d.id === made.id)
      if (!s) throw new Error('The new file could not be listed.')
      return s
    },
    'office:blank': (_e, format) => blankOffice(format),
    'artifacts:rename': (_e, id, doc, title) => {
      artifacts.rename(id, doc, title)
      return artifacts.list(id).find((d) => d.id === doc)!
    },
    'artifacts:delete': (_e, id, doc) => artifacts.remove(id, doc),
    'artifacts:save': (_e, id, doc, md, base) => artifacts.save(id, doc, md, base),
    'artifacts:getBytes': (_e, id, doc, version) => artifacts.getBytes(id, doc, version),
    'artifacts:saveBytes': async (_e, id, doc, bytes) => {
      const a = artifacts.get(id, doc)
      // If the engine cannot read the file, keep the old text rather than blanking it.
      const text = a?.kind === 'office' && a.format ? (await textOf(bytes, a.format)) || undefined : undefined
      artifacts.saveBytes(id, doc, bytes, text)
    },
    'office:liveReply': (_e, rid, value) => officeLive.reply(rid, value),
    'artifacts:versions': (_e, id, doc) => artifacts.versions(id, doc),
    'artifacts:restore': (_e, id, doc, v) => artifacts.restore(id, doc, v),
    'comments:list': (_e, id, doc) => comments.list(id, doc),
    'comments:add': (_e, id, doc, quote, body) => comments.add(id, doc, quote, body, 'user'),
    'comments:reply': (_e, id, parent, body) => comments.reply(id, parent, body, 'user'),
    'comments:resolve': (_e, id, c, r) => comments.resolve(id, c, r),
    'comments:delete': (_e, id, c) => comments.delete(id, c)
  }) satisfies Partial<Handlers>
