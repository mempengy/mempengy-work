// Who may be each user's container (docs/container-contract.md, "Joining"). The lease row is the one place that says it: its epoch goes
// up each time a container is started, so two servers on one database cannot both start one, and an older one is refused everywhere.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AppDb } from '../../domains';
import { runUnscoped } from '../../ownership';
import { CONTAINER_PROTOCOL_VERSION, type JoinAnswer, type JoinRequest } from '../protocol';
import { joined } from './database';
import { ContainerRefusal, refuseReplaced } from './refusal';

export const JOIN_TOKEN_MS = 2 * 60_000;
/** A container that shows no sign of life for this long is gone. */
export const LEASE_SILENCE_MS = 30_000;
/** The least time the answer to a write is kept. */
const ANSWER_KEPT_MS = 60 * 60_000;

/** Who a request is from, as its credential says. */
export interface ContainerIdentity {
  ownerId: string;
  containerId: string;
  epoch: number;
}

/** The server that holds a container and the address the container reaches it at. */
export interface ServerAddress {
  serverId: string;
  serverUrl: string;
}

export type LeaseStart =
  | { isStarted: true; epoch: number; containerId: string; joinToken: string }
  | { isStarted: false; epoch: number; containerId: string; serverId: string; isReady: boolean };

export interface ContainerLeaseOptions {
  onVersionMismatch?: (ownerId: string, epoch: number) => void;
  release?: (containerId: string, ownerId: string) => Promise<void> | undefined;
  orphanExitMs: number;
  now?: () => number;
  /** Ends the user's runs that were cut off. Called when no container can still be writing them. */
  recover: (ownerId: string) => Promise<void>;
}

const hashOf = (secret: string) => createHash('sha256').update(secret).digest('hex');
const makeSecret = () => randomBytes(32).toString('base64url');

export class ContainerLeases {
  private readonly now: () => number;

  constructor(
    private readonly db: AppDb,
    private readonly options: ContainerLeaseOptions
  ) {
    this.now = options.now ?? Date.now;
  }

  /** Takes the user's lease for a new container, unless one that is alive holds it. */
  async start(ownerId: string, server: ServerAddress): Promise<LeaseStart> {
    let previous: string | undefined;
    const start = await runUnscoped(async (): Promise<LeaseStart> => {
      await this.db
        .insertInto('container_leases')
        .values({ owner_id: ownerId, epoch: 0, state: 'ended', server_id: '', server_url: '', container_id: '', last_seen_at: 0 })
        .onConflict((conflict) => conflict.column('owner_id').doNothing())
        .execute();

      return joined(this.db, async () => {
        const row = await this.lock(ownerId);
        const allowedSilence = row.state === 'starting' ? JOIN_TOKEN_MS : LEASE_SILENCE_MS;
        if (row.state !== 'ended' && this.now() - Number(row.last_seen_at) < allowedSilence) {
          return { isStarted: false, epoch: Number(row.epoch), containerId: row.container_id, serverId: row.server_id, isReady: row.state === 'ready' };
        }

        previous = row.container_id || undefined;
        const epoch = Number(row.epoch) + 1;
        const containerId = randomUUID();
        const joinToken = makeSecret();
        await this.db
          .updateTable('container_leases')
          .set({
            epoch,
            state: 'starting',
            server_id: server.serverId,
            server_url: server.serverUrl,
            container_id: containerId,
            last_seen_at: this.now(),
            running_chats: null
          })
          .where('owner_id', '=', ownerId)
          .execute();
        await this.db
          .insertInto('container_join_tokens')
          .values({ token_hash: hashOf(joinToken), owner_id: ownerId, epoch, expires_at: this.now() + JOIN_TOKEN_MS })
          .execute();

        return { isStarted: true, epoch, containerId, joinToken };
      });
    });
    if (start.isStarted) {
      try {
        if (previous) {
          await this.options.release?.(previous, ownerId);
        }

        await this.options.recover(ownerId);
      } catch (error) {
        await this.end(ownerId, start.epoch);
        throw error;
      }
    }

    return start;
  }

