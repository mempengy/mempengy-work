import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseSkillMetadata } from 'deepagents'
import type { SkillInfo } from '../shared/ipc'
import { PLUGIN_SKILLS_ROUTE, type PluginSkill } from './plugins'

/** Where the agent sees skills: user ones through a route into app data, project ones inside the workspace. */
export const USER_SKILLS_ROUTE = '/skills/user/'
export const PROJECT_SKILLS_DIR = '.pengy/skills'

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
const MAX_BYTES = 10 * 1024 * 1024
const MAX_FILES = 500

export const isSkillName = (n: string) => n.length <= 64 && NAME.test(n)

/** Total size and file count of a folder, refusing symlinks (a skill must not point outside itself). */
function measure(dir: string): { bytes: number; files: number } {
  let bytes = 0
  let files = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) throw new Error(`The folder contains a link (${e.name}), which is not allowed.`)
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

/**
 * Skills the agent can use. User skills live in app data and follow you between folders; project skills live in the
 * open folder under `.pengy/skills` and travel with it. Which ones are on is a user setting.
 */
export class SkillStore {
  constructor(
    readonly userDir: string,
    private getWorkspace: () => string | null,
    private getDisabled: () => string[],
    private setDisabled: (ids: string[]) => void,
    /** Skills that installed plugins bring, and whether each plugin is on. */
    private plugins: () => { items: PluginSkill[]; enabled: (folder: string) => boolean } = () => ({ items: [], enabled: () => false })
  ) {
    mkdirSync(userDir, { recursive: true })
  }

  private scan(dir: string, source: 'user' | 'project'): SkillInfo[] {
    if (!existsSync(dir)) return []
    const out: SkillInfo[] = []
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      const md = join(dir, e.name, 'SKILL.md')
      const id = `${source}:${e.name}`
      const disabled = this.getDisabled().includes(id)
      let meta: ReturnType<typeof parseSkillMetadata> = null
      try {
        if (existsSync(md)) meta = parseSkillMetadata(md, source)
      } catch {
        meta = null
      }
      out.push({ id, dir: e.name, source, name: meta?.name ?? e.name, description: meta?.description ?? '', enabled: !!meta && !disabled, error: meta ? undefined : existsSync(md) ? 'SKILL.md needs a name and a description at the top.' : 'No SKILL.md in this folder.' })
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  private pluginSkills(): SkillInfo[] {
    const { items, enabled } = this.plugins()
    return items.map((k) => {
      const id = `plugin:${k.folder}:${k.dir}`
      return { id, dir: k.dir, source: 'plugin' as const, plugin: k.plugin, name: k.name, description: k.description, enabled: enabled(k.folder) && !this.getDisabled().includes(id) }
    })
  }

  list(): SkillInfo[] {
    const ws = this.getWorkspace()
    return [...(ws ? this.scan(join(ws, PROJECT_SKILLS_DIR), 'project') : []), ...this.scan(this.userDir, 'user'), ...this.pluginSkills()]
  }

  /** Paths for the agent, one per enabled skill. Project skills come last, so they win over a user skill of the same name. */
  sources(): string[] {
    const on = this.list().filter((s) => s.enabled)
    const byId = new Map(this.plugins().items.map((k) => [`plugin:${k.folder}:${k.dir}`, k]))
    // Later sources win on a name clash: plugins first, then yours, then the folder's.
    return [...on.filter((s) => s.source === 'plugin').map((s) => `${PLUGIN_SKILLS_ROUTE}${byId.get(s.id)!.folder}/${byId.get(s.id)!.rel}/`), ...on.filter((s) => s.source === 'user').map((s) => `${USER_SKILLS_ROUTE}${s.dir}/`), ...on.filter((s) => s.source === 'project').map((s) => `/${PROJECT_SKILLS_DIR}/${s.dir}/`)]
  }

  toggle(id: string, enabled: boolean) {
    const set = new Set(this.getDisabled())
    if (enabled) set.delete(id)
    else set.add(id)
    this.setDisabled([...set])
    return this.list()
  }

  private pathOf(id: string): string {
    if (id.startsWith('plugin:')) throw new Error('This skill comes from a plugin. Manage it in Plugins.')
    const [source, dir] = id.split(':')
    const ws = this.getWorkspace()
    if ((source !== 'user' && source !== 'project') || !dir || !NAME.test(dir)) throw new Error('Unknown skill.')
    if (source === 'project' && !ws) throw new Error('Open a folder first.')
    return source === 'user' ? join(this.userDir, dir) : join(ws!, PROJECT_SKILLS_DIR, dir)
  }

  read(id: string): string {
    if (id.startsWith('plugin:')) {
      const k = this.plugins().items.find((x) => `plugin:${x.folder}:${x.dir}` === id)
      return k && existsSync(k.file) ? readFileSync(k.file, 'utf8').slice(0, 20_000) : ''
    }
    const f = join(this.pathOf(id), 'SKILL.md')
    return existsSync(f) ? readFileSync(f, 'utf8').slice(0, 20_000) : ''
  }

  /** Copy a folder holding a SKILL.md into the user skills. The folder name becomes the skill's id. */
  importFolder(src: string) {
    const from = resolve(src)
    if (!existsSync(join(from, 'SKILL.md'))) throw new Error('That folder has no SKILL.md in it.')
    const dir = basename(from).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    if (!isSkillName(dir)) throw new Error('Rename the folder to lowercase letters, digits and dashes, then try again.')
    if (!parseSkillMetadata(join(from, 'SKILL.md'), 'user')) throw new Error('SKILL.md needs a name and a description at the top.')
    if (lstatSync(from).isSymbolicLink()) throw new Error('That folder is a link, which is not allowed.')
    const m = measure(from)
    if (m.bytes > MAX_BYTES || m.files > MAX_FILES) throw new Error(`That folder is too large to be a skill (limit ${MAX_FILES} files, 10 MB).`)
    const to = join(this.userDir, dir)
    if (existsSync(to)) throw new Error(`You already have a skill called ${dir}. Remove it first to replace it.`)
    cpSync(from, to, { recursive: true, dereference: false })
    return this.list()
  }

  create(name: string, description: string, body: string, where: 'user' | 'project' = 'user') {
    const n = name.trim()
    if (!isSkillName(n)) throw new Error('Name: lowercase letters, digits and dashes, such as weekly-report.')
    const d = description.trim().replace(/\s+/g, ' ')
    if (!d) throw new Error('Describe when Pengy should use this skill.')
    if (d.length > 1024) throw new Error('Keep the description under 1,024 characters.')
    const ws = this.getWorkspace()
    if (where === 'project' && !ws) throw new Error('Open a folder first.')
    const dir = where === 'user' ? join(this.userDir, n) : join(ws!, PROJECT_SKILLS_DIR, n)
    if (existsSync(dir)) throw new Error(`There is already a skill called ${n} there.`)
    mkdirSync(dir, { recursive: true })
    const q = JSON.stringify(d) // a JSON string is a valid YAML string
    writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${n}\ndescription: ${q}\n---\n\n${body.trim() || `# ${n}\n\nSteps for Pengy to follow.`}\n`)
    return this.list()
  }

  remove(id: string) {
    const dir = this.pathOf(id)
    if (!existsSync(dir)) return this.list()
    rmSync(dir, { recursive: true, force: true })
    this.setDisabled(this.getDisabled().filter((x) => x !== id))
    return this.list()
  }
}
