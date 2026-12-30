// `mempengy-server doctor`, and the same checks at startup. Each check is one plain sentence that says what is wrong and what to do.
// Nothing here changes anything: the database is opened without migrating and the blob store gets one probe object that is removed.
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import { sharedTrustProblem, type Deployment } from './roles';
import { remoteBlobProblem } from './blob-config';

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
  /** Multiple server replicas share state (requires remote Postgres and S3 blobs). Defaults to true when omitted. */
  isMultiReplica?: boolean;
  /** Active compute provisioner kind (`process`, `docker`, `kubernetes`, `module`, `none`). */
  provisioner?: string;
  /** `--public-url`. */
  publicUrl?: string;
  /** The address the Hub config says browsers use. */
  hubPublicUrl?: string;
  probes?: Partial<Probes>;
}

/** What touches the outside world, so a test can stand in for it. */
export interface Probes {
  isDirectoryWritable(path: string): boolean;
  database(url: string | undefined, dataDir: string): Promise<{ dialect: string; role?: { name: string; bypassesRowSecurity: boolean } }>;
  blobStore(url: string | undefined, dataDir: string): Promise<void>;
  pathExists(path: string): boolean;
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
  pathExists: existsSync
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
    checks.push(ok('database', `The ${database.value.dialect} database answers.`));
    if (database.value.role?.bypassesRowSecurity && input.isMultiUser) {
      checks.push(
        warn(
          'row-security',
          `The database role "${database.value.role.name}" skips row-level security, so the database does not keep users apart on its own. Connect as a role that is not a superuser and does not have BYPASSRLS.`
        )
      );
    }
  }

  const isMultiReplica = input.isMultiReplica ?? true;
  const blobProblem = remoteBlobProblem(input.blobUrl, { isMultiReplica });
  if (blobProblem) {
    checks.push(fail('blobs', blobProblem));
  } else {
    const blobs = await attempt(() => probes.blobStore(input.blobUrl, input.dataDir));
    checks.push(
      'error' in blobs
        ? fail('blobs', 'The blob store cannot be written. Check PENGY_BLOB_URL, network access and its credentials.')
        : ok('blobs', 'The blob store takes and returns a file.')
    );
  }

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

  const trust = sharedTrustProblem(input.provisioner === 'process' ? { ...input.deployment, hasLocalCompute: true } : input.deployment, input.isMultiUser);
  checks.push(trust ? fail('shared-trust', trust) : ok('shared-trust', "Where users' commands run matches how many users there are."));
  checks.push(
    ok(
      'compute',
      input.provisioner === 'process'
        ? "Each user's agent runs as a local process of this server."
        : "Each user's agent runs in its own container, not on this server."
    )
  );

  return checks;
}

export async function runChecks(input: DoctorInput): Promise<Check[]> {
  const probes = { ...realProbes, ...input.probes };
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
