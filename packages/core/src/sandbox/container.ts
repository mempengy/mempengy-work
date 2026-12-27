import { executeShellCommand, spawnShellHandle } from './local';
import type { ExecRequest, ExecResult, SandboxHandle, SandboxPolicy, SandboxProvider } from './types';

/** The variable an administrator sets to say that the container this process runs in is the boundary. */
export const ISOLATION_VARIABLE = 'PENGY_ISOLATION';

/**
 * For a computer that runs in its own container or virtual machine, where bubblewrap cannot start (the default container profiles block
 * the namespaces it needs). Commands run as they are, and the container is the boundary: what they can reach on the network is set by
 * whoever runs the container (an egress proxy, a network policy), not by a per-command switch. It is available only when the administrator
 * has said so with `PENGY_ISOLATION=container`, never by guessing, so a plain machine is never taken for an isolated one.
 */
export class ContainerIsolatedProvider implements SandboxProvider {
  readonly id = 'container' as const;
  readonly label = 'Container (network set by your administrator)';
  readonly platforms: readonly NodeJS.Platform[] = ['linux'];
  readonly supportsNetworkControl = false;

  constructor(private environment: NodeJS.ProcessEnv = process.env) {}

  isAvailable(): boolean {
    return this.environment[ISOLATION_VARIABLE] === 'container';
  }

  unavailableReason(): string | undefined {
    return this.isAvailable() ? undefined : `${ISOLATION_VARIABLE} is not set to "container".`;
  }

  execute(request: ExecRequest, policy: SandboxPolicy): Promise<ExecResult> {
    return executeShellCommand({ file: '/bin/sh', args: ['-c', request.command], request, sandboxed: true, policy });
  }

  spawn(request: ExecRequest, policy: SandboxPolicy): SandboxHandle {
    return spawnShellHandle({ file: '/bin/sh', args: ['-c', request.command], request, sandboxed: true, policy });
  }
}
