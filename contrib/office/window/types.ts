import { theme } from '../../../src/themes/active';
import type { OfficeLiveChange, OfficeLiveSession } from '../../../src/shared/office';
import type { SlidePlace } from './slide-ref';
import { personaName } from '../../../src/renderer/src/state';

/** How an agent's edit gets into an open editor. */
export interface PaneLive {
  /** What the main process needs to prepare an edit. Null when this editor cannot take one. */
  begin: () => Promise<OfficeLiveSession | null>;
  /** Puts the edit in. False when it did not go in, and the file should be reopened. */
  apply: (change: OfficeLiveChange) => Promise<boolean>;
}

/** What an editor reports about saving the user's changes. */
export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

/** What the shell gives each format's pane. Every pane wraps one Better Office editor and speaks only this. */
export interface PaneProps {
  /** The file to open. A pane is remounted (by key) to open a different one. */
  file: Uint8Array;
  /** The artifact this file is, so the huddle's claims on it can be shown. */
  artifactId?: number;
  /** Where to start, when the same deck is opened again. Only PowerPoint uses this. */
  place?: SlidePlace;
  /** A pane loading behind the one on screen is ready to take its place. Only PowerPoint reports this. */
  onPainted?: () => void;
  /** The editor could not open the file. Only PowerPoint reports this. */
  onFail?: (error: Error) => void;
  dark: boolean;
  /** Called with the saved file, after the editor's own quiet period. */
  onSave: (bytes: Uint8Array) => void;
  onState: (state: SaveState, error?: Error) => void;
  /** The user changed the file. A save that follows only the agent's change is not credited to the user. */
  onUserEdit: () => void;
  /** Hands the shell a way to save right now, for leaving the tab or sending a message. */
  onReady: (saveNow: () => Promise<void>) => void;
  /** Hands the shell the editor's way of taking an agent's edit. */
  onLive: (live: PaneLive) => void;
  /** The deck has no slides (the editor leaves nothing to click to add one). Only PowerPoint reports this. */
  onEmpty?: (empty: boolean) => void;
  /** Where this file's comment threads live. Only spreadsheets use it. */
  comment?: { threadId: string; docId: number };
}

/** How the agent is shown in an open editor, and for how long after each change. */
export const AGENT = {
  get name() {
    return personaName();
  },
  color: theme.colors.members[0]
};
import { MARK_MS } from '../../../src/renderer/src/components/editor-state';

export { MARK_MS };

/** A value the pane changes and the editor's own layers follow. It empties itself after `MARK_MS`. */
export function fading<Value>() {
  let value: Value | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const set = (next: Value | null) => {
    value = next;
    listeners.forEach((listener) => listener());
  };

  return {
    get: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
    show: (next: Value) => {
      clearTimeout(timer);
      set(next);
      timer = setTimeout(() => set(null), MARK_MS);
    }
  };
}
