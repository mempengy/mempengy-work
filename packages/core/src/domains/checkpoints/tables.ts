export interface LgCheckpointsTable {
  thread: string;
  ns: string;
  id: string;
  checkpoint: Uint8Array;
  metadata: Uint8Array;
  parent: string | null;
  spill_manifest?: string | null;
}

export interface LgWritesTable {
  thread: string;
  ns: string;
  checkpoint_id: string;
  task_id: string;
  idx: number;
  channel: string;
  value: Uint8Array;
  path: string;
}

export interface CheckpointsTables {
  lg_checkpoints: LgCheckpointsTable;
  lg_writes: LgWritesTable;
}
