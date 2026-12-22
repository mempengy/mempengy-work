import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, lstatSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import type { DatabaseSync } from 'node:sqlite'
import yazl from 'yazl'
import { encodeRow, FORMAT, FORMAT_VERSION, MANIFEST, MEMORY, tablePath, TABLES, type Manifest, type ManifestFile, type TableName } from './format'
import { theme } from '../../themes/active'

export interface Progress {
  /** What is being written, in words: "Chats", "Documents", "Attachments", "Workspace files". */
  phase: string
  done?: number
  total?: number
  bytes: number
  totalBytes: number
  /** The last step has no percentage: closing the file. */
  finishing?: boolean
}

export interface ExportOptions {
  db: DatabaseSync
  /** The folder that holds `attachments/`. */
  dir: string
  workspaceRoot: string
  appVersion: string
  memory: unknown[]
  /** Where the zip goes. It is written under a `.part` name first and renamed when complete. */
  out: string
  signal?: AbortSignal
  onProgress?: (p: Progress) => void
  /** Plain-reading copies (Markdown) made from the database; the importer ignores them. */
  readable?: () => Iterable<{ path: string; content: string }>
}

const SKIP_DIRS = new Set(['node_modules'])

interface FileItem { abs: string; name: string; size: number }

/** Regular files under `root`, as zip names under `prefix`. Links are skipped: they could lead outside the folder. */
function listFiles(root: string, prefix: string): FileItem[] {
  const out: FileItem[] = []
  const walk = (abs: string) => {
    let names: string[]
    try {
      names = readdirSync(abs)
    } catch {
      return
    }
    for (const n of names) {
      const p = join(abs, n)
      let st
      try {
        st = lstatSync(p)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(n)) walk(p)
      } else if (st.isFile()) out.push({ abs: p, name: `${prefix}/${relative(root, p).split(sep).join('/')}`, size: st.size })
    }
  }
  walk(root)
  return out
}

/** A phase label per table: what the person sees while it is written. */
const PHASE: Partial<Record<TableName, string>> = { artifacts: 'Documents', artifact_versions: 'Documents', comments: 'Documents' }

export class ExportCancelled extends Error {
  constructor() {
    super('Export cancelled.')
  }
}

