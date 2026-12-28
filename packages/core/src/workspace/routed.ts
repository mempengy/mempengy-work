// A workspace that sends each call to the machine that serves whoever is asking: their compute runtime when one is connected, otherwise
// the one in this process. Chosen per call, from the request's owner, so one Hub can serve several users on different machines.
import { operationNames, splitOperation } from './ops';
import { ComputeUnavailableError } from './remote/client';
import type { FilesScope, Workspace } from './types';

/** A workspace for a user with no computer joined, on a server that runs no commands itself: every call says so. */
function unavailableWorkspace(message?: () => string | undefined): Workspace {
  const refuse = () => Promise.reject(new ComputeUnavailableError(message?.()));
  const everything = (): unknown => new Proxy(() => undefined, { get: () => refuse, apply: refuse });
  const families: Record<string, unknown> = {};
  for (const operation of operationNames()) {
    const { family } = splitOperation(operation);
    families[family] ??= everything();
  }

  return { ...families, files: () => everything() } as unknown as Workspace;
}

export interface RouteOptions {
  hasLocalCompute?: boolean;
  /**
   * For a server that can start a computer: called before a call that has none to go to. It starts one when the chat is one that should
   * have it at once (a Code chat), and says whether one is attached now. Without it, or when it says no, the call fails as `no_compute`.
   */
  attach?: () => Promise<boolean>;
  /** What a call with no computer says, when the server can start one: it names the tool that does. */
  unavailableMessage?: () => string | undefined;
}

/**
 * `hasLocalCompute: false` is for a server that only coordinates: a user with no computer joined gets an error saying so, never this
 * machine's shell and files.
 */
export function routeWorkspace(
  local: Workspace,
  pick: () => Workspace | undefined,
  { hasLocalCompute = true, attach, unavailableMessage }: RouteOptions = {}
): Workspace {
  const fallback = hasLocalCompute ? local : unavailableWorkspace(unavailableMessage);
  /** The workspace for this call: the user's computer, else after starting one if the server does that, else the fallback. */
  const target = async (): Promise<Workspace> => {
    const picked = pick();
    if (picked || hasLocalCompute || !attach) {
      return picked ?? fallback;
    }

    // One start serves every call made while it runs (the service is idempotent), so several calls in one turn share it.
    await attach().catch(() => false);

    return pick() ?? fallback;
  };

  const gated = hasLocalCompute || !attach;
  const families: Record<string, Record<string, unknown>> = {};
  for (const operation of operationNames()) {
    const { family, method } = splitOperation(operation);
    if (family === 'files') {
      continue;
    }

    families[family] ??= {};
    const call = (workspace: Workspace, args: unknown[]) =>
      (workspace[family as keyof Workspace] as unknown as Record<string, (...input: unknown[]) => unknown>)[method](...args);
    // Without a gate a call goes straight through, as it always did, whether the operation is synchronous or not.
    families[family][method] = gated ? (...args: unknown[]) => call(pick() ?? fallback, args) : async (...args: unknown[]) => call(await target(), args);
  }

  const files = (scope: FilesScope) =>
    gated
      ? (pick() ?? fallback).files(scope)
      : new Proxy(
          {},
          {
            get:
              (_object, method: string) =>
              async (...args: unknown[]) => {
                const computer = await target();
                const chosen = computer.files(scope) as unknown as Record<string, (...input: unknown[]) => unknown>;

                return chosen[method](...args);
              }
          }
        );

  return { ...families, files } as unknown as Workspace;
}
