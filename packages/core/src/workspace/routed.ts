// A workspace that sends each call to the machine that serves whoever is asking: their compute runtime when one is connected, otherwise
// the one in this process. Chosen per call, from the request's owner, so one Hub can serve several users on different machines.
import { operationNames, splitOperation } from './ops';
import { ComputeUnavailableError } from './remote/client';
import type { FilesScope, Workspace } from './types';

/** A workspace for a user with no computer joined, on a server that runs no commands itself: every call says so. */
function unavailableWorkspace(): Workspace {
  const refuse = () => Promise.reject(new ComputeUnavailableError());
  const everything = (): unknown => new Proxy(() => undefined, { get: () => refuse, apply: refuse });
  const families: Record<string, unknown> = {};
  for (const operation of operationNames()) {
    const { family } = splitOperation(operation);
    families[family] ??= everything();
  }

  return { ...families, files: () => everything() } as unknown as Workspace;
}

/**
 * `hasLocalCompute: false` is for a server that only coordinates: a user with no computer joined gets an error saying so, never this
 * machine's shell and files.
 */
export function routeWorkspace(local: Workspace, pick: () => Workspace | undefined, { hasLocalCompute = true }: { hasLocalCompute?: boolean } = {}): Workspace {
  const fallback = hasLocalCompute ? local : unavailableWorkspace();
  const families: Record<string, Record<string, unknown>> = {};
  for (const operation of operationNames()) {
    const { family, method } = splitOperation(operation);
    if (family === 'files') {
      continue;
    }

    families[family] ??= {};
    families[family][method] = (...args: unknown[]) => {
      const target = (pick() ?? fallback)[family] as unknown as Record<string, (...input: unknown[]) => unknown>;

      return target[method](...args);
    };
  }

  return { ...families, files: (scope: FilesScope) => (pick() ?? fallback).files(scope) } as unknown as Workspace;
}
