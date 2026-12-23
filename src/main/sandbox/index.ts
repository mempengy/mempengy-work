import { homedir } from 'node:os';
import { join } from 'node:path';
import { LocalUnsandboxedProvider } from './local';
import { proxyEnv, RegistryProxy } from './registry-proxy';
import { SeatbeltProvider } from './seatbelt';
import type { ExecRequest, ExecResult, SandboxEngineId, SandboxHandle, SandboxPolicy, SandboxProvider, SandboxSettings } from './types';

export * from './types';
export { buildSeatbeltProfile, SeatbeltProvider } from './seatbelt';
export { LocalUnsandboxedProvider, detectBlockedHint } from './local';

/** Sensitive user directories hidden from sandboxed commands by default. */
export function defaultDenyReadPaths(extra: string[] = []): string[] {
  const home = homedir();
  const base = home
    ? [
        join(home, '.ssh'),
        join(home, '.aws'),
        join(home, '.gnupg'),
        join(home, '.kube'),
        join(home, '.git-credentials'),
        join(home, '.config', 'gh', 'hosts.yml'), // the GitHub CLI's token, when it is not in the keychain
        join(home, '.docker', 'config.json'),
        join(home, '.config', 'gcloud'),
        join(home, '.azure'),
        join(home, '.cargo', 'credentials.toml'),
        join(home, '.cargo', 'credentials'),
        join(home, '.gem', 'credentials'),
        join(home, '.config', 'doctl'),
        join(home, '.config', 'helm'),
        join(home, '.netrc'),
        join(home, '.npmrc'),
        join(home, '.pypirc'),
        join(home, 'Library', 'Keychains'),
        join(home, 'Library', 'Cookies')
      ]
    : [];

  return [...base, ...extra];
}

export interface SandboxCallOptions {
  /** Override settings for this call (e.g. one-shot approved escalation). */
  network?: boolean;
  listen?: boolean;
  unsandboxed?: boolean;
  /** Added project folders the command may also write to. */
  folders?: string[];
}

/** What the app adds to every command for one workspace. */
export interface ToolSetup {
  env: Record<string, string>;
  /** Only for sandboxed commands: caches kept in folders of the app's own, which the sandbox lets them write. */
  sandboxed?: { env: Record<string, string>; writePaths: string[] };
}

/**
 * Registry and fail-closed router over SandboxProviders.
 * Future providers (Linux bwrap, Windows AppContainer, Docker, Apple container, cloud) register here.
 */
export class SandboxManager {
  private providers: SandboxProvider[];
  private unsandboxed = new LocalUnsandboxedProvider();
  private denyReadPaths: string[];
  private toolSetup?: (workspace: string) => ToolSetup;
  private proxy: RegistryProxy | null = null;
  private proxyPort = 0;
  /** Resolves when the registry proxy is listening. */
  readonly proxyReady: Promise<number>;

  constructor(
    opts: { denyReadPaths?: string[]; providers?: SandboxProvider[]; registryProxy?: RegistryProxy; toolSetup?: (workspace: string) => ToolSetup } = {}
  ) {
    this.toolSetup = opts.toolSetup;
    this.proxy = opts.registryProxy ?? new RegistryProxy();
    this.proxyReady = this.proxy.ready.then((port) => (this.proxyPort = port));
    this.denyReadPaths = defaultDenyReadPaths(opts.denyReadPaths);
    this.providers = opts.providers ?? [new SeatbeltProvider()];
  }

  /** Whether a real isolation provider is available for the requested engine on this platform. */
  isAvailable(engine: SandboxEngineId = 'auto'): boolean {
    return this.findSandboxProvider(engine) !== null;
  }

  /** The paths no sandboxed command may read. */
  get deniedPaths(): readonly string[] {
    return this.denyReadPaths;
  }

  availableLabel(engine: SandboxEngineId = 'auto'): string | null {
    return this.findSandboxProvider(engine)?.label ?? null;
  }

  private findSandboxProvider(engine: SandboxEngineId = 'auto'): SandboxProvider | null {
    if (engine === 'off') {
      return null;
    }

    if (engine !== 'auto') {
      const exact = this.providers.find((provider) => provider.id === engine && provider.isAvailable());

      return exact ?? null;
    }

    return this.providers.find((provider) => provider.platforms.includes(process.platform) && provider.isAvailable()) ?? null;
  }

  /** Select the provider and effective policy. Fails closed when sandboxing is required but unavailable. */
  resolve(workspace: string, settings: SandboxSettings, call: SandboxCallOptions = {}): { provider: SandboxProvider; policy: SandboxPolicy } {
    const network = !!(settings.network || call.network);
    const policy: SandboxPolicy = {
      workspace,
      ...(call.folders?.length ? { folders: call.folders } : {}),
      network,
      ...(!network && call.listen ? { listen: true } : {}),
      ...(!network && settings.registries && this.proxyPort ? { registryPort: this.proxyPort } : {}),
      denyReadPaths: this.denyReadPaths
    };
    if (!settings.enabled || call.unsandboxed) {
      return { provider: this.unsandboxed, policy };
    }

    const engine = settings.engine ?? 'auto';
    const provider = this.findSandboxProvider(engine);
    if (!provider) {
      throw new Error(
        `Command sandbox is enabled, but no sandbox engine (${engine}) is available on ${process.platform}. Disable the sandbox in Settings or request unsandboxed execution to run this command.`
      );
    }

    return { provider, policy };
  }

  async execute(req: ExecRequest, workspace: string, settings: SandboxSettings, call: SandboxCallOptions = {}): Promise<ExecResult> {
    try {
      const { provider, policy } = this.resolve(workspace, settings, call);
      const run = this.prepare(req, policy, provider);

      return await provider.execute(withProxy(run.req, run.policy), run.policy);
    } catch (e) {
      return {
        output: `Error: ${(e as { message?: string } | null | undefined)?.message ?? String(e)}`,
        exitCode: 1,
        truncated: false,
        sandboxed: false,
        blockedHint: 'sandbox'
      };
    }
  }

  spawn(req: ExecRequest, workspace: string, settings: SandboxSettings, call: SandboxCallOptions = {}): SandboxHandle {
    const { provider, policy } = this.resolve(workspace, settings, call);
    const run = this.prepare(req, policy, provider);

    return provider.spawn(withProxy(run.req, run.policy), run.policy);
  }

  private prepare(req: ExecRequest, policy: SandboxPolicy, provider: SandboxProvider): { req: ExecRequest; policy: SandboxPolicy } {
    const setup = this.toolSetup?.(policy.workspace);
    if (!setup) {
      return { req, policy };
    }

    const confined = provider === this.unsandboxed ? undefined : setup.sandboxed;

    return {
      req: { ...req, env: { ...req.env, ...setup.env, ...confined?.env } },
      policy: confined ? { ...policy, extraWritePaths: [...(policy.extraWritePaths ?? []), ...confined.writePaths] } : policy
    };
  }

  async dispose() {
    this.proxy?.close();
    for (const provider of this.providers) {
      await provider.dispose?.();
    }
  }
}

/** A command that may reach the registry proxy gets the environment that points its tools at it. */
function withProxy(req: ExecRequest, policy: SandboxPolicy): ExecRequest {
  return policy.registryPort ? { ...req, env: { ...proxyEnv(policy.registryPort), ...req.env } } : req;
}

/** Scrubbed environment passed to agent shell commands (never leaks API keys or secrets). */
export function scrubbedEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    LANG: 'en_US.UTF-8'
  };
}
