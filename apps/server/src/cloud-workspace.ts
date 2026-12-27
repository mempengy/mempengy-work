import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REMOTE_GIT_URL = /^(?:https?:\/\/|ssh:\/\/|git@)[^\s]+$/;

export function isRemoteGitUrl(value: string | null | undefined): value is string {
  return typeof value === 'string' && REMOTE_GIT_URL.test(value.trim());
}

function slugify(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  return cleaned || 'project';
}

/** Creates a persistent cloud workspace folder for a Work project under `workspacesDir`. */
export function provisionCloudFolder(workspacesDir: string, name: string): string {
  const folder = join(workspacesDir, `${slugify(name)}-${randomBytes(4).toString('hex')}`);
  mkdirSync(folder, { recursive: true });

  return folder;
}

/** Clones a remote Git repository into `workspacesDir` for a cloud Code project. */
export async function cloneRemoteRepo(workspacesDir: string, name: string, repoUrl: string): Promise<string> {
  const target = join(workspacesDir, `${slugify(name)}-${randomBytes(4).toString('hex')}`);
  mkdirSync(workspacesDir, { recursive: true });
  await execFileAsync('git', ['clone', '--', repoUrl.trim(), target], { timeout: 120_000 });

  return target;
}
