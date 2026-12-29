import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { FolderApp } from '@mempengy/shared/ipc';
import { AS_CONFIGURED_ENV, gitExec } from './git';

/** Applications that open a folder, offered when they are installed. */
const APPS = [
  { id: 'vscode', label: 'Visual Studio Code', bundle: 'Visual Studio Code.app' },
  { id: 'cursor', label: 'Cursor', bundle: 'Cursor.app' },
  { id: 'zed', label: 'Zed', bundle: 'Zed.app' },
  { id: 'xcode', label: 'Xcode', bundle: 'Xcode.app' },
  { id: 'intellij', label: 'IntelliJ IDEA', bundle: 'IntelliJ IDEA.app' },
  { id: 'iterm', label: 'iTerm', bundle: 'iTerm.app' },
  { id: 'terminal', label: 'Terminal', bundle: 'Utilities/Terminal.app' }
];

const APP_FOLDERS = ['/Applications', '/System/Applications', join(homedir(), 'Applications')];

const appPath = (bundle: string) => APP_FOLDERS.map((folder) => join(folder, bundle)).find((path) => existsSync(path));

export function installedApps(): FolderApp[] {
  return process.platform === 'darwin' ? APPS.filter((app) => appPath(app.bundle)).map(({ id, label }) => ({ id, label })) : [];
}

export function openInApp(folder: string, appId: string): Promise<void> {
  const app = APPS.find((candidate) => candidate.id === appId);
  const path = app && appPath(app.bundle);
  if (!path) {
    return Promise.reject(new Error(`Unknown application: ${appId}`));
  }

  return new Promise((resolve, reject) => execFile('open', ['-a', path, folder], (e) => (e ? reject(e) : resolve())));
}

/** The web page of a git remote, without any credentials in it. Null when the remote is not on a host with pages (a local path). */
export function webUrlOf(remote: string): string | null {
  const address = remote.trim();
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+)$/.exec(address);
  let host: string;
  let path: string;
  if (scp) {
    [, host, path] = scp;
  } else {
    try {
      const url = new URL(address);
      if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) {
        return null;
      }

      host = url.protocol.startsWith('http') ? url.host : url.hostname;
      path = url.pathname;
    } catch {
      return null;
    }
  }

  const repository = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');

  return host && repository ? `https://${host}/${repository}` : null;
}

export async function repositoryUrl(folder: string): Promise<string | null> {
  try {
    const asked = await gitExec(folder, ['remote', 'get-url', 'origin'], { env: AS_CONFIGURED_ENV });

    return webUrlOf(asked.stdout);
  } catch {
    return null;
  }
}
