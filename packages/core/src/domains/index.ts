import { openDatabaseHandle, type DatabaseBackend, type DatabaseHandle, type DomainMigrationSpec, type SchemaDef } from '../storage';
import type { Kysely } from 'kysely';
import { deriveOwnership, OwnerScopePlugin, runUnscoped } from '../ownership';
import type { RowSecurityReport } from '../storage/contracts/rdbms';
import { migrations as artifactsMigrations } from './artifacts/migrations';
import { schema as artifactsSchema } from './artifacts/schema';
import type { ArtifactsTables } from './artifacts/tables';
import { migrations as leasesMigrations } from './leases/migrations';
import { migrations as renewalsMigrations } from './renewals/migrations';
import { schema as renewalsSchema } from './renewals/schema';
import type { RenewalsTables } from './renewals/tables';
import { migrations as stateMigrations } from './state/migrations';
import { schema as stateSchema } from './state/schema';
import type { StateTables } from './state/tables';
import { schema as leasesSchema } from './leases/schema';
import type { LeasesTables } from './leases/tables';
import { migrations as computeMigrations } from './compute/migrations';
import { schema as computeSchema } from './compute/schema';
import type { ComputeTables } from './compute/tables';
import { migrations as checkpointsMigrations } from './checkpoints/migrations';
import { schema as checkpointsSchema } from './checkpoints/schema';
import type { CheckpointsTables } from './checkpoints/tables';
import { migrations as containersMigrations } from './containers/migrations';
import { schema as containersSchema } from './containers/schema';
import type { ContainersTables } from './containers/tables';
import { migrations as commentsMigrations } from './comments/migrations';
import { schema as commentsSchema } from './comments/schema';
import type { CommentsTables } from './comments/tables';
import { migrations as threadsMigrations } from './threads/migrations';
import { schema as threadsSchema } from './threads/schema';
import type { ThreadsTables } from './threads/tables';
import { migrations as userFilesMigrations } from './user-files/migrations';
import { schema as userFilesSchema } from './user-files/schema';
import type { UserFilesTables } from './user-files/tables';
import { migrations as usageMigrations } from './usage/migrations';
import { schema as usageSchema } from './usage/schema';
import type { UsageTables } from './usage/tables';
import { migrations as workspacesMigrations } from './workspaces/migrations';
import { schema as workspacesSchema } from './workspaces/schema';
import type { WorkspacesTables } from './workspaces/tables';

export type {
  ArtifactClaimWaitsTable,
  ArtifactClaimsTable,
  ArtifactsTable,
  ArtifactVersionsTable,
  DocBlocksTable,
  DocBlockVersionsTable
} from './artifacts/tables';
export type { LgCheckpointsTable, LgMessagesTable, LgWritesTable } from './checkpoints/tables';
export type { ContainerLeaseState, ContainerLeasesTable, ContainerWritesTable } from './containers/tables';
export type { RunLeasesTable } from './leases/tables';
export type { RenewalLocksTable } from './renewals/tables';
export type { ComputeRuntimesTable, ComputeJoinTokensTable, GitAccountsTable, GitAccountUsesTable, GitServersTable } from './compute/tables';
export type { CommentsTable } from './comments/tables';
export type { ChatModesTable, ItemsTable, SideChatsTable, ThreadKind, ThreadMetaTable, ThreadsTable, TitleSource } from './threads/tables';
export type { BlobUsageTable, TokenUsageTable } from './usage/tables';
export type { ProjectsTable, WorkspacesTable } from './workspaces/tables';

/** Union of all core domain tables. Each domain owns its own schema and migrations. */
export type AppDatabase = WorkspacesTables &
  ThreadsTables &
  ArtifactsTables &
  CommentsTables &
  CheckpointsTables &
  UsageTables &
  ComputeTables &
  LeasesTables &
  StateTables &
  ContainersTables &
  RenewalsTables &
  UserFilesTables;

