// What a container may ask of the control plane's data: the core's operations, every feature's and its own (`ContainerData`), without
// those that only a window or the control plane may make.
import { createOperationReader, type OperationReader } from '../../data/dispatcher';
import { scopeFeatureOperations } from '../../data/feature-connection';
import type { OperationTable } from '../../data/operation-table';
import { CORE_OPERATIONS } from '../../data/operations';
import type { CoreData } from '../../data/types';
import type { FeatureDataOfUser } from './user-data';

export const REFUSED_OPERATIONS: ReadonlySet<string> = new Set([
  // Counted at the gateway: what a container says of its own use must not count towards a limit.
  'usage.record',
  // How far the agent may go by itself is the person's choice, made in a window.
  'threads.setPermission',
  'threads.setSandbox',
  // How the person arranges their library, and what they upload: a window's.
  'threads.move',
  'threads.moveWorkspace',
  'attachments.add',
  'attachments.remove',
  'artifacts.remove',
  'projects.createWorkspace',
  'projects.renameWorkspace',
  'projects.deleteWorkspace',
  'projects.createProject',
  // Among them the commands a project always allows, its folders and where it is cloned from.
  'projects.updateProject',
  'projects.deleteProject'
]);

/** Of every feature: moving a library in and out of the server is the control plane's work. */
export const REFUSED_FEATURE_OPERATIONS: ReadonlySet<string> = new Set(['rows.import', 'backup.export']);

const isRefused = (name: string) => REFUSED_OPERATIONS.has(name) || REFUSED_FEATURE_OPERATIONS.has(name.slice(name.indexOf('/') + 1));

/** One table of operations and what runs them. */
export interface OperationSet {
  table: object;
  implementation: object;
}

export function containerOperationSet(core: CoreData, features: readonly FeatureDataOfUser[], own: OperationSet): OperationSet {
  const parts = [
    { table: CORE_OPERATIONS, implementation: core },
    ...features.map((feature) => scopeFeatureOperations(feature.id, feature.operations, feature.implementation)),
    own
  ];
  const table = Object.fromEntries(parts.flatMap((part) => Object.entries(part.table)).filter(([name]) => !isRefused(name)));

  return { table, implementation: Object.assign({}, ...parts.map((part) => part.implementation)) };
}

export function readerOf({ table, implementation }: OperationSet): OperationReader {
  return createOperationReader(table as unknown as OperationTable<Record<string, unknown>>, implementation as Record<string, unknown>);
}
