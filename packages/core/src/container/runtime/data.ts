// The data client of a container: the core's, the features' and the container's own operations, all over one request path.
import { createDataClient, type DataTransport } from '../../data/client';
import { connectFeatureData, type DataConnector } from '../../data/feature-connection';
import type { OperationTable } from '../../data/operation-table';
import { CORE_OPERATIONS } from '../../data/operations';
import type { ChatNotices, ChatChange, CoreData } from '../../data/types';
import { CONTAINER_OPERATIONS } from '../operations';
import { CONTAINER_PATHS, type ContainerData } from '../protocol';
import type { ControlSession } from './session';

export function createTransport(session: ControlSession): DataTransport {
  return async (request) => {
    const response = await session.request(CONTAINER_PATHS.operations, { method: 'POST', headers: { 'content-type': 'application/json' }, body: request });

    return response.text();
  };
}

/** The changes to chats as the control plane tells them, handed to whoever keeps a copy. */
export class ChatNoticeFeed implements ChatNotices {
  private readonly listeners = new Set<(change: ChatChange) => void>();

  subscribe(listener: (change: ChatChange) => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  tell(change: ChatChange): void {
    this.listeners.forEach((listener) => listener(change));
  }
}

export interface ContainerClients {
  core: CoreData;
  container: ContainerData;
  /** For a feature's operations, as `connectData` connects them in one process. */
  connect: DataConnector;
  featureClient<Families>(featureId: string, operations: OperationTable<Families>): Families;
}

export function createClients(session: ControlSession): ContainerClients {
  const transport = createTransport(session);
  const connect: DataConnector = <Families>(table: OperationTable<Families>) => createDataClient(table, transport);

  return {
    core: createDataClient<CoreData>(CORE_OPERATIONS, transport),
    container: createDataClient<ContainerData>(CONTAINER_OPERATIONS, transport),
    connect,
    featureClient: <Families>(featureId: string, operations: OperationTable<Families>) => {
      // Only the names of the families and methods are needed here: what runs them is on the other side.
      const families = [...new Set(Object.keys(operations).map((name) => name.split('.')[0]))];
      const implementation = Object.fromEntries(families.map((family) => [family, {}])) as Families;

      return connectFeatureData({ featureId, operations, implementation, connect, ownerId: session.ownerId });
    }
  };
}
