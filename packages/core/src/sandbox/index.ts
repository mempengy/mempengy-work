import { homedir } from 'node:os';
import { withCallSignal } from '../call-signal';
import { join } from 'node:path';
import { currentChatId } from '../agent/file-stamps';
import { egressEnv, ExecGrants, type EgressPort } from '../git-egress/port';
import { BubblewrapProvider } from './bubblewrap';
import { ContainerIsolatedProvider } from './container';
import { LocalUnsandboxedProvider } from './local';
import { proxyEnv, RegistryProxy } from './registry-proxy';
import { SeatbeltProvider } from './seatbelt';
import type { ExecRequest, ExecResult, SandboxEngineId, SandboxHandle, SandboxPolicy, SandboxProvider, SandboxSettings } from './types';

import { getCurrentThreadId } from '../agent/providers/thread-context';

export * from './types';
export { buildSeatbeltProfile, SeatbeltProvider } from './seatbelt';
export { LocalUnsandboxedProvider, detectBlockedHint } from './local';
export { RegistryProxy } from './registry-proxy';
export { BubblewrapProvider, buildBubblewrapPlan, findGitEntries } from './bubblewrap';
export { ContainerIsolatedProvider, ISOLATION_VARIABLE } from './container';

/** What confines commands on this machine, without starting anything else: the engine's name, or why there is none. */
export function describeSandboxEngine(): { label: string | null; reason?: string } {
  const providers: SandboxProvider[] = [new SeatbeltProvider(), new BubblewrapProvider(), new ContainerIsolatedProvider()].filter((provider) =>
    provider.platforms.includes(process.platform)
  );
  const found = providers.find((provider) => provider.isAvailable());
  if (found) {
    return { label: found.label };
  }

  const reasons = providers.map((provider) => provider.unavailableReason?.()).filter(Boolean);

  return { label: null, reason: reasons.length ? reasons.join(' ') : `No sandbox engine exists for ${process.platform}.` };
}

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
        join(home, '.local', 'share', 'keyrings'),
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
 * Providers: Seatbelt (macOS), bubblewrap (Linux), and container isolation declared by the administrator. Future ones (Windows AppContainer, Landlock, cloud) register here.
 */
export class SandboxManager {
  private providers: SandboxProvider[];
  private unsandboxed = new LocalUnsandboxedProvider();
  private denyReadPaths: string[];
  private toolSetup?: (workspace: string) => ToolSetup;
  private proxy: RegistryProxy | null = null;
  private proxyPort = 0;
  private egressPort?: EgressPort;
  private readonly grants = new ExecGrants();
  /** Resolves when the registry proxy is listening. */
  readonly proxyReady: Promise<number>;

  constructor(
    opts: {
      denyReadPaths?: string[];
      providers?: SandboxProvider[];
      registryProxy?: RegistryProxy;
      toolSetup?: (workspace: string) => ToolSetup;
      /** What serves a person's git hosts with their credentials, where it is known when the manager is made. */
      egress?: EgressPort;
    } = {}
  ) {
    this.toolSetup = opts.toolSetup;
    this.egressPort = opts.egress;
    this.proxy = opts.registryProxy ?? new RegistryProxy({ egress: this.forwardingEgress(), grants: this.grants });
    this.proxyReady = this.proxy.ready.then((port) => (this.proxyPort = port));
    this.denyReadPaths = defaultDenyReadPaths(opts.denyReadPaths);
    this.providers = opts.providers ?? [new SeatbeltProvider(), new BubblewrapProvider(), new ContainerIsolatedProvider()];
  }

  /** Where git hosts are answered, for a manager made before it exists. */
  useEgress(port: EgressPort): void {
    this.egressPort = port;
  }

  /** The proxy asks this, so `useEgress` can come after it was made. */
  private forwardingEgress(): EgressPort {
    return {
      isActive: () => !!this.egressPort?.isActive(),
      caBundlePath: () => this.egressPort?.caBundlePath(),
      open: (request) => (this.egressPort ? this.egressPort.open(request) : Promise.resolve(null))
    };
  }

