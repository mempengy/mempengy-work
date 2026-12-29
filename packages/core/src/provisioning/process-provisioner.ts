import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ComputeProvisioner, ProvisionStart } from './types';

export interface ProcessProvisionerOptions {
  /** The program and leading arguments that run the server binary, such as `[process.execPath, '/app/server.js']`. */
  command: string[];
  /** Where each computer keeps its key and snapshots. */
  dataRoot: string;
  /** What a computer's commands see. Not the server's own environment: nothing of the server's secrets goes to it. */
  environment?: Record<string, string>;
}

/**
 * Starts a compute process on this machine, as a child of the server. It is not isolation: the computers share this machine's user
 * and files, so it is for one person or a group that trusts each other (decision 14). Containers are the way to separate people.
 */
export class ProcessProvisioner implements ComputeProvisioner {
  readonly id = 'process';
  private readonly children = new Set<ChildProcess>();

  constructor(private readonly options: ProcessProvisionerOptions) {}

  profiles(): { id: string; label: string }[] {
    return [];
  }

  async start(request: ProvisionStart): Promise<void> {
    const [program, ...leading] = this.options.command;
    const folder = join(this.options.dataRoot, createHash('sha256').update(`${request.ownerId}\n${request.workspaceId}`).digest('hex').slice(0, 24));
    mkdirSync(folder, { recursive: true });
    const isAgent = request.role === 'agent';
    const child = spawn(program, isAgent ? [...leading, 'container'] : [...leading], {
      stdio: [isAgent ? 'pipe' : 'ignore', 'inherit', 'inherit'],
      env: {
        ...(this.options.environment ?? { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' }),
        // The token is for this one start. A user's agent is given it on standard input; either way it stays out of the process list.
        ...(isAgent ? {} : { PENGY_JOIN_TOKEN: request.joinToken }),
        ...(isAgent
          ? {
              PENGY_AGENT_IN_CONTAINER: '1',
              PENGY_CONTAINER_HUB_URL: request.hubUrl,
              PENGY_CONTAINER_DATA: folder,
              PENGY_WORKSPACE_ROOT: join(folder, 'workspace')
            }
          : { PENGY_ROLES: 'compute', PENGY_HUB_URL: request.hubUrl, PENGY_DATA_DIR: folder }),
        ...(request.workspaceRoot ? { PENGY_WORKSPACE_ROOT: request.workspaceRoot } : {}),
        ...(request.idleExitMinutes ? { PENGY_IDLE_EXIT_MINUTES: String(request.idleExitMinutes) } : {})
      }
    });
    // A process that ends before it reads is reported by its exit.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(`${request.joinToken}\n`);
    this.children.add(child);
    child.once('exit', () => this.children.delete(child));
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', reject);
    });
  }

  stopAll(): void {
    for (const child of this.children) {
      child.kill('SIGTERM');
    }

    this.children.clear();
  }
}