  /** `POST join`: trades a join token, once, for a credential. */
  async join({ joinToken, protocolVersion }: JoinRequest): Promise<JoinAnswer> {
    let rejected: ContainerIdentity | undefined;
    const answer = await runUnscoped(() =>
      joined(this.db, async (): Promise<JoinAnswer | ContainerRefusal> => {
        const token = await this.db.selectFrom('container_join_tokens').selectAll().where('token_hash', '=', hashOf(joinToken)).executeTakeFirst();
        const lease = token && (await this.lock(token.owner_id));
        if (!token || !lease) {
          return new ContainerRefusal('bad_token', 'This join token is not one of the server’s.');
        }

        const used = await this.db.deleteFrom('container_join_tokens').where('token_hash', '=', token.token_hash).executeTakeFirst();
        if (Number(used.numDeletedRows) === 0 || Number(token.expires_at) <= this.now()) {
          return new ContainerRefusal('bad_token', 'This join token was used or has run out.');
        }

        if (Number(lease.epoch) !== Number(token.epoch) || lease.state !== 'starting') {
          return refuseReplaced();
        }

        if (protocolVersion !== CONTAINER_PROTOCOL_VERSION) {
          rejected = { ownerId: lease.owner_id, epoch: Number(lease.epoch), containerId: lease.container_id };
          // Kept, not thrown: the token is spent and the lease is free for a container with another image.
          await this.db.updateTable('container_leases').set({ state: 'ended' }).where('owner_id', '=', token.owner_id).execute();

          return new ContainerRefusal('version', 'The container image does not fit this server.');
        }

        const credential = makeSecret();
        const epoch = Number(lease.epoch);
        await this.db
          .insertInto('container_credentials')
          .values({ credential_hash: hashOf(credential), owner_id: token.owner_id, epoch, container_id: lease.container_id, created_at: this.now() })
          .execute();
        await this.db.updateTable('container_leases').set({ state: 'joined', last_seen_at: this.now() }).where('owner_id', '=', token.owner_id).execute();

        return {
          containerId: lease.container_id,
          ownerId: token.owner_id,
          epoch,
          credential,
          serverUrl: lease.server_url,
          orphanExitMs: this.options.orphanExitMs
        };
      })
    );
    if (answer instanceof ContainerRefusal) {
      if (rejected) {
        await this.release(rejected.containerId, rejected.ownerId);
        this.options.onVersionMismatch?.(rejected.ownerId, rejected.epoch);
      }

      throw answer;
    }

    return answer;
  }

  /** Who a credential belongs to, when its container is still the user's. */
  async identify(credential: string): Promise<ContainerIdentity> {
    return runUnscoped(async () => {
      const known = await this.db.selectFrom('container_credentials').selectAll().where('credential_hash', '=', hashOf(credential)).executeTakeFirst();
      if (!known) {
        throw new ContainerRefusal('bad_token', 'This credential is not one of the server’s.');
      }

      const identity = { ownerId: known.owner_id, containerId: known.container_id, epoch: Number(known.epoch) };
      if (!(await this.isCurrent(identity))) {
        throw refuseReplaced();
      }

      return identity;
    });
  }

  async isCurrent({ ownerId, epoch }: Pick<ContainerIdentity, 'ownerId' | 'epoch'>): Promise<boolean> {
    const row = await runUnscoped(() => this.db.selectFrom('container_leases').select(['epoch', 'state']).where('owner_id', '=', ownerId).executeTakeFirst());

    return !!row && row.state !== 'ended' && Number(row.epoch) === epoch;
  }

  /** Keep the lease row locked while its provisioner changes external resources. */
  async provision(identity: ContainerIdentity, start: () => Promise<void>): Promise<void> {
    await runUnscoped(() =>
      joined(this.db, async () => {
        await this.hold(identity);
        await start();
      })
    );
  }

  /**
   * Refuses unless the container is still the user's, and holds the lease row until the caller's transaction ends, so that none can take
   * its place while it writes. To be called inside `joined`, first.
   */
  async hold({ ownerId, epoch }: ContainerIdentity): Promise<void> {
    const held = await this.db
      .updateTable('container_leases')
      .set({ epoch, last_seen_at: this.now() })
      .where('owner_id', '=', ownerId)
      .where('epoch', '=', epoch)
      .where('state', '!=', 'ended')
      .executeTakeFirst();
    if (Number(held.numUpdatedRows) === 0) {
      throw refuseReplaced();
    }
  }

  /** A sign of life, and what it says of the container: it is ready, or this server holds it now. False when it was replaced. */
  async touch({ ownerId, epoch }: ContainerIdentity, change: { isReady?: boolean; server?: ServerAddress } = {}): Promise<boolean> {
    const result = await runUnscoped(() =>
      this.db
        .updateTable('container_leases')
        .set({
          last_seen_at: this.now(),
          ...(change.isReady ? { state: 'ready' as const } : {}),
          ...(change.server ? { server_id: change.server.serverId, server_url: change.server.serverUrl } : {})
        })
        .where('owner_id', '=', ownerId)
        .where('epoch', '=', epoch)
        .where('state', '!=', 'ended')
        .executeTakeFirst()
    );

    return Number(result.numUpdatedRows) > 0;
  }

