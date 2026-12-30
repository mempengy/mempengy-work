import { signal } from '@preact/signals-react';
import type { Artifact } from '@mempengy/shared/ipc';
import { ipcErrorMessage } from '@/lib/errors';

/** Where a session's text is kept. `save` returns what is stored afterwards: another text than the one sent means someone else changed it first. */
export interface SessionStore {
  load(): Promise<Artifact | null>;
  save(text: string, base: string): Promise<Artifact | null>;
  restore(versionId: number): Promise<Artifact | null>;
}

export interface SessionState {
  /** What is stored, as last seen. Null until it has loaded, or when there is no such artifact. */
  artifact: Artifact | null;
  /** The text in the editor. */
  draft: string;
  loaded: boolean;
  saving: boolean;
  /** Why the last save failed. The text stays in the editor, and the next edit or flush tries again. */
  error: string | null;
  /** The stored artifact, when it changed under unsaved edits: the user chooses which text to keep. */
  theirs: Artifact | null;
}

const SAVE_AFTER_MS = 500;

/**
 * The text of one artifact being edited as a whole (HTML, visuals, flows): loading it, saving what the user types, and following the
 * agent's changes. The user's unsaved text is never replaced and never overwrites a change it has not seen. Loads and saves run one
 * after another, so a load cannot bring back the text from before a save.
 */
export class ArtifactSession {
  readonly state = signal<SessionState>({ artifact: null, draft: '', loaded: false, saving: false, error: null, theirs: null });
  /** The stored text the draft started from. */
  private base = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private store: SessionStore) {}

  private set(patch: Partial<SessionState>) {
    this.state.value = { ...this.state.value, ...patch };
  }

  private enqueue<Result>(work: () => Promise<Result>): Promise<Result> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);

    return next;
  }

  get dirty() {
    return this.state.value.draft !== this.base;
  }

  /** The user changed the text. It is saved once they pause. */
  edit(draft: string) {
    if (draft === this.state.value.draft) {
      return;
    }

    this.set({ draft });
    clearTimeout(this.timer);
    if (!this.state.value.theirs) {
      this.timer = setTimeout(() => void this.flush(), SAVE_AFTER_MS);
    }
  }

  /** Saves what is not saved yet and waits for it. A save that fails is kept in `error`, not thrown. */
  flush(): Promise<void> {
    clearTimeout(this.timer);

    return this.enqueue(async () => {
      const { draft, theirs, artifact } = this.state.value;
      if (!artifact || theirs || !this.dirty) {
        return;
      }

      this.set({ saving: true });
      try {
        const stored = await this.store.save(draft, this.base);
        if (stored && stored.markdown === draft) {
          this.base = draft;
          this.set({ artifact: stored, error: null });
        } else if (stored) {
          this.conflict(stored);
        } else {
          this.adopt(null);
        }
      } catch (e) {
        this.set({ error: ipcErrorMessage(e) });
      } finally {
        this.set({ saving: false });
      }
    });
  }

  /** Looks at the store again: the agent may have changed the artifact. */
  refresh(): Promise<void> {
    return this.enqueue(async () => {
      const stored = await this.store.load();
      if (!stored || !this.dirty) {
        this.adopt(stored);
      } else if (stored.markdown === this.base) {
        this.set({ artifact: stored });
      } else {
        this.conflict(stored);
      }
    });
  }

  /** Goes back to an earlier version. Unsaved typing is saved first, so it is in the history too. */
  async restore(versionId: number): Promise<void> {
    await this.flush();
    await this.enqueue(async () => {
      const stored = await this.store.restore(versionId);
      if (stored) {
        this.adopt(stored);
      }
    });
  }

  /** Settles a conflict with the user's text, which replaces what is stored. */
  keepMine(): Promise<void> {
    const { theirs } = this.state.value;
    if (!theirs) {
      return Promise.resolve();
    }

    this.base = theirs.markdown;
    this.set({ artifact: theirs, theirs: null });

    return this.flush();
  }

  /** Settles a conflict with what is stored; the user's unsaved text is dropped. */
  takeTheirs() {
    const { theirs } = this.state.value;
    if (theirs) {
      this.adopt(theirs);
    }
  }

  private adopt(artifact: Artifact | null) {
    clearTimeout(this.timer);
    this.base = artifact?.markdown ?? '';
    this.set({ artifact, draft: this.base, loaded: true, error: null, theirs: null });
  }

  private conflict(stored: Artifact) {
    if (stored.markdown === this.state.value.draft) {
      return this.adopt(stored);
    }

    clearTimeout(this.timer);
    this.set({ theirs: stored });
  }
}
