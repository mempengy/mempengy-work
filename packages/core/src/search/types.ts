/** What a text search asks for. Paths are relative to the workspace and never leave it. */
export interface TextQuery {
  pattern: string;
  /** A folder or file inside the workspace. Defaults to the whole workspace. */
  path?: string;
  /** Only files whose path matches, such as `*.ts` or `src/**\/*.tsx`. */
  glob?: string;
  ignoreCase?: boolean;
  /** Treat the pattern as plain text, not a regular expression. */
  fixed?: boolean;
  /** Lines of context before and after each match. */
  context?: number;
  /** Most matching lines to return. */
  limit?: number;
}

export interface FilesQuery {
  glob?: string;
  path?: string;
  limit?: number;
  /** The most `limit` may ask for. The agent's tool keeps the default. */
  maxLimit?: number;
}

/** What a structural (AST) search asks for. Paths are relative to the workspace and never leave it. */
export interface AstQuery {
  pattern: string;
  /** Language name (e.g. ts, tsx, js, py, java, go, rs). Optional: inferred per file when omitted. */
  lang?: string;
  /** A folder or file inside the workspace. Defaults to the whole workspace. */
  path?: string;
  /** Only files whose path matches, such as `*.ts` or `src/**\/*.tsx`. */
  glob?: string;
  /** Most matches to return. */
  limit?: number;
}

/** The answer, already shaped for the model: capped, with a note when something was left out. */
export interface SearchResult {
  /** `path:line:text` lines, with `--` between context groups. Empty when nothing matched. */
  text: string;
  matches: number;
  truncated: boolean;
}

export interface AstSearchResult extends SearchResult {
  /** Non-fatal diagnostic from ast-grep (for example, a pattern containing an ERROR node). */
  warning?: string;
}

export interface FilesResult {
  files: string[];
  truncated: boolean;
}

/**
 * Where code search comes from. The agent sees stable tools whatever sits behind them: ripgrep today, a bundled index
 * (such as hypergrep) later, and a plain Node walk when neither is available.
 */
export interface SearchBackend {
  readonly name: string;
  text(root: string, query: TextQuery): Promise<SearchResult>;
  files(root: string, query: FilesQuery): Promise<FilesResult>;
}