  /** Whether a real isolation provider is available for the requested engine on this platform. */
  isAvailable(engine: SandboxEngineId = 'auto'): boolean {
    return this.findSandboxProvider(engine) !== null;
  }

  /** The paths no sandboxed command may read. */
  get deniedPaths(): readonly string[] {
    return this.denyReadPaths;
  }

  /** Why the requested engine is not available, for `doctor` and the settings page. */
  unavailableReason(engine: SandboxEngineId = 'auto'): string | undefined {
    if (this.findSandboxProvider(engine)) {
      return undefined;
    }

    const candidates = this.providers.filter((provider) => (engine === 'auto' ? provider.platforms.includes(process.platform) : provider.id === engine));
    const reasons = candidates.map((provider) => provider.unavailableReason?.()).filter(Boolean);

    return reasons.length ? reasons.join(' ') : `No sandbox engine exists for ${process.platform}.`;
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

  private policyFor(workspace: string, settings: SandboxSettings, call: SandboxCallOptions): SandboxPolicy {
    const network = !!(settings.network || call.network);
    const reachesRegistries = !network && settings.registries;

    return {
      workspace,
      ...(call.folders?.length ? { folders: call.folders } : {}),
      network,
      ...(!network && call.listen ? { listen: true } : {}),
      ...(reachesRegistries && this.proxyPort ? { registryPort: this.proxyPort } : {}),
      ...(reachesRegistries && this.proxy?.socketPath ? { registrySocket: this.proxy.socketPath } : {}),
      denyReadPaths: this.denyReadPaths
    };
  }

  /** Select the provider and effective policy. Fails closed when sandboxing is required but unavailable. */
  resolve(workspace: string, settings: SandboxSettings, call: SandboxCallOptions = {}): { provider: SandboxProvider; policy: SandboxPolicy } {
    const policy = this.policyFor(workspace, settings, call);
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

  async execute(request: ExecRequest, workspace: string, settings: SandboxSettings, call: SandboxCallOptions = {}): Promise<ExecResult> {
    let release = () => {};
    try {
      const { provider, policy } = this.resolve(workspace, settings, call);
      const run = this.prepare(request, policy, provider, settings);
      release = run.release;

      return await provider.execute(withProxy({ ...run.request, signal: withCallSignal(run.request.signal) }, run.policy), run.policy);
    } catch (e) {
      return {
        output: `Error: ${(e as { message?: string } | null | undefined)?.message ?? String(e)}`,
        exitCode: 1,
        truncated: false,
        sandboxed: false,
        blockedHint: 'sandbox'
      };
    } finally {
      release();
    }
  }

  spawn(request: ExecRequest, workspace: string, settings: SandboxSettings, call: SandboxCallOptions = {}): SandboxHandle {
    const { provider, policy } = this.resolve(workspace, settings, call);
    const run = this.prepare(request, policy, provider, settings);
    try {
      const handle = provider.spawn(withProxy(run.request, run.policy), run.policy);
      handle.onClose(run.release);

      return handle;
    } catch (failure) {
      run.release();
      throw failure;
    }
  }

  private prepare(
    request: ExecRequest,
    policy: SandboxPolicy,
    provider: SandboxProvider,
    settings: SandboxSettings
  ): { request: ExecRequest; policy: SandboxPolicy; release: () => void } {
    const setup = this.toolSetup?.(policy.workspace);
    const confined = provider === this.unsandboxed ? undefined : setup?.sandboxed;
    let run = {
      request: setup ? { ...request, env: { ...request.env, ...setup.env, ...confined?.env } } : request,
      policy: confined ? { ...policy, extraWritePaths: [...(policy.extraWritePaths ?? []), ...confined.writePaths] } : policy,
      release: () => {}
    };
    const chatId = currentChatId();
    if (this.egressPort?.isActive() && chatId && this.proxyPort) {
      run = this.withEgress(run, chatId, settings, provider === this.unsandboxed);
    }

    return run;
  }

  /**
   * Points the command's tools at the proxy with a token that names its chat, so git hosts the person has a credential for are answered by
   * the server. A sandboxed command with no network may still reach the proxy, which decides what else it may reach.
   */
  private withEgress<Run extends { request: ExecRequest; policy: SandboxPolicy }>(
    run: Run,
    chatId: string,
    settings: SandboxSettings,
    isUnsandboxed: boolean
  ): Run & { release: () => void } {
    const token = this.grants.register({
      scope: { kind: 'chat', chatId },
      hasNetwork: run.policy.network || isUnsandboxed,
      hasRegistries: !!settings.registries
    });
    const policy: SandboxPolicy = run.policy.network
      ? run.policy
      : { ...run.policy, registryPort: this.proxyPort, ...(this.proxy?.socketPath ? { registrySocket: this.proxy.socketPath } : {}) };

    return {
      ...run,
      policy,
      request: {
        ...run.request,
        env: { ...run.request.env, ...egressEnv(this.proxyPort, token, this.egressPort?.caBundlePath(), undefined, this.egressPort?.cliEnv?.()) }
      },
      release: () => this.grants.release(token)
    };
  }

  /**
   * The environment for the core's own git commands for a person, outside any chat (a feature's cache of clones): git goes through the
   * proxy, which adds the person's account and lets it only read. Nothing changes when nobody has an account. Release it when done.
   */
  async serviceEnv(ownerId: string): Promise<{ env: Record<string, string>; release: () => void }> {
    if (!this.egressPort?.isActive()) {
      return { env: {}, release: () => undefined };
    }

    await this.proxyReady;
    const token = this.grants.register({ scope: { kind: 'service', ownerId }, hasNetwork: true, hasRegistries: false });

    return {
      env: egressEnv(this.proxyPort, token, this.egressPort.caBundlePath(), undefined, this.egressPort.cliEnv?.()),
      release: () => this.grants.release(token)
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
function withProxy(request: ExecRequest, policy: SandboxPolicy): ExecRequest {
  return policy.registryPort ? { ...request, env: { ...proxyEnv(policy.registryPort), ...request.env } } : request;
}

/** Names, comma separated, of further variables of this process that commands are given: a user's container sets its git and proxy settings so. */
export const COMMAND_ENVIRONMENT = 'PENGY_COMMAND_ENV';
/** The address git is pointed at in a container. Requests to it say which chat they are for. */
export const GIT_ADDRESS = 'PENGY_GIT_ADDRESS';

/** What git sends to the control plane beside the chat, for a chat's commands. Set by a user's container. */
// oxlint-disable-next-line user-scopes/no-module-state -- the process is one user's container, like the variables beside it.
let gitHeadersOf: ((chatId: string) => string[]) | undefined;

export function setGitHeaders(headersOf: typeof gitHeadersOf): void {
  gitHeadersOf = headersOf;
}

/** Scrubbed environment passed to agent shell commands (never leaks API keys or secrets). */
export function scrubbedEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    LANG: 'en_US.UTF-8',
    ...containerEnvironment()
  };
}

function containerEnvironment(): Record<string, string> {
  const names = process.env[COMMAND_ENVIRONMENT]?.split(',').filter(Boolean);
  if (!names) {
    return {};
  }

  const environment = Object.fromEntries(names.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));
  const chatId = getCurrentThreadId();
  const address = environment[GIT_ADDRESS];
  if (chatId && address) {
    const count = Number(environment.GIT_CONFIG_COUNT ?? 0);
    const headers = [`x-pengy-chat: ${chatId}`, ...(gitHeadersOf?.(chatId) ?? [])];
    environment.GIT_CONFIG_COUNT = String(count + headers.length);
    for (const [i, header] of headers.entries()) {
      environment[`GIT_CONFIG_KEY_${count + i}`] = `http.${address}.extraHeader`;
      environment[`GIT_CONFIG_VALUE_${count + i}`] = header;
    }
  }

  return environment;
}
