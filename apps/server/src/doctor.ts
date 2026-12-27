// `mempengy-server doctor`, and the same checks at startup. Each check is one plain sentence that says what is wrong and what to do.
// Nothing here changes anything: the database is opened without migrating and the blob store gets one probe object that is removed.
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { sharedTrustProblem, type Deployment } from './roles';

export interface Check {
  id: string;
  /** `fail` stops a server from starting; `warn` is told and goes on. */
  status: 'ok' | 'warn' | 'fail';
  message: string;
}

export interface DoctorInput {
  deployment: Deployment;
  dataDir: string;
  databaseUrl?: string;
  blobUrl?: string;
  /** The server has a sign-in layer with several users. */
  isMultiUser: boolean;
  /** `--public-url`. */
  publicUrl?: string;
  /** The address the Hub config says browsers use. */
  hubPublicUrl?: string;
  /** For the compute role: the server it joins. */
  hubUrl?: string;
  /** For the compute role: it has a credential or a join token to use. */
  hasJoinMaterial?: boolean;
  probes?: Partial<Probes>;
}

/** What touches the outside world, so a test can stand in for it. */
export interface Probes {
  isDirectoryWritable(path: string): boolean;
  database(url: string | undefined, dataDir: string): Promise<{ dialect: string; role?: { name: string; bypassesRowSecurity: boolean } }>;
  blobStore(url: string | undefined, dataDir: string): Promise<void>;
  commandExists(name: string): boolean;
  fetchOk(url: string): Promise<{ ok: boolean; status: number }>;
  pathExists(path: string): boolean;
  sandbox(): Promise<{ label: string | null; reason?: string }>;
}

const realProbes: Probes = {
  isDirectoryWritable: (path) => {
    try {
      mkdirSync(path, { recursive: true });
      accessSync(path, constants.W_OK);

      return true;
    } catch {
      return false;
    }
  },
  database: async (url, dataDir) => {
    const { probeDatabase } = await import('@mempengy/core/storage');
    const probe = await probeDatabase(url, `${dataDir}/history/pengy.db`);

    return { dialect: probe.kind, role: probe.role };
  },
  blobStore: async (url, dataDir) => {
    const { probeBlobStore } = await import('@mempengy/core/storage');
    await probeBlobStore(url, dataDir);
  },
  commandExists: (name) => spawnSync(name, ['--version'], { stdio: 'ignore' }).error === undefined,
  fetchOk: async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

    return { ok: response.ok, status: response.status };
  },
  pathExists: existsSync,
  sandbox: async () => {
    const { describeSandboxEngine } = await import('@mempengy/core/sandbox');

    return describeSandboxEngine();
  }
};

const ok = (id: string, message: string): Check => ({ id, status: 'ok', message });
const warn = (id: string, message: string): Check => ({ id, status: 'warn', message });
const fail = (id: string, message: string): Check => ({ id, status: 'fail', message });

