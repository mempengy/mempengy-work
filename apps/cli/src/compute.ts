/** `mempengy compute`: serves this machine's folders to a control plane, over one outbound connection. */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CliUsageError } from './args';

export const COMPUTE_HELP = `Usage:
  mempengy compute --hub <url> [options]

Serves this machine's folders and commands to a server. Compute dials out; nothing connects in.

Options:
      --hub <url>                  The server's address, such as https://server.example.com (or PENGY_HUB_URL)
      --data-dir <dir>             Where this runtime keeps its own files (default: ~/.mempengy-compute)
  -h, --help                       Show this help

The runtime credential comes from PENGY_COMPUTE_CREDENTIAL, so it does not show in the process list.
Set HTTPS_PROXY if the network needs a proxy.
`;

export interface ParsedComputeArgs {
  kind: 'run' | 'help';
  hubUrl: string;
  credential: string;
  dataDir: string;
}

export function parseComputeArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ParsedComputeArgs {
  const parsed = {
    kind: 'run' as 'run' | 'help',
    hubUrl: env.PENGY_HUB_URL ?? '',
    credential: env.PENGY_COMPUTE_CREDENTIAL ?? '',
    dataDir: join(homedir(), '.mempengy-compute')
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      return { ...parsed, kind: 'help' };
    }

    if (token === '--hub' || token === '--data-dir') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new CliUsageError(`${token} needs a value.`);
      }

      i += 1;
      if (token === '--hub') {
        parsed.hubUrl = value;
      } else {
        parsed.dataDir = value;
      }

      continue;
    }

    throw new CliUsageError(`Unexpected argument "${token}". Use "mempengy compute --help" for usage.`);
  }

  if (!parsed.hubUrl) {
    throw new CliUsageError('Missing the server address. Pass --hub <url> or set PENGY_HUB_URL.');
  }

  try {
    new URL(parsed.hubUrl);
  } catch {
    throw new CliUsageError(`"${parsed.hubUrl}" is not a web address.`);
  }

  if (!parsed.credential) {
    throw new CliUsageError('Missing the runtime credential. Set PENGY_COMPUTE_CREDENTIAL to the one the server gave you.');
  }

  return parsed;
}
