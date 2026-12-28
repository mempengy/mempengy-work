/** What starts a computer for a person: a process here, later a container or a pod. The computer joins the server by itself with the token. */
export interface ComputeProvisioner {
  readonly id: string;
  /** The profiles a person may pick, by name. Empty when there is one kind of computer. */
  profiles(): { id: string; label: string }[];
  /** Starts a computer that joins `hubUrl` with `joinToken`. Returns once it is started, not once it has joined. */
  start(request: ProvisionStart): Promise<void>;
  /** Stops every computer this provisioner started, as the server shuts down. */
  stopAll(): void;
}

export interface ProvisionStart {
  ownerId: string;
  workspaceId: string;
  profile?: string;
  label: string;
  hubUrl: string;
  joinToken: string;
  /** Where the computer keeps projects (and where a volume is mounted). Default `/workspace`. */
  workspaceRoot?: string;
  /** Stop the computer after this many minutes with nothing asked of it. Its files stay on their volume. */
  idleExitMinutes?: number;
}

/** Where a started computer keeps projects when the administrator does not say. */
export const DEFAULT_WORKSPACE_ROOT = '/workspace';

/** Whether the model may start a computer: `always` without asking, `ask` after the person says yes, `never`. */
export type ProvisionPolicy = 'always' | 'ask' | 'never';

export interface ProvisioningLimits {
  agentMayProvision: ProvisionPolicy;
  /** Most computers one person may have, however they joined. */
  maxRuntimesPerUser: number;
  readyTimeoutMs: number;
  /** Where a started computer keeps projects. Also where the server assumes projects are before any computer has said. */
  workspaceRoot: string;
  /** Minutes without a request after which a started computer stops (0: never). */
  idleExitMinutes: number;
}

export const DEFAULT_PROVISIONING_LIMITS: ProvisioningLimits = {
  agentMayProvision: 'ask',
  maxRuntimesPerUser: 3,
  readyTimeoutMs: 60_000,
  workspaceRoot: DEFAULT_WORKSPACE_ROOT,
  idleExitMinutes: 30
};

/** Why a computer could not be attached, in words the model can act on. `no_compute` is not among them: that is what a workspace call says when none is attached. */
export type ProvisionFailureCode = 'not_configured' | 'not_permitted' | 'over_quota' | 'unknown_profile' | 'offline' | 'timeout' | 'failed';

export type ProvisionResult =
  | { status: 'ready'; runtimeId: string; /** False when a computer was already attached. */ wasStarted: boolean }
  | { status: 'failed'; code: ProvisionFailureCode; message: string };

/** Who asked: the model through the tool, or the server before a call of a Code chat. Kept for audit; people are not shown it. */
export type ProvisionStarter = 'model' | 'harness';
