import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import type { SandboxHandle } from '@mempengy/feature-api/main';
import { LspClient } from './client';
import { findSymbol, kindName, type DocSym, type Loc, type Place, type Pos, type WsSym } from './places';
import { langOf, languageIdOf, languagesIn, serverCommand, type LangId } from './servers';

const IDLE_MS = 5 * 60_000;
const START_TIMEOUT_MS = 30_000;
const RETRY_AFTER_MS = 2 * 60_000;

export { findSymbol, kindName, type Place };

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
  /** Every server still running, those still starting among them, so that disposing ends them without waiting for their answers. */
  private running = new Set<Session>();
  private isDisposed = false;

  constructor(private deps: LspDeps) {}

  /** The languages this project has a working server for, or why not. */
  async available(root: string): Promise<{ langs: LangId[]; missing: string[] }> {
    const langs: LangId[] = [];
    const missing: string[] = [];
    for (const language of languagesIn(root)) {
      (serverCommand(language, root) ? langs : missing).push(language as never);
    }

    return { langs, missing };
  }

  private async session(root: string, lang: LangId): Promise<Session | null> {
    if (this.isDisposed) {
      return null;
    }

    const key = `${root}\0${lang}`;
    const failedAt = this.failed.get(key);
    if (failedAt && Date.now() - failedAt < RETRY_AFTER_MS) {
      return null;
    }

    let pending = this.sessions.get(key);
    if (!pending) {
      pending = this.start(root, lang).catch(() => null);
      this.sessions.set(key, pending);
      void pending.then((session) => {
        if (!session || !session.client.alive) {
          this.sessions.delete(key);
          this.failed.set(key, Date.now());
        }
      });
    }

    const session = await pending;
    if (session && !session.client.alive) {
      this.sessions.delete(key);

      return this.session(root, lang);
    }

    return session;
  }

  private async start(root: string, lang: LangId): Promise<Session | null> {
    const command = serverCommand(lang, root);
    if (!command) {
      return null;
    }

    const handle = this.deps.spawn(root, command);
    if (!handle.write || !handle.onStdout) {
      handle.kill();

      return null;
    }

    let onData: (chunk: Buffer) => void = () => {};
    let onClose: () => void = () => {};
    handle.onStdout((chunk) => onData(chunk));
    handle.onClose(() => onClose());
    handle.onError(() => onClose());
    const client = new LspClient({
      write: (input) => handle.write!(input),
      onData: (cb) => (onData = cb),
      onClose: (cb) => (onClose = cb),
      kill: () => handle.kill()
    });
    const session: Session = { client, handle, open: new Map(), refreshedAt: Date.now(), timer: null };
    this.running.add(session);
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
      this.end(session);

      return null;
    }

    if (this.isDisposed) {
      return null;
    }

    this.touch(session, root, lang);

    return session;
  }

  private touch(session: Session, root: string, lang: LangId) {
    if (session.timer) {
      clearTimeout(session.timer);
    }

    session.timer = setTimeout(() => {
      this.end(session);
      this.sessions.delete(`${root}\0${lang}`);
    }, IDLE_MS);
    session.timer.unref?.();
  }

  /**
   * A server reads files from disk once and then trusts its copy; it is not told about edits made by someone else (the agent's own
   * tools, an editor). Before a question, files git reports as changed since the last one are handed over as open documents.
   */
  private async refresh(session: Session, root: string) {
    const since = session.refreshedAt - 1000;
    session.refreshedAt = Date.now();
    const out = await new Promise<string>((resolve) =>
      execFile('git', ['ls-files', '-m', '-o', '--exclude-standard', '-z'], { cwd: root, timeout: 5000, maxBuffer: 8 << 20 }, (_e, stdout) =>
        resolve(String(stdout ?? ''))
      )
    );
    let refreshed = 0;
    for (const rel of out.split('\0').filter((file) => langOf(file))) {
      const abs = resolve(root, rel);
      try {
        if (statSync(abs).mtimeMs < since) {
          continue;
        }

        await this.sync(session, abs);
        if (++refreshed >= 50) {
          break;
        }
      } catch {
        // deleted or unreadable: the server will find out when it asks
      }
    }
  }

  /** Makes the server see the file as it is on disk now: opened the first time, updated when it changed since. */
  private async sync(session: Session, abs: string) {
    const mtime = statSync(abs).mtimeMs;
    const known = session.open.get(abs);
    if (known && known.mtime === mtime) {
      return;
    }

    const text = readFileSync(abs, 'utf8');
    const uri = pathToFileURL(abs).href;
    if (!known) {
      session.client.notify('textDocument/didOpen', { textDocument: { uri, languageId: languageIdOf(abs), version: 1, text } });
    } else {
      session.client.notify('textDocument/didChange', { textDocument: { uri, version: known.version + 1 }, contentChanges: [{ text }] });
    }

    session.open.set(abs, { version: (known?.version ?? 0) + 1, mtime });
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
    const absolute = isAbsolute(path) ? path : resolve(root, path);
    if (relative(root, absolute).startsWith('..')) {
      throw new Error('That path is outside the workspace.');
    }

    return absolute;
  }

  private async serverFor(root: string, path: string | undefined, lang?: LangId): Promise<{ s: Session; lang: LangId } | string> {
    const wanted = path ? langOf(path) : lang;
    const langs = wanted ? [wanted] : languagesIn(root);
    if (!langs.length) {
      return 'No supported language was found here. Code navigation covers TypeScript, JavaScript and Python.';
    }

    for (const language of langs) {
      const session = await this.session(root, language);
      if (session) {
        this.touch(session, root, language);
        await this.refresh(session, root);

        return { s: session, lang: language };
      }
    }

    const language = langs[0];

    return language === 'ts'
      ? 'No TypeScript language server is available (it needs TypeScript 7, whose compiler includes one). Use search instead.'
      : 'No Python language server is installed (install pyright or python-lsp-server). Use search instead.';
  }

  /** The outline of one file, or workspace symbols matching a name. */
  async symbols(root: string, opts: { path?: string; query?: string }): Promise<Place[] | string> {
    const server = await this.serverFor(root, opts.path);
    if (typeof server === 'string') {
      return server;
    }

    if (opts.path) {
      const abs = this.abs(root, opts.path);
      await this.sync(server.s, abs);
      const uri = pathToFileURL(abs).href;
      const out = await server.s.client.request<(DocSym | WsSym)[] | null>('textDocument/documentSymbol', { textDocument: { uri } });
      const rel = relative(root, abs);
      const flat: Place[] = [];
      const walk = (syms: DocSym[], depth: number) => {
        for (const symbol of syms) {
          const at = symbol.selectionRange?.start ?? symbol.range.start;
          flat.push({ path: rel, line: at.line + 1, text: '', name: `${'  '.repeat(depth)}${symbol.name}`, kind: kindName(symbol.kind) });
          if (symbol.children) {
            walk(symbol.children, depth + 1);
          }
        }
      };

      for (const symbol of out ?? []) {
        const workspaceSymbol = symbol as WsSym;
        if (workspaceSymbol.location) {
          flat.push({
            path: rel,
            line: workspaceSymbol.location.range.start.line + 1,
            text: '',
            name: workspaceSymbol.name,
            kind: kindName(workspaceSymbol.kind),
            container: workspaceSymbol.containerName
          });
        } else {
          walk([symbol as DocSym], 0);
        }
      }

      return flat;
    }

    const out = await server.s.client.request<WsSym[] | null>('workspace/symbol', { query: opts.query ?? '' });

    return (out ?? [])
      .map((symbol) => this.place(root, symbol.location, { name: symbol.name, kind: kindName(symbol.kind), container: symbol.containerName }))
      .filter((symbol): symbol is Place => !!symbol && !symbol.path.includes('node_modules'));
  }

  /** Where a symbol is defined, or all the places that use it. The symbol is found by name in `path` (at `line` if given), or by workspace search when no file is given. */
  async locate(root: string, what: 'definition' | 'references', input: { symbol: string; path?: string; line?: number }): Promise<Place[] | string> {
    const server = await this.serverFor(root, input.path);
    if (typeof server === 'string') {
      return server;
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
      const found = await server.s.client.request<WsSym[] | null>('workspace/symbol', { query: input.symbol });
      const exact = (found ?? []).filter((symbol) => symbol.name === input.symbol && !symbol.location.uri.includes('node_modules'));
      if (!exact.length) {
        return `No symbol named "${input.symbol}" was found. Give the file where it is used, or search for it.`;
      }

      if (exact.length > 1 && what === 'references') {
        return `"${input.symbol}" is declared in ${exact.length} places (${exact
          .slice(0, 5)
          .map((location) => this.place(root, location.location))
          .filter(Boolean)
          .map((place) => `${place!.path}:${place!.line}`)
          .join(', ')}). Pass path and line of the one you mean.`;
      }

      abs = fileURLToPath(exact[0].location.uri);
      pos = exact[0].location.range.start;
      if (what === 'definition') {
        return exact.map((symbol) => this.place(root, symbol.location, { kind: kindName(symbol.kind) })).filter((symbol): symbol is Place => !!symbol);
      }
    }

    await this.sync(server.s, abs);
    const td = { textDocument: { uri: pathToFileURL(abs).href }, position: pos };
    if (what === 'definition') {
      const out = await server.s.client.request<Loc | Loc[] | null>('textDocument/definition', td);

      return [out ?? []]
        .flat()
        .map((location) => this.place(root, location))
        .filter((place): place is Place => !!place);
    }

    const out = await server.s.client.request<Loc[] | null>('textDocument/references', { ...td, context: { includeDeclaration: true } });

    return (out ?? []).map((location) => this.place(root, location)).filter((place): place is Place => !!place && !place.path.includes('node_modules'));
  }

  private end(session: Session): void {
    if (session.timer) {
      clearTimeout(session.timer);
    }

    if (!this.running.delete(session)) {
      return;
    }


    session.client.close();
  }

  /** Ends every server, for good. */
  dispose() {
    this.isDisposed = true;
    for (const session of this.running) {
      this.end(session);
    }

    this.sessions.clear();
    this.failed.clear();
  }
}