  /** Keeps which chats the container says it runs, for every server to read. False when it was replaced. */
  async setRunningChats({ ownerId, epoch }: ContainerIdentity, chatIds: readonly string[]): Promise<boolean> {
    const result = await runUnscoped(() =>
      this.db
        .updateTable('container_leases')
        .set({ running_chats: JSON.stringify(chatIds) })
        .where('owner_id', '=', ownerId)
        .where('epoch', '=', epoch)
        .where('state', '!=', 'ended')
        .executeTakeFirst()
    );

    return Number(result.numUpdatedRows) > 0;
  }

  /** The chats running in this container: none when it no longer is the user's. */
  async runningChats({ ownerId, epoch }: Pick<ContainerIdentity, 'ownerId' | 'epoch'>): Promise<readonly string[]> {
    const lease = await this.current(ownerId);

    return lease?.epoch === epoch ? lease.runningChats : [];
  }

  /** The user's container, if one holds the lease. */
  async current(ownerId: string) {
    const row = await runUnscoped(() => this.db.selectFrom('container_leases').selectAll().where('owner_id', '=', ownerId).executeTakeFirst());

    return row && row.state !== 'ended'
      ? {
          epoch: Number(row.epoch),
          serverId: row.server_id,
          containerId: row.container_id,
          state: row.state,
          runningChats: row.running_chats ? (JSON.parse(row.running_chats) as string[]) : []
        }
      : undefined;
  }

  /** The container of this epoch is gone: its lease ends and what it was doing is recovered. */
  async end(ownerId: string, epoch: number, silentAt?: number): Promise<boolean> {
    const ended = await runUnscoped(() =>
      this.db
        .updateTable('container_leases')
        .set({ state: 'ended' })
        .where('owner_id', '=', ownerId)
        .where('epoch', '=', epoch)
        .where('state', '!=', 'ended')
        .$if(silentAt !== undefined, (query) => query.where('last_seen_at', '<=', silentAt!))
        .returning('container_id')
        .executeTakeFirst()
    );
    if (ended) {
      await this.release(ended.container_id, ownerId);
      await this.options.recover(ownerId);
    }

    return !!ended;
  }

  private async release(containerId: string, ownerId: string): Promise<void> {
    try {
      await this.options.release?.(containerId, ownerId);
    } catch (error) {
      console.warn('[containers] Could not release the ended container:', error);
    }
  }

  /** Ends the leases that fell silent, and clears what old containers left. Returns whose ended. */
  async sweep(): Promise<{ ownerId: string; epoch: number }[]> {
    const now = this.now();
    const silent = await runUnscoped(() =>
      this.db
        .selectFrom('container_leases')
        .select(['owner_id', 'epoch', 'state', 'last_seen_at'])
        .where('state', '!=', 'ended')
        .where('last_seen_at', '<=', now - LEASE_SILENCE_MS)
        .execute()
    );
    const gone: { ownerId: string; epoch: number }[] = [];
    for (const row of silent) {
      const cutoff = now - (row.state === 'starting' ? JOIN_TOKEN_MS : LEASE_SILENCE_MS);
      const epoch = Number(row.epoch);
      if (Number(row.last_seen_at) <= cutoff && (await this.end(row.owner_id, epoch, cutoff))) {
        gone.push({ ownerId: row.owner_id, epoch });
      }
    }

    await this.forgetOld(now - ANSWER_KEPT_MS);

    return gone;
  }

  /** Answers are kept until the lease of their container ends, and at least an hour; credentials and tokens go with them. */
  private async forgetOld(cutoff: number): Promise<void> {
    await runUnscoped(async () => {
      for (const table of ['container_writes', 'container_credentials'] as const) {
        await this.db
          .deleteFrom(table)
          .where('created_at', '<', cutoff)
          .where((outer) =>
            outer.not(
              outer.exists(
                outer
                  .selectFrom('container_leases')
                  .select('container_leases.owner_id')
                  .whereRef('container_leases.owner_id', '=', `${table}.owner_id`)
                  .whereRef('container_leases.epoch', '=', `${table}.epoch`)
                  .where('container_leases.state', '!=', 'ended')
              )
            )
          )
          .execute();
      }

      await this.db.deleteFrom('container_join_tokens').where('expires_at', '<', this.now()).execute();
    });
  }

  /** The user's lease row, locked until the transaction ends. */
  private async lock(ownerId: string) {
    await this.db
      .updateTable('container_leases')
      .set((row) => ({ epoch: row.ref('epoch') }))
      .where('owner_id', '=', ownerId)
      .execute();

    return this.db.selectFrom('container_leases').selectAll().where('owner_id', '=', ownerId).executeTakeFirstOrThrow();
  }
}
