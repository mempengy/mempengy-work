export interface ServerSessionsTable {
  session_id: string;
  record: string;
  expires_at: number;
}

export interface ServerPairingCodesTable {
  code: string;
  entry: string;
  expires_at: number;
}

export interface ServerBusOverflowTable {
  id: string;
  payload: string;
  created_at: number;
}

export interface StateTables {
  server_sessions: ServerSessionsTable;
  server_pairing_codes: ServerPairingCodesTable;
  server_bus_overflow: ServerBusOverflowTable;
}
