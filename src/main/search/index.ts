import { bundledRipgrep, RipgrepBackend, ripgrepWorks } from './ripgrep'
import { NodeBackend } from './node'
import type { SearchBackend } from './types'

export * from './types'

/**
 * Picks the best search backend that works on this machine, once. Order: a ripgrep bundled with the app, then one on the PATH,
 * then the plain Node walk. A faster or smarter backend (an index, a code graph) goes first in this list when there is one.
 */
export class SearchService {
  private chosen: Promise<SearchBackend> | null = null

  constructor(private candidates: () => string[] = () => [process.env.PENGY_RG, bundledRipgrep(), 'rg'].filter((p): p is string => !!p)) {}

  backend(): Promise<SearchBackend> {
    return (this.chosen ??= (async () => {
      for (const bin of this.candidates()) if (await ripgrepWorks(bin)) return new RipgrepBackend(bin)
      return new NodeBackend()
    })())
  }

  /** Forget the choice, so the next search looks again (after settings change, say). */
  reset() {
    this.chosen = null
  }
}