async function attempt<Result>(work: () => Promise<Result>): Promise<{ value: Result } | { error: string }> {
  try {
    return { value: await work() };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

async function controlChecks(input: DoctorInput, probes: Probes): Promise<Check[]> {
  const checks: Check[] = [];
  const database = await attempt(() => probes.database(input.databaseUrl, input.dataDir));
  if ('error' in database) {
    checks.push(
      fail('database', `The database cannot be reached: ${database.error}. Check PENGY_DATABASE_URL, and that the database is running and accepts this server.`)
    );
  } else {
    checks.push(ok('database', database.value.dialect === 'file' ? 'The database file opens and answers.' : `The ${database.value.dialect} database answers.`));
    if (database.value.role?.bypassesRowSecurity && input.isMultiUser) {
      checks.push(
        warn(
          'row-security',
          `The database role "${database.value.role.name}" skips row-level security, so the database does not keep users apart on its own. Connect as a role that is not a superuser and does not have BYPASSRLS.`
        )
      );
    }
  }

  const blobs = await attempt(() => probes.blobStore(input.blobUrl, input.dataDir));
  checks.push(
    'error' in blobs
      ? fail('blobs', `The blob store cannot be written: ${blobs.error}. Check PENGY_BLOB_URL and its credentials.`)
      : ok('blobs', 'The blob store takes and returns a file.')
  );
  if (input.hubPublicUrl && input.publicUrl && new URL(input.hubPublicUrl).origin !== new URL(input.publicUrl).origin) {
    checks.push(
      fail(
        'public-url',
        `The Hub config says people reach this server at ${input.hubPublicUrl}, but --public-url says ${input.publicUrl}. Sign-in callbacks are built from one of them: make them the same.`
      )
    );
  } else if (input.isMultiUser && !(input.hubPublicUrl ?? input.publicUrl)) {
    checks.push(
      warn('public-url', 'No public address is set. Sign-in callbacks need the address people reach this server at: set publicUrl in the Hub config.')
    );
  }

  const trust = sharedTrustProblem(input.deployment, input.isMultiUser);
  checks.push(trust ? fail('shared-trust', trust) : ok('shared-trust', "Where users' commands run matches how many users there are."));
  if (input.deployment.hasLocalCompute) {
    checks.push(
      probes.commandExists('git')
        ? ok('git', 'git is installed, for code projects.')
        : warn('git', 'git is not installed here, so code projects cannot use it. Install git on this machine.'),
      await sandboxCheck(probes)
    );
  } else {
    checks.push(ok('compute', "Users' commands run on computers that join this server, not on this machine."));
  }

  return checks;
}

/** Commands that ask for the sandbox are refused when there is no engine, so a machine without one is a warning, with what to do. */
async function sandboxCheck(probes: Probes): Promise<Check> {
  const found = await attempt(() => probes.sandbox());
  if ('error' in found) {
    return warn('sandbox', `Could not tell whether commands can be confined: ${found.error}`);
  }

  if (found.value.label) {
    return ok('sandbox', `Commands run confined by: ${found.value.label}.`);
  }

  return warn(
    'sandbox',
    `No sandbox engine works here, so commands that ask for the sandbox are refused until one does. ${found.value.reason ?? ''} Install bubblewrap (bwrap), or if the container itself is the boundary, set PENGY_ISOLATION=container.`.trim()
  );
}

async function computeChecks(input: DoctorInput, probes: Probes): Promise<Check[]> {
  const checks: Check[] = [];
  if (!input.hubUrl) {
    return [fail('hub', 'No server address. Pass --hub <url> (or --join <url>), or set PENGY_HUB_URL.')];
  }

  const reachable = await attempt(() => probes.fetchOk(new URL('/readyz', input.hubUrl).toString()));
  checks.push(
    'error' in reachable
      ? fail(
          'hub',
          `The server at ${input.hubUrl} cannot be reached: ${reachable.error}. Check the address, and that this machine may connect out to it (HTTPS_PROXY if it needs a proxy).`
        )
      : reachable.value.ok
        ? ok('hub', `The server at ${input.hubUrl} is ready.`)
        : warn('hub', `The server at ${input.hubUrl} answered ${reachable.value.status}: it is up but not ready.`)
  );
  checks.push(
    input.hasJoinMaterial
      ? ok('join', 'This computer has a join code or a saved key.')
      : fail('join', 'This computer has not joined a server. Give it the join code the server showed (PENGY_JOIN_TOKEN).')
  );
  checks.push(
    probes.isDirectoryWritable(input.dataDir)
      ? ok('data-dir', `${input.dataDir} can be written.`)
      : fail('data-dir', `${input.dataDir} cannot be written. Give this process a folder it owns.`)
  );
  checks.push(await sandboxCheck(probes));

  return checks;
}

export async function runChecks(input: DoctorInput): Promise<Check[]> {
  const probes = { ...realProbes, ...input.probes };
  if (input.deployment.roles.has('compute')) {
    return computeChecks(input, probes);
  }

  const checks = probes.isDirectoryWritable(input.dataDir)
    ? [ok('data-dir', `${input.dataDir} can be written.`)]
    : [fail('data-dir', `${input.dataDir} cannot be written. Give the server a folder it owns (--data-dir), or mount a volume there.`)];

  return [...checks, ...(await controlChecks(input, probes))];
}

/** One line per check, then a verdict. */
export function reportOf(checks: readonly Check[]): string {
  const mark = { ok: 'ok  ', warn: 'warn', fail: 'FAIL' } as const;
  const lines = checks.map((check) => `${mark[check.status]}  ${check.message}`);
  const failed = checks.filter((check) => check.status === 'fail').length;
  lines.push(failed ? `${failed} problem${failed === 1 ? '' : 's'} to fix before this can run.` : 'Everything this checks is in order.');

  return lines.join('\n');
}
