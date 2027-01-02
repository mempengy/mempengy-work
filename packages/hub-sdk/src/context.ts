import { TemplateError } from './errors.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

export interface ModuleLogger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

/** What `render` reads: the values a template may use. */
export interface TemplateScope {
  user?: { attributes?: Readonly<Record<string, string | number | undefined>> };
  identity?: Readonly<Record<string, string | number | undefined>>;
  projectId?: string;
  workspaceId?: string;
}

/** Given to every module factory as its second argument. Older modules that ignore it keep working. */
export interface ModuleContext {
  /** Folder of the server configuration file; relative paths in a module's own options resolve against it. */
  readonly configDir: string;
  /** Redacts secrets by key name and by `Bearer` token shape before anything is written. */
  readonly logger: ModuleLogger;
  /** `fetch` with a timeout, and redirects returned instead of followed, unless the call asks otherwise. */
  readonly fetch: typeof fetch;
  /** Fills `{identity.<attribute>}` and `{projectId}`; rejects unsafe path values. */
  render(template: string, scope: TemplateScope): string;
}

const SENSITIVE_KEY = /token|secret|password|passwd|authorization|cookie|credential|apikey|api_key|private/i;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g;
const REDACTED = '[redacted]';

/** Returns a copy of `value` with sensitive keys and token-shaped strings replaced. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return value.replace(BEARER, `$1 ${REDACTED}`);
  }

  if (value instanceof Error) {
    return { name: value.name, message: redact(value.message) };
  }

  if (!value || typeof value !== 'object' || depth > 6) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1));
  }

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(item, depth + 1);
  }

  return result;
}

export type LogSink = (level: LogLevel, message: string, fields?: LogFields) => void;

/** Wraps a sink so every message and field is redacted first. */
export function createRedactingLogger(sink: LogSink): ModuleLogger {
  const write = (level: LogLevel) => (message: string, fields?: LogFields) => {
    sink(level, String(redact(message)), fields ? (redact(fields) as LogFields) : undefined);
  };

  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
}

/** A logger that discards everything. */
export const silentLogger: ModuleLogger = { debug() {}, info() {}, warn() {}, error() {} };

const PLACEHOLDER = /\{([^{}]*)\}/g;

function assertSafeSegment(name: string, value: string): void {
  if (value === '' || value.includes('/') || value.includes('..') || value.includes('\0')) {
    throw new TemplateError(`Unsafe value for {${name}}`);
  }
}

/**
 * Fills `{identity.<attribute>}` and `{projectId}` in a template. A value that is empty or contains `/`, `..` or a NUL byte
 * is rejected, so a crafted claim cannot escape a directory. An unknown placeholder or a missing value is an error.
 */
export function renderTemplate(template: string, scope: TemplateScope): string {
  const values = scope.identity ?? scope.user?.attributes ?? {};
  const rendered = template.replace(PLACEHOLDER, (_match, name: string) => {
    let value: string | number | undefined;
    if (name === 'projectId') {
      value = scope.projectId;
    } else if (name === 'workspaceId') {
      value = scope.workspaceId;
    } else if (name.startsWith('identity.') && name.length > 'identity.'.length) {
      value = values[name.slice('identity.'.length)];
    } else {
      throw new TemplateError(`Unknown template placeholder {${name}}`);
    }

    if (value === undefined) {
      throw new TemplateError(`Missing value for {${name}}`);
    }

    const text = String(value);
    assertSafeSegment(name, text);

    return text;
  });

  if (/[{}]/.test(rendered)) {
    throw new TemplateError('Malformed template');
  }

  return rendered;
}

/** Wraps `fetch` with a default timeout and `redirect: 'manual'`. A caller's own `signal` and `redirect` still win. */
export function createModuleFetch(base: typeof fetch = fetch, timeoutMs = 10000): typeof fetch {
  return (input, init) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

    return base(input, { redirect: 'manual', ...init, signal });
  };
}

export interface CreateModuleContextOptions {
  configDir: string;
  logger?: ModuleLogger;
  fetch?: typeof fetch;
  fetchTimeoutMs?: number;
}

export function createModuleContext(options: CreateModuleContextOptions): ModuleContext {
  return {
    configDir: options.configDir,
    logger: options.logger ?? silentLogger,
    fetch: createModuleFetch(options.fetch, options.fetchTimeoutMs),
    render: renderTemplate
  };
}
