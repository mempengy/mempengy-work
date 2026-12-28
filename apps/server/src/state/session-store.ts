/** Who a Hub session belongs to. Nothing here is secret. */
export interface SessionUser {
  /** `${authenticatorId}:${subject}`. A module cannot choose another authenticator's namespace. */
  id: string;
  authenticatorId: string;
  subject: string;
  name?: string;
  email?: string;
  groups: string[];
  /** The named, validated values from the authenticator's `attributes` map. */
  attributes: Record<string, string | number>;
  role: 'admin' | 'member';
}

/** One signed-in browser or desktop session. */
export interface SessionRecord {
  /** Epoch milliseconds. */
  expiresAt: number;
  /** Names this sign-in, so what is tied to it can be dropped when it ends. */
  generation: string;
  /** Set for a Hub sign-in. Absent for the single-user token. */
  user?: SessionUser;
  /** Encrypted by the Hub: the module's `sessionState`, `credentials` and `claims`. Never sent to a browser, to compute or to another module. */
  sealed?: string;
  /** When the module last vouched for this session, in epoch milliseconds. */
  refreshedAt?: number;
}

/**
 * Where web sessions and bearer tokens live. Hub 1.0 uses the in-memory store on a single Control Plane replica.
 * A shared implementation (Postgres or Redis) makes a session valid on every replica. Methods are async for that reason.
 */
export interface SessionStore {
  put(sessionId: string, record: SessionRecord): Promise<void>;
  /** Returns the record, or undefined if there is none. Expiry is the caller's rule: it compares `expiresAt` to its own clock. */
  get(sessionId: string): Promise<SessionRecord | undefined>;
  /** Returns the removed record, so the caller can clean up what depended on it. */
  delete(sessionId: string): Promise<SessionRecord | undefined>;
}

export class InMemorySessionStore implements SessionStore {
  private readonly records = new Map<string, SessionRecord>();

  async put(sessionId: string, record: SessionRecord): Promise<void> {
    this.records.set(sessionId, record);
  }

  async get(sessionId: string): Promise<SessionRecord | undefined> {
    return this.records.get(sessionId);
  }

  async delete(sessionId: string): Promise<SessionRecord | undefined> {
    const record = this.records.get(sessionId);
    this.records.delete(sessionId);

    return record;
  }
}
