import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import type { SandboxHandle } from '../sandbox';
import { LspClient } from './client';
import { langOf, languageIdOf, languagesIn, serverCommand, type LangId } from './servers';

const IDLE_MS = 5 * 60_000;
const START_TIMEOUT_MS = 30_000;
const RETRY_AFTER_MS = 2 * 60_000;

const KINDS = [
  '',
  'file',
  'module',
  'namespace',
  'package',
  'class',
  'method',
  'property',
  'field',
  'constructor',
  'enum',
  'interface',
  'function',
  'variable',
  'constant',
  'string',
  'number',
  'boolean',
  'array',
  'object',
  'key',
  'null',
  'enum member',
  'struct',
  'event',
  'operator',
  'type parameter'
];

export const kindName = (k: number) => KINDS[k] || 'symbol';

interface Pos {
  line: number;
  character: number;
}
interface Loc {
  uri: string;
  range: { start: Pos; end: Pos };
}
interface DocSym {
  name: string;
  kind: number;
  range: { start: Pos };
  selectionRange?: { start: Pos };
  children?: DocSym[];
  location?: Loc;
}
interface WsSym {
  name: string;
  kind: number;
  containerName?: string;
  location: Loc;
}

export interface Place {
  path: string;
  line: number;
  text: string;
  kind?: string;
  name?: string;
  container?: string;
}

/** Finds the position of `symbol` as a whole word: on `line` (1-based) when given, otherwise its first occurrence in the text. */
export function findSymbol(text: string, symbol: string, line?: number): Pos | null {
  const re = new RegExp(`(^|[^\\w$])(${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![\\w$])`);
  const lines = text.split('\n');
  const scan = line ? [line - 1] : lines.keys();
  for (const i of scan) {
    const m = lines[i] !== undefined ? re.exec(lines[i]) : null;
    if (m) {
      return { line: i, character: m.index + m[1].length };
    }
  }

  return null;
}

interface Session {
  client: LspClient;
  handle: SandboxHandle;
  open: Map<string, { version: number; mtime: number }>;
  /** When the files edited since were last passed on to the server. */
  refreshedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface LspDeps {
  /** Starts a program with stdin and stdout open, inside the sandbox, with the folder as its working directory. */
  spawn: (root: string, command: string) => SandboxHandle;
}

/** Code navigation from language servers: one server per project and language, started when first needed and stopped when idle. */
export class LspService {
  private sessions = new Map<string, Promise<Session | null>>();
  private failed = new Map<string, number>();

  constructor(private d: LspDeps) {}

  /** The languages this project has a working server for, or why not. */
  async available(root: string): Promise<{ langs: LangId[]; missing: string[] }> {
    const langs: LangId[] = [];
    const missing: string[] = [];
    for (const l of languagesIn(root)) {
      (serverCommand(l, root) ? langs : missing).push(l as never);
    }

    return { langs, missing };
  }

  private async session(root: string, lang: LangId): Promise<Session | null> {
    const key = `${root}\0${lang}`;
    const failedAt = this.failed.get(key);
    if (failedAt && Date.now() - failedAt < RETRY_AFTER_MS) {
      return null;
    }

    let p = this.sessions.get(key);
    if (!p) {
      p = this.start(root, lang).catch(() => null);
      this.sessions.set(key, p);
      void p.then((s) => {
        if (!s || !s.client.alive) {
          this.sessions.delete(key);
          this.failed.set(key, Date.now());
        }
      });
    }

    const s = await p;
    if (s && !s.client.alive) {
      this.sessions.delete(key);

      return this.session(root, lang);
    }

    return s;
  }

