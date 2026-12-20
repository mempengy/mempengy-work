import { splitQuotes } from '../shared/quotes'
import type { AttachmentStore } from './attachments'
import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { AgentEvent, AskAnswer, Decision } from '../shared/events'
import type { Attachment } from '../shared/attachments'
import { pendingApproval, pendingAsk } from '../shared/transcript'
import type { Sink, SessionStore } from './sessions'
import type { Channel, IpcInvoke, ModelEntry } from '../shared/ipc'
import type { AgentService } from './agent/service'
import type { BrowserManager } from './browser/manager'
import type { ThreadStore } from './db'
import type { Settings } from './settings'
import type { ArtifactStore } from './artifacts'
import type { CommentStore } from './comments'
import { ChangeTracker, listTree } from './files'
import type { McpManager } from './agent/mcp'
import type { SkillStore } from './skills'
import type { PluginManager } from './plugins'
import type { MemoryStore } from './memory'
import type { JobManager } from './jobs'
import type { ProjectStore } from './projects'
import { inWorkspace as safePath } from './agent/doc-tools'
import { basename } from 'node:path'
import { readFileSync, statSync } from 'node:fs'
import { readProject, saveProject } from './instructions'
import { ProviderError, listCustomModels, listModels } from './agent/providers'

interface Deps {
  settings: Settings
  threads: ThreadStore
  artifacts: ArtifactStore
  comments: CommentStore
  attachments: AttachmentStore
  agent: AgentService
  mcp: McpManager
  skills: SkillStore
  plugins: PluginManager
  memory: MemoryStore
  jobs: JobManager
  projects: ProjectStore
  sessions: SessionStore
  getBrowser: () => BrowserManager | undefined
}

type Handlers = { [K in Channel]: (e: IpcMainInvokeEvent, ...a: Parameters<IpcInvoke[K]>) => ReturnType<IpcInvoke[K]> | Promise<ReturnType<IpcInvoke[K]>> }

