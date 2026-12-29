// One container per user (docs/user-scopes.md). This file knows nothing of what is in a container: only when one is opened and closed.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface UserContainer {
  readonly ownerId: string;
  /** Runs work as this user. Everything a container starts is started inside it, so timers and listeners keep the user. */
  run<Result>(work: () => Result): Result;
  readonly handlers: Record<string, (senderId: string, ...args: unknown[]) => unknown>;
  /** Whether a run, job, timer or sign-in is under way, so it must not be closed. */
  isBusy(): boolean;
  close(): Promise<void>;
}

export interface UserContainersOptions {
  /** How long an unused container stays open. Left out, containers stay open until `closeAll`. */
  idleMs?: number;
  /** Users whose containers are never closed for being idle. */
  keptOpen?: readonly string[];
}

interface Entry<Container> {
  opening: Promise<Container>;
  /** Set once the opening succeeded. */
  container?: Container;
  callsInFlight: number;
  closing?: Promise<void>;
  idleTimer?: ReturnType<typeof setTimeout>;
}

export class UserContainers<Container extends UserContainer = UserContainer> {
  private readonly entries = new Map<string, Entry<Container>>();
  private isShuttingDown = false;
  /**
   * Runs work in the context this was made in, at start-up. A container is opened and closed there, so that nothing it starts keeps
   * what belongs to the request that happened to need it first, such as the key that request lent.
   */
  private readonly leaveRequest = AsyncLocalStorage.snapshot();

  constructor(
    private readonly open: (ownerId: string) => Promise<Container>,
    private readonly options: UserContainersOptions = {}
  ) {}

  /** The user's container, opened on first use. Concurrent calls share one opening; a failed opening is not kept. */
  async of(ownerId: string): Promise<Container> {
    const entry = await this.entryOf(ownerId);
    this.restartIdleTimer(ownerId, entry);

    return entry.opening;
  }

  /** Runs work inside the user's container, which is not closed while the work is under way. */
  async use<Result>(ownerId: string, work: (container: Container) => Result): Promise<Awaited<Result>> {
    const entry = await this.entryOf(ownerId);
    entry.callsInFlight++;
    try {
      const container = await entry.opening;

      return await container.run(() => work(container));
    } finally {
      entry.callsInFlight--;
      this.restartIdleTimer(ownerId, entry);
    }
  }

  /** Only if it is open already: for telling a user something that matters only while they have one. */
  ifOpen(ownerId: string): Container | undefined {
    const entry = this.entries.get(ownerId);

    return entry?.closing ? undefined : entry?.container;
  }

  /** As `ifOpen`, but a container that is still opening is waited for: what changed meanwhile may not be in it. */
  ifOpening(ownerId: string): Promise<Container> | undefined {
    const entry = this.entries.get(ownerId);

    return entry?.closing ? undefined : entry?.opening;
  }

  all(): Container[] {
    return [...this.entries.values()].flatMap((entry) => (entry.container && !entry.closing ? [entry.container] : []));
  }

  async closeAll(): Promise<void> {
    this.isShuttingDown = true;
    await Promise.all(
      [...this.entries].map(([ownerId, entry]) =>
        entry.opening.then(
          () => this.close(ownerId, entry),
          () => undefined
        )
      )
    );
  }

  /** The user's open or opening entry. A container that is closing is waited for, and a fresh one is opened. */
  private async entryOf(ownerId: string): Promise<Entry<Container>> {
    if (!ownerId) {
      throw new Error('An owner is required');
    }

    let entry = this.entries.get(ownerId);
    while (entry?.closing) {
      await entry.closing;
      entry = this.entries.get(ownerId);
    }

    if (this.isShuttingDown) {
      throw new Error('The app is shutting down.');
    }

    return entry ?? this.startEntry(ownerId);
  }

  private startEntry(ownerId: string): Entry<Container> {
    const entry: Entry<Container> = {
      callsInFlight: 0,
      opening: this.leaveRequest(async () => this.open(ownerId)).then(
        (container) => {
          entry.container = container;

          return container;
        },
        (error: unknown) => {
          this.entries.delete(ownerId);
          throw error;
        }
      )
    };
    this.entries.set(ownerId, entry);

    return entry;
  }

  private restartIdleTimer(ownerId: string, entry: Entry<Container>): void {
    clearTimeout(entry.idleTimer);
    const { idleMs, keptOpen = [] } = this.options;
    if (idleMs === undefined || keptOpen.includes(ownerId) || entry.closing || this.entries.get(ownerId) !== entry) {
      return;
    }

    entry.idleTimer = this.leaveRequest(() => setTimeout(() => this.closeIfIdle(ownerId, entry), idleMs));
    entry.idleTimer.unref();
  }

  private closeIfIdle(ownerId: string, entry: Entry<Container>): void {
    const { container } = entry;
    if (!container || entry.callsInFlight > 0 || this.isInUse(container)) {
      this.restartIdleTimer(ownerId, entry);

      return;
    }

    void this.close(ownerId, entry);
  }

  /** A container that cannot say whether it is busy is taken to be: closing it could cut work off. */
  private isInUse(container: Container): boolean {
    try {
      return container.run(() => container.isBusy());
    } catch (error) {
      console.warn('[users] Could not tell whether a container is busy:', error);

      return true;
    }
  }

  private close(ownerId: string, entry: Entry<Container>): Promise<void> {
    const { container } = entry;
    if (!container) {
      return Promise.resolve();
    }

    clearTimeout(entry.idleTimer);
    entry.closing ??= this.leaveRequest(async () => container.run(() => container.close()))
      .catch((error: unknown) => console.warn('[users] A container did not close cleanly:', error))
      .finally(() => {
        this.entries.delete(ownerId);
      });

    return entry.closing;
  }
}

/** Longer than a shutdown step's own: it covers every step of every user's closing, and what they use closes next. */
export const CLOSE_USERS_TIMEOUT_MS = 10_000;
