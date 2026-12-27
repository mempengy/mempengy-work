import { useEffect, useMemo } from 'preact/hooks';
import type { Artifact } from '@mempengy/shared/ipc';
import { api } from '@/api';
import { markSeen } from '@/docs';

import { ArtifactSession, type SessionStore } from './artifact-session';
import { artifactTick, onDocSaved, onFlushEditors } from './editor-state';

const storeOf = (threadId: string, docId: number): SessionStore => {
  const seen = async (artifact: Artifact | null) => {
    // The editor's own saves are not agent changes.
    void api.artifacts.list(threadId).then(
      (list) => markSeen(threadId, list),
      () => undefined
    );

    return artifact;
  };

  return {
    load: () => api.artifacts.get(threadId, docId),
    save: (text, base) => api.artifacts.save(threadId, docId, text, base).then(seen),
    restore: (versionId) => api.artifacts.restore(threadId, docId, versionId).then(seen)
  };
};

/** Sessions with an editor open, and closed ones whose text could not be saved: opening the artifact again shows it. */
const sessions = new Map<string, { session: ArtifactSession; editors: number }>();

function sessionOf(threadId: string, docId: number) {
  const key = `${threadId}:${docId}`;
  let entry = sessions.get(key);
  if (!entry) {
    sessions.set(key, (entry = { session: new ArtifactSession(storeOf(threadId, docId)), editors: 0 }));
  }

  return { key, entry };
}

/** The editing session of an artifact, for as long as its editor is open. Closing the editor saves what is left. */
export function useArtifactSession(threadId: string | null, docId: number): ArtifactSession | null {
  const tick = artifactTick.value;
  const open = useMemo(() => (threadId ? sessionOf(threadId, docId) : null), [threadId, docId]);
  useEffect(() => {
    if (!open) {
      return;
    }

    const { key, entry } = open;
    sessions.set(key, entry);
    entry.editors++;
    const off = onFlushEditors(() => entry.session.flush());

    return () => {
      off();
      entry.editors--;
      void entry.session.flush().then(() => {
        if (!entry.editors && !entry.session.dirty) {
          sessions.delete(key);
        }
      });
    };
  }, [open]);
  useEffect(() => void open?.entry.session.refresh().catch((e) => console.error('Could not load the artifact', e)), [open, tick]);
  // Panes in this window share the session; another window saving the document is heard here, as the agent's changes are.
  useEffect(
    () =>
      onDocSaved((savedThreadId, savedDocId) => {
        if (open && savedThreadId === threadId && savedDocId === docId) {
          void open.entry.session.refresh().catch((e) => console.error('Could not load the artifact', e));
        }
      }),
    [open, threadId, docId]
  );

  return open?.entry.session ?? null;
}
