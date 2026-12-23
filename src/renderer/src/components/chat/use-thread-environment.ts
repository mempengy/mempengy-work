import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import { activeId, settings, threads } from '@/state';
import type { ThreadEnvironment } from '../../../../shared/ipc';

/** A chat's folder and sandbox choice, read again when chats change or `refreshKey` does. Null until known, or with no chat. */
export function useThreadEnvironment(threadId: string | null | undefined, refreshKey?: unknown): ThreadEnvironment | null {
  const [environment, setEnvironment] = useState<ThreadEnvironment | null>(null);
  const rows = threads.value;
  useEffect(() => {
    let isStale = false;
    if (!threadId) {
      return setEnvironment(null);
    }

    api.threads.environment(threadId).then(
      (next) => !isStale && setEnvironment(next),
      () => !isStale && setEnvironment(null)
    );

    return () => void (isStale = true);
  }, [threadId, rows, refreshKey]);

  return environment;
}

/** As `useThreadSandbox`, for an approval card: one given no chat belongs to the chat on screen. */
export const useApprovalSandbox = (threadId: string | undefined) => useThreadSandbox(threadId ?? activeId.value);

/** The sandbox settings a chat's commands run under. With no chat, or before its choice is known, the app's. */
export function useThreadSandbox(threadId: string | null | undefined) {
  const environment = useThreadEnvironment(threadId);
  const shared = settings.value?.sandbox ?? { enabled: true, network: true };

  return { ...shared, enabled: environment?.sandbox ?? shared.enabled };
}
