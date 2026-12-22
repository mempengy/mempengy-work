import { createHash, randomBytes } from 'node:crypto'
import { Changed } from './changes'
import { execFile } from 'node:child_process'
import { cpSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeWebStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { parseSkillMetadata } from 'deepagents'
import type { CatalogPlugin, InstalledPlugin, MarketplaceInfo, PluginPreview, PluginsState } from '../shared/ipc'
import { parseMcpConfig, type McpServerConfig } from './agent/mcp'
import { readJson, writeJson } from './json-file'
import { isRecord, str } from '../shared/guards'
import { theme } from '../themes/active'

const run = promisify(execFile)

/** Where the agent sees an installed plugin's skills. */
export const PLUGIN_SKILLS_ROUTE = '/skills/plugins/'

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const MAX_MARKETPLACE = 120 * 1024 * 1024
const MAX_PLUGIN = 60 * 1024 * 1024
const MAX_FILES = 8000

// --- network, replaceable in tests ---
export interface Net {
  text(url: string, maxBytes: number): Promise<string>
  download(url: string, dest: string, maxBytes: number): Promise<void>
}

async function get(url: string): Promise<Response> {
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(90_000), headers: { 'user-agent': theme.brand.shortName } })
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}.`)
  return r
}

/** Reads a body up to a limit; anything larger is refused rather than stored. */
async function limited(r: Response, max: number): Promise<NodeWebStream<Uint8Array>> {
  const len = Number(r.headers.get('content-length') ?? 0)
  if (len > max) throw new Error('That download is too large.')
  if (!r.body) throw new Error('Empty response.')
  let seen = 0
  return r.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctl) {
        seen += chunk.byteLength
        if (seen > max) ctl.error(new Error('That download is too large.'))
        else ctl.enqueue(chunk)
      }
    })
  ) as unknown as NodeWebStream<Uint8Array> // the same stream; Node's types are the ones that know it can be iterated and piped
}

export const realNet: Net = {
  async text(url, max) {
    const r = await get(url)
    const chunks: Uint8Array[] = []
    for await (const c of await limited(r, max)) chunks.push(c)
    return Buffer.concat(chunks).toString('utf8')
  },
  async download(url, dest, max) {
    const r = await get(url)
    await pipeline(Readable.fromWeb(await limited(r, max)), createWriteStream(dest))
  }
}

// --- sources ---
export type Resolved = { kind: 'relative'; path: string } | { kind: 'github'; repo: string; ref?: string; sha?: string; subdir?: string } | { kind: 'unsupported'; reason: string }

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function githubRepo(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || u.hostname !== 'github.com') return null
    const m = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(u.pathname)
    return m && REPO.test(`${m[1]}/${m[2]}`) ? `${m[1]}/${m[2]}` : null
  } catch {
    return null
  }
}

/** The ways a marketplace entry can say where its plugin lives. Only GitHub and in-repo paths are supported. */
export function resolveSource(s: unknown): Resolved {
  const unrecognised: Resolved = { kind: 'unsupported', reason: 'Unrecognised source.' }
  if (typeof s === 'string') return s.startsWith('./') || s === '.' ? { kind: 'relative', path: s } : unrecognised
  if (!isRecord(s)) return unrecognised
  const type = s.source
  const ref = str(s.ref)
  const sha = typeof s.sha === 'string' && /^[0-9a-f]{7,40}$/i.test(s.sha) ? s.sha : undefined
  if (type === 'github' && typeof s.repo === 'string' && REPO.test(s.repo)) return { kind: 'github', repo: s.repo, ref, sha }
  if (type === 'url' || type === 'git-subdir') {
    const repo = typeof s.url === 'string' ? githubRepo(s.url) : null
    if (!repo) return { kind: 'unsupported', reason: `Hosted outside GitHub, which ${theme.brand.shortName} cannot fetch yet.` }
    return { kind: 'github', repo, ref, sha, subdir: type === 'git-subdir' ? str(s.path) : undefined }
  }
  if (type === 'command') return { kind: 'unsupported', reason: `Installed by running a command, which ${theme.brand.shortName} does not do.` }
  return unrecognised
}

// --- files ---
function removeLinks(dir: string) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) rmSync(p, { force: true })
    else if (e.isDirectory()) removeLinks(p)
  }
}

function measure(dir: string): { bytes: number; files: number } {
  let bytes = 0
  let files = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) throw new Error('The plugin contains a link, which is not allowed.')
    if (e.isDirectory()) {
      const m = measure(p)
      bytes += m.bytes
      files += m.files
    } else {
      bytes += statSync(p).size
      files++
    }
  }
  return { bytes, files }
}

const inside = (root: string, p: string) => {
  const r = relative(resolve(root), resolve(p))
  return r === '' || (!r.startsWith('..') && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r))
}

const readOptionalJson = (f: string): any => readJson<any>(f, undefined)

/** `${VAR}` and `${VAR:-default}` from the environment; `${…PLUGIN_ROOT}` is the plugin's own folder. */
function expand(v: string, root: string, missing: Set<string>): string {
  return v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, dflt?: string) => {
    if (name === 'CLAUDE_PLUGIN_ROOT' || name === 'PENGY_PLUGIN_ROOT') return root
    const e = process.env[name]
    if (e !== undefined && e !== '') return e
    if (dflt !== undefined) return dflt
    missing.add(name)
    return ''
  })
}

// --- model ---
interface MarketplaceRecord {
  name: string
  source: { type: 'github'; repo: string } | { type: 'url'; url: string }
  addedAt: number
  updatedAt: number
}
interface InstalledRecord {
  key: string
  name: string
  marketplace: string
  folder: string
  version?: string
  sha?: string
  enabled: boolean
  installedAt: number
  description?: string
  author?: string
  displayName?: string
  skills: string[] // skill folders, relative to the plugin
}
interface StateFile {
  marketplaces: MarketplaceRecord[]
  installed: InstalledRecord[]
}

export interface PluginSkill {
  folder: string // the plugin's folder under installed/
  plugin: string
  dir: string // skill folder name
  rel: string // path to the skill folder inside the plugin
  file: string // absolute path to SKILL.md
  name: string
  description: string
}

const authorOf = (a: unknown): string | undefined => (typeof a === 'string' ? a : isRecord(a) ? str(a.name) : undefined)

/**
 * Marketplaces (catalogs on GitHub or at a URL) and the plugins installed from them. A plugin can bring skills and
 * connectors; nothing from a plugin runs until the user has seen what it contains and installed it.
 */
export class PluginManager {
  /** Plugins were installed, turned on or off, or removed: their skills and connectors changed. */
  readonly changed = new Changed()
  private file: string
  private installedDir: string
  private mpDir: string
  private state: StateFile
  private staged = new Map<string, { dir: string; preview: PluginPreview; at: number; sha?: string }>()
  private catalogCache = new Map<string, any[]>()

  constructor(
    private dir: string,
    private net: Net = realNet
  ) {
    mkdirSync(dir, { recursive: true })
    this.installedDir = join(dir, 'installed')
    this.mpDir = join(dir, 'marketplaces')
    mkdirSync(this.installedDir, { recursive: true })
    mkdirSync(this.mpDir, { recursive: true })
    this.file = join(dir, 'state.json')
    this.state = { marketplaces: [], installed: [], ...(readOptionalJson(this.file) ?? {}) }
  }

  get installedRoot() {
    return this.installedDir
  }

  private save() {
    writeJson(this.file, this.state, { pretty: true })
  }

  // ---------- fetching ----------
  private async fetchTree(repo: string, ref: string | undefined, max: number): Promise<{ root: string; cleanup: () => void }> {
    const tmp = mkdtempSync(join(tmpdir(), 'pengy-dl-'))
    const cleanup = () => rmSync(tmp, { recursive: true, force: true })
    try {
      const tgz = join(tmp, 'src.tgz')
      await this.net.download(`https://codeload.github.com/${repo}/tar.gz/${ref ?? 'HEAD'}`, tgz, max)
      const out = join(tmp, 'x')
      mkdirSync(out)
      await run('tar', ['-xzf', tgz, '-C', out], { timeout: 120_000 })
      removeLinks(out)
      const kids = readdirSync(out)
      return { root: kids.length === 1 && lstatSync(join(out, kids[0])).isDirectory() ? join(out, kids[0]) : out, cleanup }
    } catch (e) {
      cleanup()
      throw e
    }
  }

  // ---------- marketplaces ----------
  private parseInput(input: string): MarketplaceRecord['source'] {
    const t = input.trim()
    if (REPO.test(t)) return { type: 'github', repo: t }
    const gh = githubRepo(t.replace(/\/tree\/.*$/, ''))
    if (gh) return { type: 'github', repo: gh }
    if (/^https:\/\/\S+\.json$/i.test(t)) return { type: 'url', url: t }
    throw new Error('Enter a GitHub repository (owner/name) or an https address ending in .json.')
  }

  private validCatalog(j: any): { name: string; description?: string; owner?: string; plugins: any[] } {
    if (!j || typeof j !== 'object' || !Array.isArray(j.plugins)) throw new Error('That is not a plugin marketplace (no list of plugins found).')
    if (typeof j.name !== 'string' || !NAME.test(j.name)) throw new Error('The marketplace has no usable name.')
    return { name: j.name, description: typeof j.description === 'string' ? j.description : undefined, owner: authorOf(j.owner), plugins: j.plugins.filter((p: any) => p && typeof p.name === 'string' && NAME.test(p.name) && p.source !== undefined) }
  }

  private async load(src: MarketplaceRecord['source']): Promise<{ cat: ReturnType<PluginManager['validCatalog']>; tree?: { root: string; cleanup: () => void } }> {
    if (src.type === 'url') return { cat: this.validCatalog(JSON.parse(await this.net.text(src.url, 5 * 1024 * 1024))) }
    const tree = await this.fetchTree(src.repo, undefined, MAX_MARKETPLACE)
    try {
      const j = readOptionalJson(join(tree.root, '.claude-plugin', 'marketplace.json'))
      if (!j) throw new Error('No .claude-plugin/marketplace.json in that repository.')
      return { cat: this.validCatalog(j), tree }
    } catch (e) {
      tree.cleanup()
      throw e
    }
  }

  private store(name: string, src: MarketplaceRecord['source'], cat: any, tree?: { root: string; cleanup: () => void }) {
    const dest = join(this.mpDir, name)
    const next = dest + '.new'
    rmSync(next, { recursive: true, force: true })
    mkdirSync(next, { recursive: true })
    writeFileSync(join(next, 'marketplace.json'), JSON.stringify(cat))
    if (tree) renameSync(tree.root, join(next, 'repo'))
    rmSync(dest, { recursive: true, force: true })
    renameSync(next, dest)
    tree?.cleanup()
    this.catalogCache.delete(name)
  }

  async addMarketplace(input: string): Promise<PluginsState> {
    const src = this.parseInput(input)
    const { cat, tree } = await this.load(src)
    if (this.state.marketplaces.some((m) => m.name === cat.name)) {
      tree?.cleanup()
      throw new Error(`${cat.name} is already added.`)
    }
    this.store(cat.name, src, { ...cat }, tree)
    this.state.marketplaces.push({ name: cat.name, source: src, addedAt: Date.now(), updatedAt: Date.now() })
    this.save()
    return this.snapshot()
  }

  async refreshMarketplace(name: string): Promise<PluginsState> {
    const m = this.state.marketplaces.find((x) => x.name === name)
    if (!m) throw new Error('Unknown marketplace.')
    const { cat, tree } = await this.load(m.source)
    if (cat.name !== name) {
      tree?.cleanup()
      throw new Error('The marketplace changed its name, so it was not updated.')
    }
    this.store(name, m.source, cat, tree)
    m.updatedAt = Date.now()
    this.save()
    return this.snapshot()
  }

  removeMarketplace(name: string): PluginsState {
    this.state.marketplaces = this.state.marketplaces.filter((m) => m.name !== name)
    rmSync(join(this.mpDir, name), { recursive: true, force: true })
    this.catalogCache.delete(name)
    this.save()
    return this.snapshot()
  }

  private entries(name: string): any[] {
    const hit = this.catalogCache.get(name)
    if (hit) return hit
    const j = readOptionalJson(join(this.mpDir, name, 'marketplace.json'))
    const c: any[] = Array.isArray(j?.plugins) ? j.plugins.filter((p: any) => p && typeof p.name === 'string' && NAME.test(p.name) && p.source !== undefined) : []
    this.catalogCache.set(name, c)
    return c
  }

  // ---------- state for the interface ----------
  snapshot(): PluginsState {
    const installed = new Map(this.state.installed.map((i) => [i.key, i]))
    const marketplaces: MarketplaceInfo[] = this.state.marketplaces.map((m) => {
      const j = readOptionalJson(join(this.mpDir, m.name, 'marketplace.json'))
      return { name: m.name, source: m.source.type === 'github' ? m.source.repo : m.source.url, description: typeof j?.description === 'string' ? j.description : undefined, owner: authorOf(j?.owner), pluginCount: this.entries(m.name).length, updatedAt: m.updatedAt }
    })
    const catalog: CatalogPlugin[] = []
    for (const m of this.state.marketplaces)
      for (const e of this.entries(m.name)) {
        const key = `${e.name}@${m.name}`
        const rec = installed.get(key)
        const src = resolveSource(e.source)
        const sha = src.kind === 'github' ? src.sha : undefined
        const relativeOk = src.kind !== 'relative' || m.source.type === 'github'
        catalog.push({
          key,
          name: e.name,
          displayName: typeof e.displayName === 'string' ? e.displayName : undefined,
          marketplace: m.name,
          description: typeof e.description === 'string' ? e.description : '',
          category: typeof e.category === 'string' ? e.category : undefined,
          author: authorOf(e.author),
          version: typeof e.version === 'string' ? e.version : undefined,
          homepage: typeof e.homepage === 'string' && /^https?:\/\//.test(e.homepage) ? e.homepage : undefined,
          tags: Array.isArray(e.tags) ? e.tags.filter((t: unknown) => typeof t === 'string').slice(0, 6) : undefined,
          installed: !!rec,
          updateAvailable: !!rec && ((!!sha && !!rec.sha && sha !== rec.sha) || (!!e.version && !!rec.version && e.version !== rec.version)),
          unsupported: src.kind === 'unsupported' ? src.reason : !relativeOk ? 'Needs a marketplace hosted on GitHub.' : undefined
        })
      }
    const list: InstalledPlugin[] = this.state.installed.map((i) => ({ key: i.key, name: i.name, displayName: i.displayName, marketplace: i.marketplace, version: i.version, enabled: i.enabled, description: i.description, author: i.author, installedAt: i.installedAt, skills: i.skills.length, connectors: Object.keys(this.connectorsOf(i)).length }))
    return { marketplaces, catalog, installed: list }
  }

  // ---------- inspect and install ----------
  /** Gets a plugin's files into a temporary folder of their own, without installing or running anything. */
  private async stage(key: string): Promise<{ dir: string; entry: any; sha?: string; cleanup: () => void }> {
    const [pname, mname] = key.split('@')
    const m = this.state.marketplaces.find((x) => x.name === mname)
    const entry = m && this.entries(mname).find((e) => e.name === pname)
    if (!m || !entry) throw new Error('That plugin is not in a marketplace you added.')
    const src = resolveSource(entry.source)
    if (src.kind === 'unsupported') throw new Error(src.reason)
    const holder = mkdtempSync(join(tmpdir(), 'pengy-plugin-'))
    const dir = join(holder, 'plugin')
    const cleanup = () => rmSync(holder, { recursive: true, force: true })
    try {
      let from: string
      let drop = () => {}
      if (src.kind === 'relative') {
        if (m.source.type !== 'github') throw new Error('Needs a marketplace hosted on GitHub.')
        const repo = join(this.mpDir, mname, 'repo')
        from = resolve(repo, src.path)
        if (!inside(repo, from)) throw new Error('The plugin path leaves the marketplace.')
      } else {
        const tree = await this.fetchTree(src.repo, src.sha ?? src.ref, MAX_PLUGIN)
        drop = tree.cleanup
        from = src.subdir ? resolve(tree.root, src.subdir) : tree.root
        if (!inside(tree.root, from)) throw new Error('The plugin path leaves its repository.')
      }
      if (!existsSync(from) || !statSync(from).isDirectory()) throw new Error('The plugin folder is missing from its source.')
      const sz = measure(from)
      if (sz.bytes > MAX_PLUGIN || sz.files > MAX_FILES) throw new Error('This plugin is too large.')
      cpSync(from, dir, { recursive: true, dereference: false })
      drop()
      return { dir, entry, sha: src.kind === 'github' ? src.sha : undefined, cleanup }
    } catch (e) {
      cleanup()
      throw e
    }
  }

  /** The skills and connectors inside a plugin folder, as the plugin and its marketplace entry describe them. */
  private contents(dir: string, entry: any, installRoot: string) {
    const manifest = readOptionalJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {}
    // Skills: folders named by the entry or manifest, else everything under skills/.
    const declared = [entry?.skills, manifest.skills].flatMap((v) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])).filter((v) => typeof v === 'string')
    const roots = declared.length ? declared : ['./skills']
    const skills: { rel: string; name: string; description: string }[] = []
    const seen = new Set<string>()
    const add = (abs: string) => {
      const md = join(abs, 'SKILL.md')
      const rel = relative(dir, abs)
      if (seen.has(rel) || !/^[A-Za-z0-9._/-]+$/.test(rel) || !existsSync(md)) return
      const meta = (() => {
        try {
          return parseSkillMetadata(md, 'user')
        } catch {
          return null
        }
      })()
      if (!meta) return
      seen.add(rel)
      skills.push({ rel, name: meta.name, description: meta.description })
    }
    for (const r of roots) {
      const abs = resolve(dir, r)
      if (!inside(dir, abs) || !existsSync(abs) || !statSync(abs).isDirectory()) continue
      if (existsSync(join(abs, 'SKILL.md'))) add(abs)
      else for (const e of readdirSync(abs, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.')) add(join(abs, e.name))
    }
    // Connectors: .mcp.json, the manifest, or the marketplace entry.
    const raw: Record<string, any> = {}
    const take = (v: any) => {
      const o = v && typeof v === 'object' ? (v.mcpServers && typeof v.mcpServers === 'object' ? v.mcpServers : v) : {}
      for (const [k, c] of Object.entries(o)) if (c && typeof c === 'object' && ('command' in (c as any) || 'url' in (c as any))) raw[k] = c
    }
    take(readOptionalJson(join(dir, '.mcp.json')))
    for (const v of [manifest.mcpServers, entry?.mcpServers]) {
      if (typeof v === 'string') {
        const f = resolve(dir, v)
        if (inside(dir, f)) take(readOptionalJson(f))
      } else take(v)
    }
    const missing = new Set<string>()
    const text = expand(JSON.stringify({ mcpServers: raw }), installRoot.replace(/\\/g, '\\\\'), missing)
    const connectors = parseMcpConfig(text)
    // Parts of Claude plugins Mempengy does not use yet, so nothing is silently dropped.
    const count = (sub: string) => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub)).filter((f) => !f.startsWith('.')).length : 0)
    const unsupported: string[] = []
    if (count('commands')) unsupported.push(`${count('commands')} command${count('commands') === 1 ? '' : 's'}`)
    if (count('agents')) unsupported.push(`${count('agents')} agent${count('agents') === 1 ? '' : 's'}`)
    if (existsSync(join(dir, 'hooks')) || manifest.hooks || entry?.hooks) unsupported.push('hooks')
    if (entry?.lspServers || manifest.lspServers) unsupported.push('language servers')
    return { skills, connectors, missing: [...missing], unsupported, manifest }
  }

  private fingerprint(skills: { name: string }[], connectors: Record<string, McpServerConfig>, version?: string) {
    return createHash('sha256').update(JSON.stringify({ v: version, s: skills.map((s) => s.name).sort(), c: connectors })).digest('hex').slice(0, 16)
  }

  async inspect(key: string): Promise<PluginPreview> {
    this.sweep()
    const old = this.staged.get(key)
    if (old) rmSync(join(old.dir, '..'), { recursive: true, force: true })
    const st = await this.stage(key)
    try {
      const rec = this.state.installed.find((i) => i.key === key)
      const folder = this.folderOf(key)
      const c = this.contents(st.dir, st.entry, join(this.installedDir, folder))
      const manifest = c.manifest
      const warnings: string[] = []
      if (c.missing.length) warnings.push(`Needs ${c.missing.map((m) => '$' + m).join(', ')} to be set in your environment.`)
      if (!c.skills.length && !Object.keys(c.connectors).length) warnings.push(`Nothing in this plugin works in ${theme.brand.shortName} yet.`)
      const preview: PluginPreview = {
        key,
        name: st.entry.name,
        displayName: typeof st.entry.displayName === 'string' ? st.entry.displayName : undefined,
        description: String(st.entry.description ?? manifest.description ?? ''),
        version: String(st.entry.version ?? manifest.version ?? '') || undefined,
        author: authorOf(st.entry.author) ?? authorOf(manifest.author),
        homepage: typeof st.entry.homepage === 'string' && /^https?:\/\//.test(st.entry.homepage) ? st.entry.homepage : undefined,
        installedVersion: rec?.version,
        skills: c.skills.map((s) => ({ name: s.name, description: s.description })),
        connectors: Object.entries(c.connectors).map(([name, cfg]) => ({ name, kind: 'url' in cfg ? ('url' as const) : ('command' as const), target: 'url' in cfg ? cfg.url : [cfg.command, ...(cfg.args ?? [])].join(' ') })),
        unsupported: c.unsupported,
        warnings,
        fingerprint: this.fingerprint(c.skills, c.connectors, String(st.entry.version ?? manifest.version ?? ''))
      }
      this.staged.set(key, { dir: st.dir, preview, at: Date.now(), sha: st.sha })
      return preview
    } catch (e) {
      st.cleanup()
      throw e
    }
  }

  /** Install exactly what `inspect` showed: if the files changed in between, the user must look again. */
  async install(key: string, fingerprint: string): Promise<PluginsState> {
    const s = this.staged.get(key)
    if (!s) throw new Error('Review the plugin again before installing.')
    if (s.preview.fingerprint !== fingerprint) throw new Error('The plugin changed since you reviewed it. Review it again.')
    const folder = this.folderOf(key)
    const to = join(this.installedDir, folder)
    const next = to + '.new'
    rmSync(next, { recursive: true, force: true })
    cpSync(s.dir, next, { recursive: true, dereference: false })
    const sz = measure(next)
    if (sz.bytes > MAX_PLUGIN || sz.files > MAX_FILES) {
      rmSync(next, { recursive: true, force: true })
      throw new Error('This plugin is too large.')
    }
    rmSync(to, { recursive: true, force: true })
    renameSync(next, to)
    const [name, marketplace] = key.split('@')
    const entry = this.entries(marketplace).find((e) => e.name === name)
    const prev = this.state.installed.find((i) => i.key === key)
    const rec: InstalledRecord = { key, name, marketplace, folder, version: s.preview.version, sha: s.sha, enabled: prev?.enabled ?? true, installedAt: prev?.installedAt ?? Date.now(), description: s.preview.description, author: s.preview.author, displayName: s.preview.displayName, skills: this.contents(to, entry, to).skills.map((x) => x.rel) }
    this.state.installed = [...this.state.installed.filter((i) => i.key !== key), rec]
    this.save()
    this.discard(key)
    this.changed.emit()
    return this.snapshot()
  }

  discard(key: string) {
    const s = this.staged.get(key)
    if (s) rmSync(join(s.dir, '..'), { recursive: true, force: true })
    this.staged.delete(key)
  }

  private sweep() {
    for (const [k, s] of this.staged) if (Date.now() - s.at > 15 * 60_000) this.discard(k)
  }

  dispose() {
    for (const k of [...this.staged.keys()]) this.discard(k)
  }

  toggle(key: string, enabled: boolean): PluginsState {
    const r = this.state.installed.find((i) => i.key === key)
    if (!r) throw new Error('Not installed.')
    r.enabled = enabled
    this.save()
    this.changed.emit()
    return this.snapshot()
  }

  uninstall(key: string): PluginsState {
    const r = this.state.installed.find((i) => i.key === key)
    if (r) rmSync(join(this.installedDir, r.folder), { recursive: true, force: true })
    this.state.installed = this.state.installed.filter((i) => i.key !== key)
    this.save()
    this.changed.emit()
    return this.snapshot()
  }

  private folderOf(key: string) {
    const [p, m] = key.split('@')
    if (!NAME.test(p) || !NAME.test(m)) throw new Error('Bad plugin name.')
    return `${m}__${p}`
  }

  // ---------- what enabled plugins give the agent ----------
  private connectorsOf(r: InstalledRecord): Record<string, McpServerConfig> {
    const dir = join(this.installedDir, r.folder)
    if (!existsSync(dir)) return {}
    const entry = this.entries(r.marketplace).find((e) => e.name === r.name)
    return this.contents(dir, entry, dir).connectors
  }

  /** Connectors of enabled plugins, named `<plugin>` or `<plugin>-<server>`, with the plugin that owns each. */
  connectors(): Record<string, McpServerConfig & { plugin: string }> {
    const out: Record<string, McpServerConfig & { plugin: string }> = {}
    for (const r of this.state.installed.filter((i) => i.enabled)) {
      for (const [server, cfg] of Object.entries(this.connectorsOf(r))) {
        let n = (server === r.name ? r.name : `${r.name}-${server}`).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32)
        for (let i = 2; out[n]; i++) n = n.slice(0, 29) + '-' + i
        out[n] = { ...cfg, plugin: r.displayName ?? r.name }
      }
    }
    return out
  }

  skillItems(): PluginSkill[] {
    const out: PluginSkill[] = []
    for (const r of this.state.installed) {
      const base = join(this.installedDir, r.folder)
      for (const rel of r.skills) {
        const abs = join(base, rel)
        const file = join(abs, 'SKILL.md')
        if (!inside(base, abs) || !existsSync(file)) continue
        const meta = (() => {
          try {
            return parseSkillMetadata(file, 'user')
          } catch {
            return null
          }
        })()
        if (meta) out.push({ folder: r.folder, plugin: r.displayName ?? r.name, dir: basename(rel), rel, file, name: meta.name, description: meta.description })
      }
    }
    return out
  }

  isEnabled(folder: string) {
    return !!this.state.installed.find((i) => i.folder === folder)?.enabled
  }
}

export const newId = () => randomBytes(4).toString('hex')
