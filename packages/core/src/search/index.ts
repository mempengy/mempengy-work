import { AstGrepBackend, astGrepWorks, bundledAstGrep } from './ast-grep';
import { bundledRipgrep, RipgrepBackend, ripgrepWorks } from './ripgrep';
import { NodeBackend } from './node';
import type { SearchBackend } from './types';

export * from './types';

/**
 * Picks the best search backend that works on this machine, once. Order: a ripgrep bundled with the app, then one on the PATH,
 * then the plain Node walk. A faster or smarter backend (an index, a code graph) goes first in this list when there is one.
 * Also resolves ast-grep on demand for structural code search.
 */
export class SearchService {
  private chosen: Promise<SearchBackend> | null = null;
  private ast: Promise<AstGrepBackend | null> | null = null;

  constructor(
    private candidates: () => string[] = () => [process.env.PENGY_RG, bundledRipgrep(), 'rg'].filter((path): path is string => !!path),
    private astCandidates: () => string[] = () => [process.env.PENGY_SG, bundledAstGrep(), 'ast-grep', 'sg'].filter((path): path is string => !!path)
  ) {}

  backend(): Promise<SearchBackend> {
    return (this.chosen ??= (async () => {
      for (const bin of this.candidates()) {
        if (await ripgrepWorks(bin)) {
          return new RipgrepBackend(bin);
        }
      }

      return new NodeBackend();
    })());
  }

  astGrep(): Promise<AstGrepBackend | null> {
    return (this.ast ??= (async () => {
      for (const bin of this.astCandidates()) {
        if (await astGrepWorks(bin)) {
          return new AstGrepBackend(bin);
        }
      }

      return null;
    })());
  }

  /** Forget the choice, so the next search looks again (after settings change, say). */
  reset() {
    this.chosen = null;
    this.ast = null;
  }
}
