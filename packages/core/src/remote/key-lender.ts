/** What a person lent to a cloud, kept in the main process only. The key itself is never kept here: it is read from the local settings each time. */
interface LentKey {
  providerId: string;
  /** The model the person chose from the lent provider, so a server that forgot it can be told again. */
  activeModel?: string;
}

export interface LocalKey {
  key: string;
  kind: 'apiKey' | 'oauth';
}

/**
 * Keeps a lent provider key alive on a cloud. A cloud holds a lent key and the chosen model in memory, so a restart (or a changed key)
 * leaves it with none, while this app still shows the model. Before a message that needs the model, and when the cloud connects, the
 * key is lent again from the local settings, and the chosen model is selected again. It never throws: if the key cannot be lent the
 * message goes ahead and the cloud says it has no model.
 */
export class KeyLender {
  private readonly lent = new Map<string, LentKey>();
  private readonly refreshing = new Map<string, Promise<void>>();

  constructor(
    private readonly lend: (placeId: string, key: string, providerId: string, kind: 'apiKey' | 'oauth') => Promise<void>,
    private readonly select: (placeId: string, model: string) => Promise<unknown>,
    private readonly readLocalKey: (providerId: string) => LocalKey | undefined
  ) {}

  noteLent(placeId: string, providerId: string): void {
    const previous = this.lent.get(placeId);
    this.lent.set(placeId, { providerId, activeModel: previous?.providerId === providerId ? previous.activeModel : undefined });
  }

  /** A model the person chose on that cloud: remembered if it comes from a lent provider, forgotten if it does not. */
  noteSelection(placeId: string, model: unknown): void {
    const record = this.lent.get(placeId);
    if (!record) {
      return;
    }

    record.activeModel = typeof model === 'string' && model.startsWith('desktop-') ? model : undefined;
  }

  forget(placeId: string): void {
    this.lent.delete(placeId);
    this.refreshing.delete(placeId);
  }

  hasLent(placeId: string): boolean {
    return this.lent.has(placeId);
  }

  refresh(placeId: string): Promise<void> {
    const record = this.lent.get(placeId);
    if (!record) {
      return Promise.resolve();
    }

    const running = this.refreshing.get(placeId);
    if (running) {
      return running;
    }

    const work = this.lendAgain(placeId, record).finally(() => this.refreshing.delete(placeId));
    this.refreshing.set(placeId, work);

    return work;
  }

  private async lendAgain(placeId: string, record: LentKey): Promise<void> {
    try {
      const local = this.readLocalKey(record.providerId);
      if (!local) {
        return;
      }

      await this.lend(placeId, local.key, record.providerId, local.kind);
      if (record.activeModel) {
        await this.select(placeId, record.activeModel);
      }
    } catch {
      // The message still goes out; a cloud with no model says so.
    }
  }
}
