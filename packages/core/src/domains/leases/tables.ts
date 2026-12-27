import type { Generated } from 'kysely';

export interface RunLeasesTable {
  thread_id: string;
  owner_id: Generated<string>;
  holder_id: string;
  epoch: number;
  expires_at: number;
}

export interface LeasesTables {
  run_leases: RunLeasesTable;
}
