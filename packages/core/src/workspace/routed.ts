// A workspace that sends each call to the machine that serves whoever is asking: their compute runtime when one is connected, otherwise
// the one in this process. Chosen per call, from the request's owner, so one Hub can serve several users on different machines.
import { operationNames, splitOperation } from './ops';
import type { FilesScope, Workspace } from './types';

export function routeWorkspace(local: Workspace, pick: () => Workspace | undefined): Workspace {
  const families: Record<string, Record<string, unknown>> = {};
  for (const operation of operationNames()) {
    const { family, method } = splitOperation(operation);
    if (family === 'files') {
      continue;
    }

    families[family] ??= {};
    families[family][method] = (...args: unknown[]) => {
      const target = (pick() ?? local)[family] as unknown as Record<string, (...input: unknown[]) => unknown>;

      return target[method](...args);
    };
  }

  return { ...families, files: (scope: FilesScope) => (pick() ?? local).files(scope) } as unknown as Workspace;
}
