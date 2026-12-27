/** Installs `mempengy` on the PATH: a link to the script inside the app, as VS Code does for `code`. */
import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import type { CliStatus } from '@mempengy/shared/ipc';

const run = promisify(execFile);

export interface CliCommandOptions {
  /** The script inside the app. */
  source: string;
  /** Where the link goes. */
  link: string;
  platform: NodeJS.Platform;
  isPackaged: boolean;
  /** Runs a shell script as an administrator, with `args` as `$1`, `$2`… Rejects when the user says no. */
  runAsAdmin?: (script: string, args: string[]) => Promise<void>;
}

/** A link into a disk image, or into the random folder macOS runs a quarantined app from, breaks as soon as the app closes. */
const isTemporary = (path: string) => path.startsWith('/Volumes/') || path.includes('/AppTranslocation/');

/** macOS asks for the password itself. The script and its arguments go in as arguments, never as AppleScript source. */
async function runWithPassword(script: string, args: string[]) {
  const lines = [
    'on run argv',
    'set command to "/bin/sh -c " & quoted form of item 1 of argv & " sh"',
    'repeat with i from 2 to count of argv',
    'set command to command & " " & quoted form of item i of argv',
    'end repeat',
    'do shell script command with administrator privileges',
    'end run'
  ];
  await run('/usr/bin/osascript', [...lines.flatMap((line) => ['-e', line]), script, ...args]);
}

const isRefused = (e: unknown) => ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '');

/** The password prompt was closed. */
const isCancelled = (e: unknown) => String((e as { stderr?: unknown }).stderr ?? '').includes('-128');

export class CliCommand {
  constructor(private readonly options: CliCommandOptions) {}

  status(): CliStatus {
    return { state: this.state(), path: this.options.link };
  }

  private state(): CliStatus['state'] {
    const { source, link, platform, isPackaged } = this.options;
    if (platform !== 'darwin') {
      return 'unsupported';
    }

    if (!isPackaged || isTemporary(source)) {
      return 'unavailable';
    }

    const existing = lstatSync(link, { throwIfNoEntry: false });
    if (!existing) {
      return 'missing';
    }

    if (!existing.isSymbolicLink()) {
      return 'blocked';
    }

    return readlinkSync(link) === source ? 'installed' : 'elsewhere';
  }

  async install(): Promise<CliStatus> {
    const { source, link } = this.options;
    const state = this.state();
    if (state === 'missing' || state === 'elsewhere') {
      await this.change(
        () => {
          mkdirSync(dirname(link), { recursive: true });
          if (state === 'elsewhere') {
            unlinkSync(link);
          }

          symlinkSync(source, link);
        },
        'mkdir -p "$(dirname "$2")" && ln -sfn "$1" "$2"',
        [source, link]
      );
    }

    return this.status();
  }

  /** Removes only this app's own link. */
  async uninstall(): Promise<CliStatus> {
    const { link } = this.options;
    if (this.state() === 'installed') {
      await this.change(() => unlinkSync(link), 'rm -f "$1"', [link]);
    }

    return this.status();
  }

  /** Tries as the user first; the password is asked for only when that is refused. */
  private async change(asUser: () => void, script: string, args: string[]) {
    try {
      asUser();
    } catch (e) {
      if (!isRefused(e)) {
        throw e;
      }

      await (this.options.runAsAdmin ?? runWithPassword)(script, args).catch((failure) => {
        if (!isCancelled(failure)) {
          throw failure;
        }
      });
    }
  }
}
