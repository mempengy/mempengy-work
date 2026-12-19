import { splitQuotes } from '../shared/quotes'
import type { AttachmentStore } from './attachments'
import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import type { AgentEvent, ThreadEvent } from '../shared/events'
import type { Channel, IpcInvoke } from '../shared/ipc'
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
import { inWorkspace as safePath } from './agent/doc-tools'
import { basename } from 'node:path'
import { readFileSync, statSync } from 'node:fs'
import { readProject, saveProject } from './instructions'
import { ProviderError, listModels } from './agent/providers'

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
  getBrowser: () => BrowserManager | undefined
}

type Handlers = { [K in Channel]: (e: IpcMainInvokeEvent, ...a: Parameters<IpcInvoke[K]>) => ReturnType<IpcInvoke[K]> | Promise<ReturnType<IpcInvoke[K]>> }

/** Registers every channel in the IpcInvoke contract. The mapped type makes a missing handler a compile error. */
export function registerIpc({ settings, threads, artifacts, comments, attachments, agent, mcp, skills, plugins, memory, jobs, getBrowser }: Deps) {
  // Persist every agent event, then forward it to the window that started the run.
  const tracker = new ChangeTracker()
  const emitter = (e: IpcMainInvokeEvent, threadId: string) => (ev: AgentEvent) => {
    if (ev.type === 'tool_start' && settings.workspace && (ev.call.name === 'write_file' || ev.call.name === 'edit_file')) {
      const fp = (ev.call.args as any)?.file_path
      if (typeof fp === 'string') tracker.snapshot(threadId, settings.workspace, fp)
    }
    if (ev.type !== 'artifact_draft' && ev.type !== 'usage' && ev.type !== 'compacting' && ev.type !== 'summary_token' && ev.type !== 'title') threads.appendEvent(threadId, ev)
    if (!e.sender.isDestroyed()) e.sender.send('agent:event', { threadId, event: ev } satisfies ThreadEvent)
  }
  const titled = new Set<string>()
  const fail = (e: IpcMainInvokeEvent, threadId: string, message: string) => emitter(e, threadId)({ type: 'error', message })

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
      let ids: string[] = []
      let warn: string | undefined
      try {
        ids = await listModels(p, k, settings.ollamaUrl)
      } catch (err) {
        if (err instanceof ProviderError && err.rejected) throw new Error('The provider rejected this key.')
        warn = err instanceof Error ? err.message : String(err)
      }
      settings.setKey(p, k)
      settings.setProviderModels(p, ids)
      agent.invalidate()
      if (warn) throw new Error(`Key saved, but the model list could not be loaded (${warn}) Add a model id by hand under Models.`)
      return settings.public()
    },
    'settings:connectOllama': async (_e, url) => {
      const ids = await listModels('ollama', undefined, url).catch(() => {
        throw new Error(`Could not find Ollama at ${url}. Is it running?`)
      })
      settings.setOllamaUrl(url)
      agent.invalidate()
      return settings.setProviderModels('ollama', ids)
    },
    'settings:clearKey': (_e, p) => {
      const r = settings.clearKey(p)
      agent.invalidate()
      return r
    },
    'settings:update': (_e, patch) => {
      const r = settings.update(patch)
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
    'files:read': (_e, path) => {
      if (!settings.workspace) throw new Error('Choose a workspace folder first.')
      const abs = safePath(settings.workspace, path)
      const st = statSync(abs)
      if (!st.isFile()) throw new Error('Not a file.')
      if (st.size > 30_000_000) throw new Error('That file is larger than 30 MB.')
      return { name: basename(abs), size: st.size, mtime: st.mtimeMs, bytes: new Uint8Array(readFileSync(abs)) }
    },
    'files:open': async (_e, path) => {
      if (!settings.workspace) return
      const err = await shell.openPath(safePath(settings.workspace, path))
      if (err) throw new Error(err)
    },
    'files:reveal': (_e, path) => {
      if (settings.workspace) shell.showItemInFolder(safePath(settings.workspace, path))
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
    'files:tree': () => (settings.workspace ? listTree(settings.workspace) : []),
    'files:changes': (_e, id) => (settings.workspace ? tracker.changes(id, settings.workspace) : []),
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
    'threads:create': (_e, title) => threads.create(settings.workspace, settings.activeModel, title),
    'threads:rename': (_e, id, title) => threads.rename(id, title),
    'threads:delete': async (_e, id) => {
      agent.stop(id)
      jobs.killThread(id)
      await agent.forget(id)
      tracker.forget(id)
      getBrowser()?.closeThread(id)
      threads.delete(id)
    },
    'threads:load': (_e, id) => threads.load(id),
    'attachments:add': (_e, name, mime, bytes) => attachments.add(name, mime, bytes),
    'attachments:data': (_e, id) => attachments.dataUrl(id) ?? null,
    'attachments:remove': (_e, id) => attachments.remove(id),
    'agent:send': (e, threadId, text, atts = []) => {
      const workspace = settings.workspace
      if (!workspace) return fail(e, threadId, 'Choose a workspace folder first.')
      if (!settings.activeModel) return fail(e, threadId, 'No model yet. Connect a provider in Settings.')
      const files = attachments.resolve(atts)
      threads.appendUser(threadId, text, files)
      const emit = emitter(e, threadId)
      const model = settings.activeModel
      // The first exchange of a thread gets a written title once the reply is in (once per thread per session).
      const wantsTitle = !titled.has(threadId) && threads.untitled(threadId)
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
          agent.send({ threadId, workspace, model, permission: settings.permissionMode }, content, (ev) => {
            if (ev.type === 'token' && !ev.ns.length && reply.length < 600) reply += ev.text
            if (ev.type === 'run_end' && ev.reason === 'done') finished = true
            emit(ev)
          })
        )
        .then(async () => {
          if (!wantsTitle || !finished) return
          titled.add(threadId)
          const t = await agent.title(model, splitQuotes(text).question || files[0]?.name || text, reply)
          if (t && threads.setGeneratedTitle(threadId, t)) emit({ type: 'title', title: t })
        })
    },
    'agent:resume': (e, threadId, decisions) => {
      const workspace = settings.workspace
      if (!workspace) return fail(e, threadId, 'Choose a workspace folder first.')
      const emit = emitter(e, threadId)
      emit({ type: 'decision', decisions })
      void agent.resume({ threadId, workspace, model: settings.activeModel, permission: settings.permissionMode }, decisions, emit)
    },
    'agent:answer': (e, threadId, callId, answers) => {
      const workspace = settings.workspace
      if (!workspace) return fail(e, threadId, 'Choose a workspace folder first.')
      const emit = emitter(e, threadId)
      emit({ type: 'answered', callId, answers })
      void agent.answer({ threadId, workspace, model: settings.activeModel, permission: settings.permissionMode }, answers, emit)
    },
    'agent:stop': (_e, threadId) => agent.stop(threadId),
    'settings:setContextLimit': (_e, model, tokens) => settings.setContextLimit(model, tokens),
    'agent:compact': (e, threadId) => {
      const workspace = settings.workspace
      if (!workspace) return fail(e, threadId, 'Choose a workspace folder first.')
      if (!settings.activeModel) return fail(e, threadId, 'No model yet. Connect a provider in Settings.')
      void agent.compact({ threadId, workspace, model: settings.activeModel, permission: settings.permissionMode }, emitter(e, threadId))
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