  private async start(root: string, lang: LangId): Promise<Session | null> {
    const command = serverCommand(lang, root);
    if (!command) {
      return null;
    }

    const handle = this.d.spawn(root, command);
    if (!handle.write || !handle.onStdout) {
      handle.kill();

      return null;
    }

    let onData: (c: Buffer) => void = () => {};
    let onClose: () => void = () => {};
    handle.onStdout((c) => onData(c));
    handle.onClose(() => onClose());
    handle.onError(() => onClose());
    const client = new LspClient({
      write: (s) => handle.write!(s),
      onData: (cb) => (onData = cb),
      onClose: (cb) => (onClose = cb),
      kill: () => handle.kill()
    });
    const s: Session = { client, handle, open: new Map(), refreshedAt: Date.now(), timer: null };
    try {
      await client.request(
        'initialize',
        {
          processId: process.pid,
          rootUri: pathToFileURL(root).href,
          workspaceFolders: [{ uri: pathToFileURL(root).href, name: 'workspace' }],
          capabilities: {
            textDocument: { definition: { linkSupport: false }, references: {}, documentSymbol: { hierarchicalDocumentSymbolSupport: true } },
            workspace: { symbol: {} }
          }
        },
        START_TIMEOUT_MS
      );
      client.notify('initialized', {});
    } catch {
      client.close();

      return null;
    }

    this.touch(s, root, lang);

    return s;
  }

  private touch(s: Session, root: string, lang: LangId) {
    if (s.timer) {
      clearTimeout(s.timer);
    }

    s.timer = setTimeout(() => {
      s.client.close();
      this.sessions.delete(`${root}\0${lang}`);
    }, IDLE_MS);
    s.timer.unref?.();
  }

  /**
   * A server reads files from disk once and then trusts its copy; it is not told about edits made by someone else (the agent's own
   * tools, an editor). Before a question, files git reports as changed since the last one are handed over as open documents.
   */
  private async refresh(s: Session, root: string) {
    const since = s.refreshedAt - 1000;
    s.refreshedAt = Date.now();
    const out = await new Promise<string>((res) =>
      execFile('git', ['ls-files', '-m', '-o', '--exclude-standard', '-z'], { cwd: root, timeout: 5000, maxBuffer: 8 << 20 }, (_e, stdout) =>
        res(String(stdout ?? ''))
      )
    );
    let n = 0;
    for (const rel of out.split('\0').filter((f) => langOf(f))) {
      const abs = resolve(root, rel);
      try {
        if (statSync(abs).mtimeMs < since) {
          continue;
        }

        await this.sync(s, abs);
        if (++n >= 50) {
          break;
        }
      } catch {
        // deleted or unreadable: the server will find out when it asks
      }
    }
  }

  /** Makes the server see the file as it is on disk now: opened the first time, updated when it changed since. */
  private async sync(s: Session, abs: string) {
    const mtime = statSync(abs).mtimeMs;
    const known = s.open.get(abs);
    if (known && known.mtime === mtime) {
      return;
    }

    const text = readFileSync(abs, 'utf8');
    const uri = pathToFileURL(abs).href;
    if (!known) {
      s.client.notify('textDocument/didOpen', { textDocument: { uri, languageId: languageIdOf(abs), version: 1, text } });
    } else {
      s.client.notify('textDocument/didChange', { textDocument: { uri, version: known.version + 1 }, contentChanges: [{ text }] });
    }

    s.open.set(abs, { version: (known?.version ?? 0) + 1, mtime });
  }

  private place(root: string, loc: Loc, extra: Partial<Place> = {}): Place | null {
    let abs: string;
    try {
      abs = fileURLToPath(loc.uri);
    } catch {
      return null;
    }

    let text = '';
    try {
      text = (readFileSync(abs, 'utf8').split('\n')[loc.range.start.line] ?? '').trim().slice(0, 200);
    } catch {
      // a file the server knows from a library: no text
    }

    const rel = relative(root, abs);

    return { path: rel.startsWith('..') ? abs : rel, line: loc.range.start.line + 1, text, ...extra };
  }

  private abs(root: string, path: string) {
    const a = isAbsolute(path) ? path : resolve(root, path);
    if (relative(root, a).startsWith('..')) {
      throw new Error('That path is outside the workspace.');
    }

    return a;
  }

  private async serverFor(root: string, path: string | undefined, lang?: LangId): Promise<{ s: Session; lang: LangId } | string> {
    const wanted = path ? langOf(path) : lang;
    const langs = wanted ? [wanted] : languagesIn(root);
    if (!langs.length) {
      return 'No supported language was found here. Code navigation covers TypeScript, JavaScript and Python.';
    }

    for (const l of langs) {
      const s = await this.session(root, l);
      if (s) {
        this.touch(s, root, l);
        await this.refresh(s, root);

        return { s, lang: l };
      }
    }

    const l = langs[0];

    return l === 'ts'
      ? 'No TypeScript language server is available (it needs TypeScript 7, whose compiler includes one). Use search instead.'
      : 'No Python language server is installed (install pyright or python-lsp-server). Use search instead.';
  }

