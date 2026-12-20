import { FilesystemBackend } from 'deepagents'
import { resolve } from 'node:path'
import { noteFile, staleMessage } from './file-stamps'

/**
 * The workspace file backend with one more rule: an edit or an overwrite of a file that changed since the agent last read it
 * is refused. Everything else is the stock backend, which already confines paths to the workspace.
 */
export class GuardedFilesystemBackend extends FilesystemBackend {
  private root: string

  constructor(opts: { rootDir: string; virtualMode?: boolean }) {
    super(opts)
    this.root = resolve(opts.rootDir)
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
    const stale = staleMessage(this.real(filePath), filePath)
    if (stale) return { error: stale }
    const out = await super.edit(filePath, oldString, newString, replaceAll)
    noteFile(this.real(filePath))
    return out
  }

  async write(filePath: string, content: string) {
    const stale = staleMessage(this.real(filePath), filePath)
    if (stale) return { error: stale }
    const out = await super.write(filePath, content)
    noteFile(this.real(filePath))
    return out
  }
}
