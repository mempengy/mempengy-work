// Data reached as a user's container reaches it: every call is a request to a control plane, where a write is one transaction with the
// lease held and the write's ID kept. What a container may not ask (`operation-set.ts`) is done here, as the control plane does it for
// a window.
import assert from 'node:assert/strict';
import { REFUSED_FEATURE_OPERATIONS, REFUSED_OPERATIONS } from '@mempengy/core/container/control/operation-set';
import { CONTAINER_PATHS } from '@mempengy/core/container/protocol';
import { createDataClient } from '@mempengy/core/data/client';
import type { DataConnector } from '@mempengy/core/data/feature-connection';
import type { OperationTable } from '@mempengy/core/data/operation-table';
import { currentOwnerId } from '@mempengy/core/ownership';
import { joinContainer, type TestControlPlane } from './control-plane';

const isRefused = (name: string) => REFUSED_OPERATIONS.has(name) || REFUSED_FEATURE_OPERATIONS.has(name.slice(name.indexOf('/') + 1));

export function throughContainers(plane: TestControlPlane): DataConnector {
  const containers = new Map<string, ReturnType<typeof joinContainer>>();
  const containerOf = (ownerId: string) => {
    let container = containers.get(ownerId);
    if (!container) {
      container = joinContainer(plane, ownerId);
      containers.set(ownerId, container);
    }

    return container;
  };

  return <Families>(table: OperationTable<Families>, implementation: Families, ownerOfRequest: () => string = currentOwnerId): Families => {
    const client = createDataClient(table, async (request) => {
      const container = await containerOf(ownerOfRequest());
      const response = await container.request(CONTAINER_PATHS.operations, { method: 'POST', body: request });
      assert.equal(response.status, 200, await response.clone().text());

      return response.text();
    });
    const own = implementation as Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;
    const made = client as Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;
    for (const name of Object.keys(table).filter(isRefused)) {
      const [family, method] = name.split('.');
      made[family][method] = (...args) => own[family][method](...args);
    }

    return client;
  };
}
