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

/**
 * Connects one feature's operations. Every family is named after the feature on the way, so that the operations of all features fit
 * in one table without a clash.
 */
export function connectFeatureData<Families>({ featureId, operations, implementation, connect, ownerId }: FeatureConnection<Families>): Families {
  const scoped = (name: string) => `${featureId}/${name}`;
  const table = Object.fromEntries(
    Object.entries(operations as unknown as Record<string, DataOperation>).map(([name, operation]) => [scoped(name), operation])
  );
  const families = Object.keys(implementation as object);
  const scopedImplementation = Object.fromEntries(families.map((family) => [scoped(family), (implementation as Record<string, unknown>)[family]]));
  const client = connect(table as unknown as OperationTable<Record<string, unknown>>, scopedImplementation, () => ownerId);

  return Object.fromEntries(families.map((family) => [family, client[scoped(family)]])) as Families;
}
