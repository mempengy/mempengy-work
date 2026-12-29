/** Identifiers for sandbox engines. Extensible to Linux (bwrap), Windows (AppContainer), containers, and cloud. */
export type SandboxEngineId = 'auto' | 'seatbelt' | 'bubblewrap' | 'container' | 'off' | (string & {});

export interface SandboxSettings {
  /** When true, commands run inside the OS sandbox. Fails closed if no engine is available. */
  enabled: boolean;
  /** When true, sandboxed commands may access the network. Off by default. */
  network: boolean;
  /** With `network` off: let commands reach package registries (npm, PyPI, Maven, Gradle, Go, Cargo, RubyGems) through a filtering proxy. */
  registries?: boolean;
  /** Which engine to use. Defaults to 'auto' (Seatbelt on macOS, bubblewrap on Linux). */
  engine?: SandboxEngineId;
}

export const DEFAULT_SANDBOX_SETTINGS: SandboxSettings = {
  enabled: true,
  network: false,
  engine: 'auto'
};

/** Resolved confinement policy for a single command invocation. */
export interface SandboxPolicy {
  workspace: string;
  /** Added project folders: writable like the workspace, with their git data protected the same way. */
  folders?: string[];
  network: boolean;
  /** With `network` off: the command may still accept connections, though it cannot make them. */
  listen?: boolean;
  /** With `network` off: the port of the local proxy that is the only thing commands may connect to. */
  registryPort?: number;
  /** The same proxy on a unix socket, for an engine whose commands have no network of their own (the engine relays to it). */
  registrySocket?: string;
  denyReadPaths: string[];
  extraWritePaths?: string[];
  /** Folders that hold a part for each user. */
  others?: OthersFolders;
}

/** What a command must not see of other users: nothing in `dirs` but the `own` folders. */
export interface OthersFolders {
  dirs: string[];
  own: string[];
}

export interface ExecRequest {
  command: string;
  cwd: string;
  env: Record<string, string>;
  timeoutSec?: number;
  maxOutputBytes?: number;
  /** Aborting it ends the command, as running out of time does. Only for `execute`. */
  signal?: AbortSignal;
  /** Keep stdin open and expose stdout apart from stderr, for programs that talk over a pipe (language servers). Only for `spawn`. */
  interactive?: boolean;
}

export type BlockedHint = 'network' | 'listen' | 'filesystem' | 'sandbox';

export interface ExecResult {
  output: string;
  exitCode: number | null;
  truncated: boolean;
  sandboxed: boolean;
  blockedHint?: BlockedHint;
}

/** Provider-agnostic streaming process handle (works for local processes, containers, or cloud sandboxes). */
export interface SandboxHandle {
  readonly sandboxed: boolean;
  /** The process group of a local process, which its children share. */
  readonly pid?: number;
  onOutput(cb: (chunk: Buffer) => void): void;
  /** Interactive processes only: stdout on its own, and a way to write to stdin. */
  onStdout?(cb: (chunk: Buffer) => void): void;
  write?(input: string | Buffer): void;
  onError(cb: (err: Error) => void): void;
  onClose(cb: (exitCode: number | null, blockedHint?: BlockedHint) => void): void;
  kill(sig?: NodeJS.Signals): void;
}

/** Common contract for local OS sandboxes, container runtimes, and remote/cloud sandboxes. */
export interface SandboxProvider {
  readonly id: SandboxEngineId;
  readonly label: string;
  readonly platforms: readonly NodeJS.Platform[];
  readonly supportsNetworkControl: boolean;
  isAvailable(): boolean;
  /** When it is not available, why, in a sentence the person who runs the machine can act on. */
  unavailableReason?(): string | undefined;
  execute(req: ExecRequest, policy: SandboxPolicy): Promise<ExecResult>;
  spawn(req: ExecRequest, policy: SandboxPolicy): SandboxHandle;
  dispose?(): Promise<void> | void;
}
