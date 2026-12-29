// How the working half of a feature reaches its data half (`database/feature-data.ts`): through the operations of its table and
// nothing else, so the two can be placed on different machines.
import type { DataOperation, OperationTable } from './operation-table';

/** How a working half reaches a table's operations: directly in one process, or through an encoded transport. */
export type DataConnector = <Families>(table: OperationTable<Families>, implementation: Families, ownerOfRequest: () => string) => Families;

export const connectDirectly: DataConnector = (_table, implementation) => implementation;

// What the whole process connects with, set once before anything is made. Not anybody's state: it says how calls travel.
// eslint-disable-next-line user-scopes/no-module-state
let processConnector: DataConnector = connectDirectly;

/**
 * Makes every connection of this process go through `connector`. For the tests, which send everything through an encoded transport to
 * show that nothing depends on the two halves sharing memory. The app never calls it.
 */
export function setDataConnector(connector: DataConnector): void {
  processConnector = connector;
}

/** How this process connects, unless whoever makes a connection says otherwise. */
export const connectData: DataConnector = (table, implementation, ownerOfRequest) => processConnector(table, implementation, ownerOfRequest);

export interface FeatureConnection<Families> {
  featureId: string;
  operations: OperationTable<Families>;
  implementation: Families;
  connect: DataConnector;
  ownerId: string;
}

/** A feature's table and families, each family named after the feature. */
export function scopeFeatureOperations(featureId: string, operations: object, implementation: object) {
  const scoped = (name: string) => `${featureId}/${name}`;

  return {
    table: Object.fromEntries(Object.entries(operations as Record<string, DataOperation>).map(([name, operation]) => [scoped(name), operation])),
    implementation: Object.fromEntries(Object.entries(implementation).map(([family, part]) => [scoped(family), part]))
  };
}

/**
 * Connects one feature's operations. Every family is named after the feature on the way, so that the operations of all features fit
 * in one table without a clash.
 */
export function connectFeatureData<Families>({ featureId, operations, implementation, connect, ownerId }: FeatureConnection<Families>): Families {
  const scoped = scopeFeatureOperations(featureId, operations, implementation as object);
  const families = Object.keys(implementation as object);
  const client = connect(scoped.table as unknown as OperationTable<Record<string, unknown>>, scoped.implementation, () => ownerId);

  return Object.fromEntries(families.map((family) => [family, client[`${featureId}/${family}`]])) as Families;
}
