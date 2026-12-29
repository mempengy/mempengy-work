export interface RenewalLocksTable {
  owner_id: string;
  name: string;
  holder: string;
  expires_at: number;
}

export interface RenewalsTables {
  renewal_locks: RenewalLocksTable;
}