export async function exportAll(o: ExportOptions): Promise<{ path: string; bytes: number }> {
  const { db } = o
  const attachments = listFiles(join(o.dir, 'attachments'), 'attachments')
  const workspace = listFiles(o.workspaceRoot, 'workspaces')
  const count = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n)
  const chatsTotal = count('SELECT COUNT(*) AS n FROM threads')
  const dbBytes = count('SELECT page_count * page_size AS n FROM pragma_page_count, pragma_page_size')
  const fileBytes = [...attachments, ...workspace].reduce((n, f) => n + f.size, 0)
  const totalBytes = dbBytes + fileBytes

  const manifestFiles: Record<string, ManifestFile> = {}
  let bytes = 0
  let last: Progress = { phase: 'Chats', bytes: 0, totalBytes }
  const report = (patch: Partial<Progress> = {}) => {
    last = { ...last, ...patch, bytes, totalBytes }
    o.onProgress?.(last)
  }
  const aborted = () => {
    if (o.signal?.aborted) throw new ExportCancelled()
  }

  const part = `${o.out}.part`
  const sink = createWriteStream(part)
  const zip = new yazl.ZipFile()
  const finished = new Promise<void>((resolve, reject) => {
    sink.once('finish', resolve)
    sink.once('error', reject)
    zip.outputStream.once('error', reject)
  })
  finished.catch(() => {})
  zip.outputStream.pipe(sink)
  const onAbort = () => ((zip.outputStream as unknown as Readable).destroy(), sink.destroy())
  o.signal?.addEventListener('abort', onAbort, { once: true })

  /** Adds one entry and waits until the zip has taken all of it, so files are opened one at a time. */
  const add = (source: Readable, name: string) =>
    new Promise<void>((resolve, reject) => {
      const hash = createHash('sha256')
      let size = 0
      const tap = new Transform({
        transform(chunk: Buffer, _e, cb) {
          hash.update(chunk)
          size += chunk.length
          bytes += chunk.length
          report()
          cb(null, chunk)
        },
        flush(cb) {
          manifestFiles[name] = { size, sha256: hash.digest('hex') }
          cb()
        }
      })
      tap.once('end', resolve)
      tap.once('error', reject)
      source.once('error', (e) => tap.destroy(e))
      zip.addReadStream(source.pipe(tap), name)
    })

  const text = (name: string, content: string) => add(Readable.from([Buffer.from(content)]), name)

  /** Rows as JSON Lines, in 64 KB pieces. */
  function* lines(table: TableName): Generator<Buffer> {
    const order = table === 'items' ? 'thread_id, id' : 'rowid'
    let buf = ''
    let seen = ''
    let chats = 0
    for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).iterate()) {
      buf += JSON.stringify(encodeRow(row)) + '\n'
      if (table === 'items' && row.thread_id !== seen) {
        seen = String(row.thread_id)
        chats++
        if (chats % 5 === 0) report({ done: chats })
      }
      if (buf.length > 65536) {
        yield Buffer.from(buf)
        buf = ''
      }
    }
    if (buf) yield Buffer.from(buf)
  }

  try {
    for (const t of TABLES) {
      aborted()
      const chatsPhase = !PHASE[t]
      report({ phase: PHASE[t] ?? 'Chats', ...(chatsPhase ? { done: 0, total: chatsTotal } : { done: undefined, total: undefined }) })
      await add(Readable.from(lines(t)), tablePath(t))
    }
    for (const [phase, files] of [['Attachments', attachments], ['Workspace files', workspace]] as const) {
      report({ phase, done: 0, total: files.length })
      let n = 0
      for (const f of files) {
        aborted()
        try {
          if (!statSync(f.abs).isFile()) continue
        } catch {
          continue
        }
        await add(createReadStream(f.abs), f.name)
        report({ done: ++n })
      }
    }
    report({ phase: 'Readable copies', done: undefined, total: undefined })
    if (o.readable) for (const r of o.readable()) (aborted(), await text(r.path, r.content))
    await text(MEMORY, JSON.stringify(o.memory, null, 2))

    aborted()
    report({ finishing: true })
    const manifest: Manifest = {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      appVersion: o.appVersion,
      dbSchemaVersion: count('SELECT COUNT(*) AS n FROM __drizzle_migrations'),
      exportedAt: Date.now(),
      workspaceRoot: o.workspaceRoot,
      counts: {
        chats: chatsTotal,
        projects: count('SELECT COUNT(*) AS n FROM projects'),
        artifacts: count('SELECT COUNT(*) AS n FROM artifacts'),
        attachments: attachments.filter((f) => !f.name.endsWith('.json')).length,
        workspaceFiles: workspace.length,
        memoryNotes: o.memory.length
      },
      files: manifestFiles
    }
    zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2)), MANIFEST)
    zip.addBuffer(Buffer.from(README), 'README.txt')
    zip.end()
    await finished
    aborted()
    renameSync(part, o.out)
    return { path: o.out, bytes: statSync(o.out).size }
  } catch (e) {
    onAbort()
    rmSync(part, { force: true })
    if (o.signal?.aborted) throw new ExportCancelled()
    throw e
  } finally {
    o.signal?.removeEventListener('abort', onAbort)
  }
}

const README = `This is an export from ${theme.brand.persona}.

data/        Your chats, documents, comments and settings of the app, one JSON Lines file per table. ${theme.brand.persona} reads these when you import.
attachments/ Files you attached to chats.
workspaces/  Files ${theme.brand.persona} made in its workspaces.
readable/    Chats and documents as plain Markdown, for reading. ${theme.brand.persona} ignores this folder on import.
memory.json  What ${theme.brand.persona} remembers about you.
manifest.json  What is in this file, with a checksum for each part.

API keys and other secrets are never included. To bring this data back, open Settings, then Data, then Import data.
`
