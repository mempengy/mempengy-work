import { currentOwnerId } from '../ownership';
import type { Deps, Handlers } from './types';

/** The `compute` channels: the computers a user has joined to this server. Each acts for the signed-in user only. */
export const computeHandlers = ({ runtimes }: Deps) =>
  ({
    'compute:list': () =>
      runtimes.list(currentOwnerId()).map(({ runtimeId, label, workspaceId, isConnected, createdAt, lastSeenAt }) => ({
        runtimeId,
        label,
        workspaceId,
        isConnected,
        createdAt,
        lastSeenAt
      })),
    'compute:join': async (_e, label, workspaceId) => {
      const name = String(label ?? '').trim();
      if (!name || name.length > 80) {
        throw new Error('Give the computer a name of up to 80 characters.');
      }

      const { token, expiresAt } = await runtimes.issueJoinToken(currentOwnerId(), name, workspaceId ? String(workspaceId) : '');

      return { joinToken: token, expiresAt };
    },
    'compute:remove': (_e, runtimeId) => runtimes.revoke(String(runtimeId), currentOwnerId())
  }) satisfies Partial<Handlers>;
