import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { McpServerInfo, McpServerInput } from '../../shared/ipc'
import { MultiServerMCPClient } from '@langchain/mcp-adapters'

/** One server in `mcp.json`, in the same shape other MCP clients use: a local command, or a URL. */
export type McpServerConfig = { command: string; args?: string[]; env?: Record<string, string> } | { url: string; headers?: Record<string, string> }

export interface McpStatus {
  server: string
  ok: boolean
  tools: string[]
  error?: string
}

/** Splits a command line on spaces, keeping "quoted parts" together. */
export function splitCommand(line: string): string[] {
  return (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((p) => p.replace(/^(["'])(.*)\1$/, '$2'))
}

/** Reads `{ "mcpServers": { name: config } }`. Anything malformed is dropped; a bad file means no servers. */
export function parseMcpConfig(raw: string): Record<string, McpServerConfig> {
  let j: any
  try {
    j = JSON.parse(raw)
  } catch {
    return {}
  }
  const out: Record<string, McpServerConfig> = {}
  for (const [name, c] of Object.entries<any>(j?.mcpServers ?? {})) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || !c || typeof c !== 'object') continue
    if (typeof c.command === 'string' && c.command) out[name] = { command: c.command, args: Array.isArray(c.args) ? c.args.map(String) : [], env: c.env && typeof c.env === 'object' ? c.env : undefined }
    else if (typeof c.url === 'string' && /^https?:\/\//.test(c.url)) out[name] = { url: c.url, headers: c.headers && typeof c.headers === 'object' ? c.headers : undefined }
  }
  return out
}

/**
 * Connects to the servers in `mcp.json` and hands their tools to the agent, named `<server>_<tool>`.
 * Loaded once, on first use; a server that fails to start is reported in `status` and skipped, never fatal.
 */
export class McpManager {
  private loaded?: Promise<any[]>
  status: McpStatus[] = []

  constructor(private file: string) {}

  tools(): Promise<any[]> {
    return (this.loaded ??= this.load())
  }

  private async load(): Promise<any[]> {
    const servers = this.config()
    const all: any[] = []
    this.status = []
    for (const [name, cfg] of Object.entries(servers)) {
      // One client per server, so one failure cannot hide the others.
      const c = new MultiServerMCPClient({ mcpServers: { [name]: cfg as any }, prefixToolNameWithServerName: true, additionalToolNamePrefix: '', throwOnLoadError: true })
      try {
        const t = await Promise.race([c.getTools(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timed out after 20 s')), 20_000))])
        all.push(...t)
        this.status.push({ server: name, ok: true, tools: t.map((x: any) => x.name) })
        ;(this.clients ??= []).push(c)
      } catch (e: any) {
        this.status.push({ server: name, ok: false, tools: [], error: String(e?.message ?? e) })
        void c.close().catch(() => {})
      }
    }
    return all
  }
  private clients?: MultiServerMCPClient[]

  private config(): Record<string, McpServerConfig> {
    return existsSync(this.file) ? parseMcpConfig(readFileSync(this.file, 'utf8')) : {}
  }

  private write(servers: Record<string, McpServerConfig>) {
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, JSON.stringify({ mcpServers: servers }, null, 2), { mode: 0o600 }) // may hold tokens
    renameSync(tmp, this.file)
  }

  /** What the interface may show: where each server points, and which env/header names are set, never their values. */
  async list(): Promise<McpServerInfo[]> {
    await this.tools()
    return Object.entries(this.config()).map(([name, c]) => {
      const st = this.status.find((x) => x.server === name)
      const url = 'url' in c
      return { name, kind: url ? 'url' : 'command', target: url ? c.url : [c.command, ...(c.args ?? [])].join(' '), secretNames: Object.keys((url ? c.headers : c.env) ?? {}), ok: st?.ok, tools: st?.tools ?? [], error: st?.error }
    })
  }

  async save(name: string, input: McpServerInput): Promise<McpServerInfo[]> {
    if (!/^[A-Za-z0-9-]{1,32}$/.test(name)) throw new Error('Name: letters, digits and dashes only (max 32).')
    const servers = this.config()
    if (servers[name]) throw new Error(`There is already a server called ${name}.`)
    const t = input.target.trim()
    if (!t) throw new Error('Enter a command or a URL.')
    const pairs = Object.fromEntries(input.secrets.filter((p) => p.name.trim()).map((p) => [p.name.trim(), p.value]))
    const has = Object.keys(pairs).length > 0
    if (/^https?:\/\//.test(t)) servers[name] = { url: t, headers: has ? pairs : undefined }
    else {
      const [command, ...args] = splitCommand(t)
      servers[name] = { command, args, env: has ? pairs : undefined }
    }
    this.write(servers)
    await this.reload()
    return this.list()
  }

  async remove(name: string): Promise<McpServerInfo[]> {
    const servers = this.config()
    delete servers[name]
    this.write(servers)
    await this.reload()
    return this.list()
  }

  /** Forget what was loaded; the next run reconnects (after editing mcp.json). */
  async reload() {
    this.loaded = undefined
    await this.close()
  }

  async close() {
    await Promise.all((this.clients ?? []).map((c) => c.close().catch(() => {})))
    this.clients = undefined
  }
}