/** Registers every channel in the IpcInvoke contract. The mapped type makes a missing handler a compile error. */
export function registerIpc({ settings, threads, artifacts, comments, attachments, agent, mcp, skills, plugins, memory, jobs, projects, sessions, getBrowser }: Deps) {
  // Persist every agent event, then forward it to the window that started the run.
  const tracker = new ChangeTracker()
  const rootIfAny = (threadId?: string): string | null => {
    if (!threadId) return settings.workspace
    try {
      return projects.rootOf(threadId)
    } catch {
      return null
    }
  }
  /** Options for a run: where the chat works and what its project tells the agent. Fails the run with a plain message if the folder is gone. */
  const runOpts = (threadId: string) => {
    try {
      return { threadId, workspace: projects.rootOf(threadId), instructions: projects.instructionsOf(threadId), model: settings.activeModel, permission: settings.permissionMode, sandbox: settings.sandbox }
    } catch (err: any) {
      fail(threadId, String(err?.message ?? err))
      return null
    }
  }
  // Every agent event goes to the chat's session: it saves it, folds it into the chat's state and sends it to the windows.
  const emitter = (threadId: string) => (ev: AgentEvent) => {
    if (ev.type === 'tool_start' && (ev.call.name === 'write_file' || ev.call.name === 'edit_file')) {
      const fp = (ev.call.args as any)?.file_path
      const root = rootIfAny(threadId)
      if (typeof fp === 'string' && root) tracker.snapshot(threads.resourceThreadId(threadId), root, fp)
    }
    sessions.emit(threadId, ev)
    if (ev.type === 'run_end' || ev.type === 'error') drainQueue(threadId)
  }
  const titled = new Set<string>()
  const fail = (threadId: string, message: string) => emitter(threadId)({ type: 'error', message })
  const deleteSideChats = async (parentId: string) => {
    for (const { thread } of threads.sideChats(parentId)) {
      await deleteSideChats(thread.id)
      agent.stop(thread.id)
      jobs.killThread(thread.id)
      await agent.forget(thread.id)
      tracker.forget(thread.id)
      projects.forgetThread(thread.id)
      getBrowser()?.closeThread(thread.id)
      sessions.drop(thread.id)
      threads.delete(thread.id)
    }
  }

  /** Starts a run for a message: records it, then lets the agent work. Everything that follows reaches the windows through the chat's session. */
  const startRun = (threadId: string, text: string, atts: Attachment[] = []) => {
    if (!settings.activeModel) return fail(threadId, 'No model yet. Connect a provider in Settings.')
    const opts = runOpts(threadId)
    if (!opts) return
    const model = opts.model
    const files = attachments.resolve(atts)
    const checkpointId = agent.latestCheckpointId(threadId)
    const previousModel = threads.get(threadId)?.model
    if (previousModel && previousModel !== model) {
      threads.setModel(threadId, model)
      emitter(threadId)({ type: 'model_change', from: previousModel, to: model })
    }
    sessions.user(threadId, text, files, checkpointId)
    const emit = emitter(threadId)
    // The first exchange of a thread gets a written title once the reply is in (once per thread per session).
    const sideChatTitle = threads.sideChatTitlePending(threadId)
    const wantsTitle = !titled.has(threadId) && (threads.untitled(threadId) || sideChatTitle)
    let reply = ''
    let finished = false
    void attachments
      .content(text, files)
      .then((content) => {
        // Background jobs that ended since the agent last heard: told once, not shown in the transcript.
        const done = jobs.takeFinished(threadId)
        if (!done.length) return content
        const note = `[Pengy] Background jobs finished since your last turn: ${done.map((j) => `${j.id} "${j.name}" ${j.status}${j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}`).join('; ')}. Read their output with bash_output if it matters.`
        return typeof content === 'string' ? `${content}\n\n${note}` : [...content, { type: 'text', text: note }]
      })
      .then((content) =>
        agent.send({ ...opts, model }, content, (ev) => {
          if (ev.type === 'token' && !ev.ns.length && reply.length < 600) reply += ev.text
          if (ev.type === 'run_end' && ev.reason === 'done') finished = true
          emit(ev)
        })
      )
      .then(async () => {
        if (!wantsTitle || !finished) return
        titled.add(threadId)
        const t = await agent.title(model, splitQuotes(text).question || files[0]?.name || text, reply)
        const updated = t && (sideChatTitle ? threads.setSideChatTitle(threadId, t) : threads.setGeneratedTitle(threadId, t))
        if (updated && t) emit({ type: 'title', title: t })
      })
  }

  const resumeRun = (threadId: string, decisions: Decision[]) => {
    const opts = runOpts(threadId)
    if (!opts) return
    const emit = emitter(threadId)
    emit({ type: 'decision', decisions })
    void agent.resume(opts, decisions, emit)
  }
  const answerRun = (threadId: string, callId: string, answers: AskAnswer[] | null) => {
    const opts = runOpts(threadId)
    if (!opts) return
    const emit = emitter(threadId)
    emit({ type: 'answered', callId, answers })
    void agent.answer(opts, answers, emit)
  }
  /** A run waiting on the user is paused, so it is let go first (the approval rejected, the question skipped), then stopped. */
  const stopChat = (threadId: string) => {
    const st = sessions.snapshot(threadId).state
    if (st.status === 'approval') {
      const asking = pendingAsk(st)
      if (asking) answerRun(threadId, asking.callId, null)
      const pending = pendingApproval(st)
      if (pending) resumeRun(threadId, pending.requests.map(() => ({ type: 'reject' as const, message: 'Stopped by the user.' })))
    }
    agent.stop(threadId)
  }
  /** The run ended: send the next waiting message, unless a stop or error paused the queue. */
  const drainQueue = (threadId: string, resumed = false) => {
    const next = sessions.takeNext(threadId, resumed)
    if (next) startRun(threadId, next.text, next.attachments)
  }

  // A window is one sink for as long as it lives. A reload keeps the window, and the page attaches again on load.
  const sinks = new WeakMap<WebContents, Sink>()
  const sinkFor = (wc: WebContents): Sink => {
    let sink = sinks.get(wc)
    if (!sink) {
      sink = { send: (d) => wc.send('chat:delta', d), alive: () => !wc.isDestroyed() }
      sinks.set(wc, sink)
    }
    return sink
  }

  const handlers: Handlers = {
    'jobs:list': (_e, threadId) => jobs.list(threadId),
    'jobs:output': (_e, id, from) => {
      const o = jobs.output(id, from)
      return { text: o.text, next: o.next }
    },
    'jobs:kill': (_e, id) => jobs.kill(id),
    'settings:get': () => settings.public(),
    // Connecting = the provider accepts the key. Its model list then becomes the picker's entries for that provider.
    'settings:setKey': async (_e, p, key) => {
      const k = key.trim()
      let entries: Omit<ModelEntry, 'provider'>[] = []
      let warn: string | undefined
      try {
        entries = await listModels(p, k, settings.ollamaUrl)
      } catch (err) {
        if (err instanceof ProviderError && err.rejected) throw new Error('The provider rejected this key.')
        warn = err instanceof Error ? err.message : String(err)
      }
      settings.setKey(p, k)
      settings.setProviderModels(p, entries)
      agent.invalidate()
      if (warn) throw new Error(`Key saved, but the model list could not be loaded (${warn}) Pengy will try again next launch.`)
      return settings.public()
    },
    'settings:connectOllama': async (_e, url) => {
      const entries = await listModels('ollama', undefined, url).catch(() => {
        throw new Error(`Could not find Ollama at ${url}. Is it running?`)
      })
      settings.setOllamaUrl(url)
      agent.invalidate()
      return settings.setProviderModels('ollama', entries)
    },
    'settings:clearKey': (_e, p) => {
      const r = settings.clearKey(p)
      agent.invalidate()
      return r
    },
    'settings:setSearchKey': (_e, p, key) => settings.setSearchKey(p, key),
    'settings:clearSearchKey': (_e, p) => settings.clearSearchKey(p),
    'settings:setSearch': (_e, patch) => settings.setSearch(patch),
    'settings:update': (_e, patch) => {
      const r = settings.update(patch)
      if (patch.sandbox || patch.permissionMode) agent.invalidate()
      return r
    },
    'workspace:pick': async (e) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts = { title: 'Choose a workspace folder', properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return r.canceled || !r.filePaths[0] ? settings.public() : settings.setWorkspace(r.filePaths[0])
    },
    'workspace:set': (_e, path) => settings.setWorkspace(path),
    'mcp:list': () => mcp.list(),
    'mcp:add': async (_e, name, input) => {
      const r = await mcp.save(name, input)
      agent.invalidate()
      return r
    },
    'mcp:remove': async (_e, name) => {
      const r = await mcp.remove(name)
      agent.invalidate()
      return r
    },
    'mcp:signin': async (_e, name) => {
      const r = await mcp.signIn(name)
      agent.invalidate()
      return r
    },
    'mcp:cancelsignin': (_e, name) => mcp.cancelSignIn(name),
    'mcp:signout': async (_e, name) => {
      const r = await mcp.signOut(name)
      agent.invalidate()
      return r
    },
    'mcp:reload': async () => {
      await mcp.reload()
      agent.invalidate()
      return mcp.list()
    },
    'plugins:state': () => plugins.snapshot(),
    'plugins:addMarketplace': (_e, input) => plugins.addMarketplace(input),
    'plugins:refreshMarketplace': (_e, name) => plugins.refreshMarketplace(name),
    'plugins:removeMarketplace': (_e, name) => plugins.removeMarketplace(name),
    'plugins:inspect': (_e, key) => plugins.inspect(key),
    'plugins:install': async (_e, key, fp) => {
      const r = await plugins.install(key, fp)
      await mcp.reload()
      agent.invalidate()
      return r
    },
    'plugins:discard': (_e, key) => plugins.discard(key),
    'plugins:toggle': async (_e, key, on) => {
      const r = plugins.toggle(key, on)
      await mcp.reload()
      agent.invalidate()
      return r
    },
    'plugins:uninstall': async (_e, key) => {
      const r = plugins.uninstall(key)
      await mcp.reload()
      agent.invalidate()
      return r
    },
    'skills:list': () => skills.list(),
    'skills:toggle': (_e, id, on) => {
      const r = skills.toggle(id, on)
      agent.invalidate()
      return r
    },
    'skills:read': (_e, id) => skills.read(id),
    'skills:import': async (e) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const r = await dialog.showOpenDialog(win!, { title: 'Choose a skill folder', message: 'Choose a folder that contains a SKILL.md', properties: ['openDirectory'] })
      if (r.canceled || !r.filePaths[0]) return null
      const out = skills.importFolder(r.filePaths[0])
      agent.invalidate()
      return out
    },
    'skills:previewGithub': (_e, repo, ref, path) => skills.previewGithub(repo, ref, path),
    'skills:installGithub': (_e, key, fingerprint) => {
      const r = skills.installGithub(key, fingerprint)
      agent.invalidate()
      return r
    },
    'skills:discardGithub': (_e, key) => skills.discardGithub(key),
    'skills:create': (_e, name, description, body, where) => {
      const r = skills.create(name, description, body, where)
      agent.invalidate()
      return r
    },
    'skills:remove': (_e, id) => {
      const r = skills.remove(id)
      agent.invalidate()
      return r
    },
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
    'memory:list': () => memory.list(),
    'memory:remove': (_e, id) => memory.remove(id),
    'memory:clear': () => memory.clear(),
    'skills:reveal': () => void shell.openPath(skills.userDir),
    'instructions:setGlobal': (_e, text) => {
      const r = settings.setInstructions(text)
      agent.invalidate()
      return r
    },
    'instructions:project': () => readProject(settings.workspace),
    'instructions:saveProject': (_e, content) => {
      saveProject(settings.workspace, content)
      agent.invalidate()
      return readProject(settings.workspace)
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
    'artifacts:list': (_e, id) => artifacts.list(id),
    'artifacts:get': (_e, id, doc) => artifacts.get(id, doc),
    'artifacts:save': (_e, id, doc, md) => artifacts.save(id, doc, md),
    'artifacts:versions': (_e, id, doc) => artifacts.versions(id, doc),
    'artifacts:restore': (_e, id, doc, v) => artifacts.restore(id, doc, v),
    'comments:list': (_e, id, doc) => comments.list(id, doc),
    'comments:add': (_e, id, doc, quote, body) => comments.add(id, doc, quote, body, 'user'),
    'comments:reply': (_e, id, parent, body) => comments.reply(id, parent, body, 'user'),
    'comments:resolve': (_e, id, c, r) => comments.resolve(id, c, r),
    'comments:delete': (_e, id, c) => comments.delete(id, c),
    'threads:list': () => threads.list(),
    'threads:create': (_e, title, projectId, workspaceId) => threads.create(null, settings.activeModel, title, projectId ?? null, null, workspaceId ?? null),
    'threads:move': (_e, id, projectId) => {
      threads.move(id, projectId)
      agent.invalidate()
    },
    'threads:moveWorkspace': (_e, id, workspaceId) => {
      threads.moveWorkspace(id, workspaceId)
      agent.invalidate()
    },
    'workspaces:list': () => projects.tree(),
    'workspaces:create': (_e, name) => (projects.createWorkspace(name), projects.tree()),
    'workspaces:rename': (_e, id, name) => (projects.renameWorkspace(id, name), projects.tree()),
    'workspaces:delete': (_e, id) => (projects.deleteWorkspace(id), agent.invalidate(), projects.tree()),
    'projects:create': (_e, workspaceId, name, instructions, folderPath) => (projects.createProject(workspaceId, name, instructions, folderPath), projects.tree()),
    'projects:update': (_e, id, patch) => (projects.updateProject(id, patch), agent.invalidate(), projects.tree()),
    'projects:delete': (_e, id) => (projects.deleteProject(id), agent.invalidate(), projects.tree()),
    'projects:pickFolder': async (e) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts = { title: 'Link a folder to this project', properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
    },
    'projects:activate': (_e, id) => {
      const p = id ? projects.getProject(id) : undefined
      return settings.setWorkspace(p?.folderPath ?? null)
    },
    'threads:rename': (_e, id, title) => threads.rename(id, title),
    'threads:delete': async (_e, id) => {
      await deleteSideChats(id)
      agent.stop(id)
      jobs.killThread(id)
      await agent.forget(id)
      tracker.forget(id)
      projects.forgetThread(id)
      getBrowser()?.closeThread(id)
      sessions.drop(id)
      threads.delete(id)
    },
    'threads:load': (_e, id) => threads.load(id),
    'chat:attach': (e) => {
      const sink = sinkFor(e.sender)
      sessions.detach(sink)
      return sessions.attach(sink)
    },
    'chat:snapshot': (_e, id) => sessions.snapshot(id),
    'threads:rewind': async (_e, id, userIndex) => {
      agent.stop(id)
      const row = threads.userRow(id, userIndex)
      if (!row) throw new Error('Message not found.')
      if (userIndex > 0 && row.checkpointId === undefined) {
        throw new Error('This older message does not have a saved checkpoint to rewind to.')
      }
      await agent.rewindTo(id, userIndex === 0 ? null : (row.checkpointId ?? null))
      threads.truncateFromItem(id, row.id)
      sessions.rewound(id)
      return { text: row.text, attachments: row.attachments }
    },
    'threads:fork': async (_e, id, userIndex) => {
      let beforeItemId: number | undefined
      let upToCheckpointId: string | null | undefined
      if (userIndex !== undefined) {
        const cur = threads.userRow(id, userIndex)
        if (!cur) throw new Error('Message not found.')
        if (userIndex > 0 && cur.checkpointId === undefined) {
          throw new Error('This older message does not have a saved checkpoint to fork from.')
        }
        beforeItemId = cur.id
        upToCheckpointId = userIndex === 0 ? null : (cur.checkpointId ?? null)
      }
      const forked = threads.clone(id, beforeItemId)
      try {
        await agent.forkThread(id, forked.id, upToCheckpointId)
        const docMap = artifacts.copyThread(id, forked.id)
        comments.copyThread(id, forked.id, docMap)
      } catch (err) {
        threads.delete(forked.id)
        throw err
      }
      return forked
    },
    'threads:createSideChat': async (_e, id, userIndex, source) => {
      const cleanSource = {
        type: source.type,
        label: source.label.replace(/\s+/g, ' ').trim().slice(0, 180) || 'Conversation',
        quote: source.quote.trim().slice(0, 2000)
      }
      if (!['chat', 'doc', 'general'].includes(cleanSource.type)) throw new Error('Invalid side chat source.')
      let beforeItemId: number | undefined
      let upToCheckpointId: string | null | undefined
      if (userIndex !== undefined) {
        const cur = threads.userRow(id, userIndex)
        if (!cur) throw new Error('The selected conversation point is no longer available.')
        if (userIndex > 0 && cur.checkpointId === undefined) {
          throw new Error('This point does not have a saved checkpoint to start a side chat from.')
        }
        beforeItemId = cur.id
        upToCheckpointId = userIndex === 0 ? null : (cur.checkpointId ?? null)
      }
      const parent = threads.get(id)
      if (!parent) throw new Error('Conversation not found.')
      const forked = threads.clone(id, beforeItemId, `Side chat · ${cleanSource.label.slice(0, 42)}`, false)
      try {
        await agent.forkThread(id, forked.id, upToCheckpointId)
        threads.markSideChat(forked.id, cleanSource)
      } catch (err) {
        await agent.forget(forked.id)
        threads.delete(forked.id)
        throw err
      }
      return forked
    },
    'sideChats:list': (_e, id) => threads.sideChats(id),
    'attachments:add': (_e, name, mime, bytes) => attachments.add(name, mime, bytes),
    'attachments:data': (_e, id) => attachments.dataUrl(id) ?? null,
    'attachments:remove': (_e, id) => attachments.remove(id),
    'agent:send': (_e, threadId, text, atts = []) => startRun(threadId, text, atts),
    'agent:resume': (_e, threadId, decisions) => resumeRun(threadId, decisions),
    'agent:answer': (_e, threadId, callId, answers) => answerRun(threadId, callId, answers),
    'agent:stop': (_e, threadId) => stopChat(threadId),
    'queue:add': (_e, threadId, text, atts) => sessions.enqueue(threadId, text, atts),
    'queue:remove': (_e, threadId, id) => sessions.unqueue(threadId, id),
    'queue:clear': (_e, threadId) => sessions.clearQueue(threadId),
    'queue:resume': (_e, threadId) => {
      sessions.resumeQueue(threadId)
      drainQueue(threadId, true)
    },
    'settings:setContextLimit': (_e, model, tokens) => settings.setContextLimit(model, tokens),
    'settings:setVariant': (_e, model, variant) => {
      const r = settings.setVariant(model, variant)
      agent.invalidate() // the variant changes the request: rebuild the agent on the next message
      return r
    },
    'settings:selectModelVariant': (_e, model, variant) => {
      const r = settings.selectModelVariant(model, variant)
      agent.invalidate()
      return r
    },
    'providers:addCustom': async (_e, name, baseUrl, key) => {
      const k = key.trim()
      const p = settings.addCustomProvider(name, baseUrl, k)
      agent.invalidate()
      let warn: string | undefined
      try {
        settings.setProviderModels(p.id, await listCustomModels(p.baseUrl, k))
      } catch (err) {
        warn = err instanceof Error ? err.message : String(err)
      }
      if (warn) throw new Error(`Provider saved, but the model list could not be loaded (${warn}) Pengy will try again next launch.`)
      return settings.public()
    },
    'providers:removeCustom': (_e, id) => {
      const r = settings.removeCustomProvider(id)
      agent.invalidate()
      return r
    },
    'agent:compact': (e, threadId) => {
      if (!settings.activeModel) return fail(threadId, 'No model yet. Connect a provider in Settings.')
      const opts = runOpts(threadId)
      if (opts) void agent.compact(opts, emitter(threadId))
    },
    'browser:open': (_e, threadId, tabId, url) => {
      const m = getBrowser()
      if (!m) throw new Error('Browser is not available')
      return m.open(threadId, tabId, url)
    },
    'browser:close': (_e, tabId) => getBrowser()?.close(tabId),
    'browser:bounds': (_e, tabId, rect) => getBrowser()?.setBounds(tabId, rect),
    'browser:navigate': async (_e, tabId, url) => {
      const svc = getBrowser()?.service(tabId)
      await svc?.navigate(url)
      return svc?.wc.getURL()
    },
    'browser:control': (_e, tabId, on) => getBrowser()?.control(tabId, on),
    'browser:nav': (_e, tabId, action) => getBrowser()?.service(tabId)?.nav(action)
  }

  for (const ch of Object.keys(handlers) as Channel[]) {
    ipcMain.handle(ch, (e, ...args) => (handlers[ch] as (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown)(e, ...args))
  }
}