export type AppDb = DatabaseHandle<AppDatabase> & {
  /** What the database did to keep users apart, on engines that can. A `bypasses` of true means the connection skips it. */
  readonly rowSecurity?: RowSecurityReport;
  /** One transaction that everything done on this database inside joins. Left out on an engine that cannot. */
  readonly runJoined?: <Result>(work: () => Promise<Result>) => Promise<Result>;
};

/** Declarative schemas for all core domains in FK dependency order. */
export const DOMAIN_SCHEMAS: readonly { readonly id: string; readonly schema: SchemaDef }[] = [
  { id: 'workspaces', schema: workspacesSchema },
  { id: 'threads', schema: threadsSchema },
  { id: 'artifacts', schema: artifactsSchema },
  { id: 'comments', schema: commentsSchema },
  { id: 'checkpoints', schema: checkpointsSchema },
  { id: 'usage', schema: usageSchema },
  { id: 'compute', schema: computeSchema },
  { id: 'leases', schema: leasesSchema },
  { id: 'state', schema: stateSchema },
  { id: 'containers', schema: containersSchema },
  { id: 'user-files', schema: userFilesSchema },
  { id: 'renewals', schema: renewalsSchema }
];

/**
 * The agent's saved graph state is keyed by chat id alone, with no row of its own to carry an owner. It is reached only by a run, and a run
 * starts only after the chat was found to be the caller's, so these tables are left out of the per-query rule on purpose.
 */
const CHECKPOINT_TABLES = ['lg_checkpoints', 'lg_writes', 'lg_messages'];

/** What the server processes share (sessions, pairing codes, bus overflow): the server's own, with no user's row in them. */
const SERVER_TABLES = ['server_sessions', 'server_pairing_codes', 'server_bus_overflow'];

/** Which core tables belong to a user, and how. Every query on them is narrowed to the current owner. */
export const APP_OWNERSHIP = deriveOwnership(
  DOMAIN_SCHEMAS.map((domain) => domain.schema),
  {},
  [...CHECKPOINT_TABLES, ...SERVER_TABLES]
);

/** Ordered core domain migrations (FK parents before children). Each domain maintains its own migration table. */
export const DOMAIN_MIGRATIONS: readonly DomainMigrationSpec[] = [
  { id: 'workspaces', migrations: workspacesMigrations },
  { id: 'threads', migrations: threadsMigrations },
  { id: 'artifacts', migrations: artifactsMigrations },
  { id: 'comments', migrations: commentsMigrations },
  { id: 'checkpoints', migrations: checkpointsMigrations },
  { id: 'usage', migrations: usageMigrations },
  { id: 'compute', migrations: computeMigrations },
  { id: 'leases', migrations: leasesMigrations },
  { id: 'state', migrations: stateMigrations },
  { id: 'containers', migrations: containersMigrations },
  { id: 'user-files', migrations: userFilesMigrations },
  { id: 'renewals', migrations: renewalsMigrations }
];

/** Opens the application database and runs every domain's own migrations. */
export async function openAppDatabase(backend: DatabaseBackend): Promise<AppDb> {
  // Migrations run on the plain handle: they set up every user's tables and must not be narrowed to one user.
  const handle = await openDatabaseHandle<AppDatabase>(backend, DOMAIN_MIGRATIONS);
  // The database keeps each user to their own rows as well, behind the query rule below.
  const rowSecurity = await runUnscoped(() => backend.enforceRowSecurity?.(handle as unknown as Kysely<unknown>, APP_OWNERSHIP.map));

  return Object.assign(handle.withPlugin(new OwnerScopePlugin(APP_OWNERSHIP.map)), {
    primitives: handle.primitives,
    compiler: handle.compiler,
    ...(rowSecurity ? { rowSecurity } : {}),
    ...(backend.runJoined ? { runJoined: <Result>(work: () => Promise<Result>) => backend.runJoined!(handle as unknown as Kysely<never>, work) } : {})
  });
}
