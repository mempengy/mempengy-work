import { FilesystemBackend } from 'deepagents'
import { resolve } from 'node:path'
import { inGitDir } from '../../shared/sensitive-paths'
import { readFileSync } from 'node:fs'
import { noteFile, staleMessage } from './file-stamps'
import { notFoundHint } from './edit-hints'

const GIT_REFUSAL = (p: string) => `'${p}' is inside .git, which the file tools never write. Use the git tools to read history.`

const READ_ONLY = 'This folder is read-only for a background worker. Change files in the main folder only.'

/**
 * The workspace file backend with one more rule: an edit or an overwrite of a file that changed since the agent last read it
 * is refused. Everything else is the stock backend, which already confines paths to the workspace.
 */
export class GuardedFilesystemBackend extends FilesystemBackend {
  private root: string
  private readOnly: boolean

  constructor(opts: { rootDir: string; virtualMode?: boolean; readOnly?: boolean }) {
    super(opts)
    this.root = resolve(opts.rootDir)
    this.readOnly = !!opts.readOnly
  }

  async delete(filePath: string) {
    if (this.readOnly) return { error: READ_ONLY }
    if (inGitDir(filePath)) return { error: GIT_REFUSAL(filePath) }
    return super.delete(filePath)
  }

  private real(path: string) {
    return resolve(this.root, path.replace(/^\/+/, ''))
  }

  async read(filePath: string, offset?: number, limit?: number) {
    const out = await super.read(filePath, offset, limit)
    noteFile(this.real(filePath))
    return out
  }

  async edit(filePath: string, oldString: string, newString: string, replaceAll?: boolean) {
    if (this.readOnly) return { error: READ_ONLY }
    if (inGitDir(filePath)) return { error: GIT_REFUSAL(filePath) }
    const stale = staleMessage(this.real(filePath), filePath)
    if (stale) return { error: stale }
    const out = await super.edit(filePath, oldString, newString, replaceAll)
    noteFile(this.real(filePath))
    if (out.error && /not found in file/i.test(out.error) && !/^Error: File /.test(out.error)) {
      try {
        const hint = notFoundHint(readFileSync(this.real(filePath), 'utf8'), oldString)
        if (hint) return { ...out, error: out.error + hint }
      } catch {
        // the plain error stands
      }
    }
    return out
  }

  async write(filePath: string, content: string) {
    if (this.readOnly) return { error: READ_ONLY }
    if (inGitDir(filePath)) return { error: GIT_REFUSAL(filePath) }
    const stale = staleMessage(this.real(filePath), filePath)
    if (stale) return { error: stale }
    const out = await super.write(filePath, content)
    noteFile(this.real(filePath))
    return out
  }
}
