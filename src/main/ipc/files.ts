import { shell } from 'electron'
import type { Deps, Handlers } from './types'
import { inWorkspace as safePath } from '../agent/tools/doc-tools'
import { blankOffice, textOf } from '../agent/office/office'
import { blankDoc } from '../../shared/blank-doc'
import { listTree } from '../change-tracker'
import { gitChanges, gitState } from '../git-state'
import { isTree } from '../snapshots'
import { basename, join } from 'node:path'
import type { FileNode } from '../../shared/ipc'
import { rootFor } from '../agent/roots'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { copy } from '../../themes/active'

/** The `files` channels. */
export const filesHandlers = ({ threads, artifacts, officeLive, comments, rootIfAny, tracker, snapshots, workers, sessions, projects }: Deps) => {
  const addedTo = (threadId?: string) => (threadId ? projects.foldersOf(threadId) : { folders: [], missing: [] })
  /** A path from the interface, made safe in whichever of the chat's folders it names. */
  const resolveIn = (root: string, path: string, threadId?: string) => {
    const at = rootFor(root, addedTo(threadId).folders, path)
    return safePath(at.root, at.path)
  }
  return {
    'files:read': (_e, path, threadId) => {
      const root = rootIfAny(threadId)
      if (!root) throw new Error(copy.system.files.noFolder)
      const abs = resolveIn(root, path, threadId)
      const st = statSync(abs)
      if (!st.isFile()) throw new Error(copy.system.files.notFile)
      if (st.size > 30_000_000) throw new Error(copy.system.files.tooLarge)
      return { name: basename(abs), size: st.size, mtime: st.mtimeMs, bytes: new Uint8Array(readFileSync(abs)) }
    },
    'files:open': async (_e, path, threadId) => {
      const root = rootIfAny(threadId)
      if (!root) return
      const err = await shell.openPath(resolveIn(root, path, threadId))
      if (err) throw new Error(err)
    },
    'files:reveal': (_e, path, threadId) => {
      const root = rootIfAny(threadId)
      if (root) shell.showItemInFolder(resolveIn(root, path, threadId))
    },
    'files:delete': (_e, path, threadId) => {
      const root = rootIfAny(threadId)
      if (!root) throw new Error(copy.system.files.noFolder)
      const abs = resolveIn(root, path, threadId)
      const roots = [root, ...addedTo(threadId).folders]
      if (roots.some((r) => abs === r)) throw new Error(copy.system.files.rootFolder)
      rmSync(abs, { recursive: true, force: true })
    },
    'files:tree': (_e, threadId) => {
      const root = rootIfAny(threadId)
      if (!root) return []
      const { folders, missing } = addedTo(threadId)
      if (!folders.length && !missing.length) return listTree(root)
      const group = (dir: string, folder: 'main' | 'added' | 'missing', files: FileNode[]): FileNode[] => [{ path: dir, name: basename(dir), dir: true, depth: 0, folder }, ...files.map((f) => ({ ...f, depth: f.depth + 1 }))]
      // Paths in the main folder stay relative; an added folder's are absolute, as the agent writes them.
      return [...group(root, 'main', listTree(root)), ...folders.flatMap((dir) => group(dir, 'added', listTree(dir).map((f) => ({ ...f, path: join(dir, f.path) })))), ...missing.flatMap((dir) => group(dir, 'missing', []))]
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
      if (!root) return []
      return Promise.all([gitChanges(root), ...addedTo(id).folders.map(async (dir) => (await gitChanges(dir)).map((c) => ({ ...c, path: join(dir, c.path) })))]).then((all) => all.flat())
    },
    'files:turnChange': async (_e, id, start, end, path) => {
      const root = rootIfAny(id)
      if (!root || !isTree(start) || !isTree(end)) return null
      const at = rootFor(root, addedTo(id).folders, path)
      const [before, after] = await Promise.all([snapshots.readAt(at.root, start, at.path), snapshots.readAt(at.root, end, at.path)])
      if (before === null && after === null) return null
      return { path, status: before === null ? 'A' : after === null ? 'D' : 'M', before: before ?? '', after: after ?? '' }
    },
    'artifacts:list': (_e, id) => artifacts.list(id),
    'artifacts:get': (_e, id, doc) => artifacts.get(id, doc),
    'artifacts:new': async (_e, id, what) => {
      const made =
        what === 'doc'
          ? (() => {
              const title = artifacts.freeTitle(id, copy.system.files.untitledDocument, 'doc')
              return artifacts.create(id, title, blankDoc(title), 'doc', { actor: 'user' })
            })()
          : await (async () => {
              const base = { xlsx: copy.system.files.untitledSpreadsheet, pptx: copy.system.files.untitledPresentation }[what]
              const bytes = await blankOffice(what)
              return artifacts.createOffice(id, artifacts.freeTitle(id, base, 'office', what), what, bytes, (await textOf(bytes, what)) || '', { actor: 'user' })
            })()
      const s = artifacts.list(id).find((d) => d.id === made.id)
      if (!s) throw new Error(copy.system.files.notListed)
      return s
    },
    'office:blank': (_e, format) => blankOffice(format),
    'artifacts:rename': (_e, id, doc, title) => {
      artifacts.rename(id, doc, title, { actor: 'user' })
      return artifacts.list(id).find((d) => d.id === doc)!
    },
    'artifacts:delete': (_e, id, doc) => artifacts.remove(id, doc),
    'artifacts:save': (_e, id, doc, md, base) => artifacts.save(id, doc, md, base),
    'artifacts:getBytes': (_e, id, doc, version) => artifacts.getBytes(id, doc, version),
    'artifacts:saveBytes': async (_e, id, doc, bytes, byUser) => {
      const a = artifacts.get(id, doc)
      // If the engine cannot read the file, keep the old text rather than blanking it.
      const text = a?.kind === 'office' && a.format ? (await textOf(bytes, a.format)) || undefined : undefined
      artifacts.saveBytes(id, doc, bytes, text, byUser)
    },
    'office:liveReply': (_e, rid, value) => officeLive.reply(rid, value),
    'artifacts:versions': (_e, id, doc) => artifacts.versions(id, doc),
    'artifacts:restore': (_e, id, doc, v) => artifacts.restore(id, doc, v, { actor: 'user' }),
    'comments:list': (_e, id, doc) => comments.list(id, doc),
    'comments:add': (_e, id, doc, quote, body) => comments.add(id, doc, quote, body, 'user'),
    'comments:reply': (_e, id, parent, body) => comments.reply(id, parent, body, 'user'),
    'comments:resolve': (_e, id, c, r) => comments.resolve(id, c, r),
    'comments:delete': (_e, id, c) => comments.delete(id, c)
    } satisfies Partial<Handlers>
}
