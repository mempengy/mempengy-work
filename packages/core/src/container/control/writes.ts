// The data operations of a container (`POST /api/container/operations`). Each write is one transaction: the lease is held, the write's
// ID recorded, the operation run and its answer kept, so that a write sent again is answered and not done again, and a container that was
// replaced changes nothing.
import { createHash } from 'node:crypto';
import { encodeAnswer, encodeFailure, type OperationReader } from '../../data/dispatcher';
import { DataRequestError } from '../../data/errors';
import type { AppDb } from '../../domains';
import { runAsOwner } from '../../ownership';
import { joined } from './database';
import type { ContainerIdentity, ContainerLeases } from './leases';
import { ContainerRefusal, refuseReplaced } from './refusal';

export interface ContainerOperationsParts {
  appDb: AppDb;
  leases: ContainerLeases;
  /** The table of what this user's container may ask, and what runs it. */
  readerFor: (ownerId: string) => Promise<OperationReader>;
  now?: () => number;
}

/** Answers an encoded request with an encoded answer. Throws `ContainerRefusal` when the container may not ask at all. */
export function createContainerOperations({ appDb, leases, readerFor, now = Date.now }: ContainerOperationsParts) {
  return async (request: string, identity: ContainerIdentity): Promise<string> => {
    const { ownerId, epoch } = identity;
    if (!(await leases.isCurrent(identity))) {
      throw refuseReplaced();
    }

    const readRequest = await readerFor(ownerId);
    try {
      const operation = readRequest(request);
      // The lease a request names belongs to the old design's chat leases: the container's epoch is the fence here.
      const run = () => operation.run({ ownerId, isLeaseIgnored: true });
      if (operation.kind === 'read') {
        return encodeAnswer(await run());
      }

      const writeId = operation.writeId!;
      const requestHash = createHash('sha256').update(request).digest('hex');

      return await runAsOwner(ownerId, () =>
        joined(appDb, async () => {
          await leases.hold(identity);
          const kept = await appDb.selectFrom('container_writes').select(['request_hash', 'answer']).where('write_id', '=', writeId).executeTakeFirst();
          if (kept) {
            if (kept.request_hash !== requestHash) {
              throw new DataRequestError('This write ID was used for another request');
            }

            return kept.answer;
          }

          const answer = encodeAnswer(await run());
          await appDb
            .insertInto('container_writes')
            .values({ owner_id: ownerId, write_id: writeId, epoch, request_hash: requestHash, answer, created_at: now() })
            .execute();

          return answer;
        })
      );
    } catch (error) {
      if (error instanceof ContainerRefusal) {
        throw error;
      }

      return encodeFailure(error);
    }
  };
}
