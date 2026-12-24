import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { activeId, draftProjectId, projectById, threads } from '@/state';
import type { ThreadRow } from '../../shared/ipc';

export interface PaneContextValue {
  paneId: string;
  threadId: string | null;
  isFocused: boolean;
  isTopLeft: boolean;
  paneCount: number;
  paneWidth: number;
  rightPaneOpen: boolean;
  rightPaneWidth: number;
  rightPaneFullWidth: boolean;
  setRightPaneOpen: (open: boolean) => void;
  setRightPaneWidth: (width: number) => void;
  setRightPaneFullWidth: (full: boolean) => void;
  setThreadId: (threadId: string | null) => void;
  focusPane: () => void;
  closePane: () => void;
}

export const PaneContext = createContext<PaneContextValue | null>(null);

/** Reads the enclosing conversation pane context, or null when rendered outside a split workspace. */
export function usePaneContext(): PaneContextValue | null {
  return useContext(PaneContext);
}

/** Reads the current pane's thread ID, falling back to the window's active thread ID outside a pane. */
export function usePaneThreadId(): string | null {
  const pane = useContext(PaneContext);

  return pane ? pane.threadId : activeId.value;
}

/** Reads the current pane's ThreadRow, falling back to the window's active thread outside a pane. */
export function usePaneThread(): ThreadRow | undefined {
  const id = usePaneThreadId();

  return threads.value.find((thread) => thread.id === id);
}

/** The project of the current pane's chat; on the new-chat page, the one picked for it. */
export function usePaneProject() {
  const thread = usePaneThread();

  return projectById(usePaneThreadId() ? thread?.projectId : draftProjectId.value);
}

/**
 * Where the composer of this pane keeps what waits to be sent: its chat, or on the new-chat page the pane itself, so that two new
 * chats side by side stay apart.
 */
export function useComposerKey(): string {
  const id = usePaneThreadId();
  const pane = useContext(PaneContext);

  return id ?? `__draft__:${pane?.paneId ?? ''}`;
}