  /** The outline of one file, or workspace symbols matching a name. */
  async symbols(root: string, opts: { path?: string; query?: string }): Promise<Place[] | string> {
    const r = await this.serverFor(root, opts.path);
    if (typeof r === 'string') {
      return r;
    }

    if (opts.path) {
      const abs = this.abs(root, opts.path);
      await this.sync(r.s, abs);
      const uri = pathToFileURL(abs).href;
      const out = await r.s.client.request<(DocSym | WsSym)[] | null>('textDocument/documentSymbol', { textDocument: { uri } });
      const rel = relative(root, abs);
      const flat: Place[] = [];
      const walk = (syms: DocSym[], depth: number) => {
        for (const x of syms) {
          const at = x.selectionRange?.start ?? x.range.start;
          flat.push({ path: rel, line: at.line + 1, text: '', name: `${'  '.repeat(depth)}${x.name}`, kind: kindName(x.kind) });
          if (x.children) {
            walk(x.children, depth + 1);
          }
        }
      };

      for (const x of out ?? []) {
        const w = x as WsSym;
        if (w.location) {
          flat.push({ path: rel, line: w.location.range.start.line + 1, text: '', name: w.name, kind: kindName(w.kind), container: w.containerName });
        } else {
          walk([x as DocSym], 0);
        }
      }

      return flat;
    }

    const out = await r.s.client.request<WsSym[] | null>('workspace/symbol', { query: opts.query ?? '' });

    return (out ?? [])
      .map((x) => this.place(root, x.location, { name: x.name, kind: kindName(x.kind), container: x.containerName }))
      .filter((x): x is Place => !!x && !x.path.includes('node_modules'));
  }

  /** Where a symbol is defined, or all the places that use it. The symbol is found by name in `path` (at `line` if given), or by workspace search when no file is given. */
  async locate(root: string, what: 'definition' | 'references', input: { symbol: string; path?: string; line?: number }): Promise<Place[] | string> {
    const r = await this.serverFor(root, input.path);
    if (typeof r === 'string') {
      return r;
    }

    let abs: string;
    let pos: Pos | null;
    if (input.path) {
      abs = this.abs(root, input.path);
      pos = findSymbol(readFileSync(abs, 'utf8'), input.symbol, input.line);
      if (!pos) {
        return `"${input.symbol}" was not found${input.line ? ` on line ${input.line} of` : ' in'} ${input.path}.`;
      }
    } else {
      const found = await r.s.client.request<WsSym[] | null>('workspace/symbol', { query: input.symbol });
      const exact = (found ?? []).filter((x) => x.name === input.symbol && !x.location.uri.includes('node_modules'));
      if (!exact.length) {
        return `No symbol named "${input.symbol}" was found. Give the file where it is used, or search for it.`;
      }

      if (exact.length > 1 && what === 'references') {
        return `"${input.symbol}" is declared in ${exact.length} places (${exact
          .slice(0, 5)
          .map((x) => this.place(root, x.location))
          .filter(Boolean)
          .map((p) => `${p!.path}:${p!.line}`)
          .join(', ')}). Pass path and line of the one you mean.`;
      }

      abs = fileURLToPath(exact[0].location.uri);
      pos = exact[0].location.range.start;
      if (what === 'definition') {
        return exact.map((x) => this.place(root, x.location, { kind: kindName(x.kind) })).filter((x): x is Place => !!x);
      }
    }

    await this.sync(r.s, abs);
    const td = { textDocument: { uri: pathToFileURL(abs).href }, position: pos };
    if (what === 'definition') {
      const out = await r.s.client.request<Loc | Loc[] | null>('textDocument/definition', td);

      return [out ?? []]
        .flat()
        .map((l) => this.place(root, l))
        .filter((x): x is Place => !!x);
    }

    const out = await r.s.client.request<Loc[] | null>('textDocument/references', { ...td, context: { includeDeclaration: true } });

    return (out ?? []).map((l) => this.place(root, l)).filter((x): x is Place => !!x && !x.path.includes('node_modules'));
  }

  dispose() {
    for (const p of this.sessions.values()) {
      void p.then((s) => s?.client.close());
    }

    this.sessions.clear();
  }
}
