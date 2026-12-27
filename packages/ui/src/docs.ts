import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { usePaneThreadId } from '@/pane-context';
import { artifactTick } from '@/components/editor-state';
import { isPaneShown, setPane } from '@/layout';
import { addWritten, hasLayout, openTab, pruneTabs } from '@/tabs';
import type { ArtifactSummary } from '@mempengy/shared/ipc';
import { api } from './api';
import { isFeatureLive } from './chat-slots';
import { agentIdOf } from '@mempengy/shared/actor';

const NONE: ArtifactSummary[] = [];
/** The documents of every chat on screen (titles for tabs and the picker), by chat. */
const docLists = signal<Record<string, ArtifactSummary[]>>({});

export const docsOf = (threadId: string | null): ArtifactSummary[] => (threadId && docLists.value[threadId]) || NONE;

/** The documents of this pane's chat. */
export const useDocs = () => docsOf(usePaneThreadId());

/** Newest first. */
export const sortByUpdate = (list: ArtifactSummary[]) => [...list].sort((left, right) => right.updatedAt - left.updatedAt);

const seenByChat = new Map<string, Map<number, number>>(); // doc id -> updatedAt at the last look, to spot agent changes

/** The editor's own saves are not agent changes: call this after saving so they are not mistaken for one. */
export function markSeen(threadId: string, list: ArtifactSummary[]) {
  docLists.value = { ...docLists.peek(), [threadId]: list };
  seenByChat.set(threadId, new Map(list.map((doc) => [doc.id, doc.updatedAt])));
}

/**
 * Keeps docList fresh and decides which document tabs open by themselves:
 * - a document the agent creates or changes opens as a tab, even one you closed, since it just changed. It takes focus only
 *   when the pane is closed or has no tab: otherwise you stay where you are and the tab is marked unread. Work
 *   in a feature that runs in the chat (a huddle) does not, whoever does it: its documents are in the Artifacts list and linked from its messages, and the pane stays where you left it;
 * - opening a chat with no saved layout shows its newest document; a chat with a layout is restored as you left it.
 */
export function useDocSync(id: string | null) {
  const seenFor = useRef<string | null>(null);
  const tick = artifactTick.value;

  useEffect(() => {
    if (!id) {
      return;
    }

    let dead = false;
    void api.artifacts.list(id).then((list) => {
      if (dead) {
        return;
      }

      const switched = seenFor.current !== id;
      const prev = (!switched && seenByChat.get(id)) || new Map<number, number>();
      seenFor.current = id;
      markSeen(id, list);
      pruneTabs(id, new Set(list.map((doc) => doc.id)));
      if (switched) {
        if (!hasLayout(id) && list.length) {
          const newest = [...list].sort((left, right) => right.updatedAt - left.updatedAt)[0];
          openTab(id, { kind: newest.kind, id: newest.id });
        }

        return;
      }

      const changed = list
        .filter((doc) => (!prev.has(doc.id) || doc.updatedAt > prev.get(doc.id)!) && !(doc.actor && agentIdOf(doc.actor)))
        .sort((left, right) => left.updatedAt - right.updatedAt);
      // While a feature runs in the chat, nobody's documents open on their own, the persona's included: they are in the work logs and the Artifacts list.
      const written = changed.map((doc) => ({ kind: doc.kind, id: doc.id }));
      if (written.length && !isFeatureLive(id) && addWritten(id, written, isPaneShown(id))) {
        setPane(id, true);
      }
    });

    return () => void (dead = true);
  }, [id, tick]);
}
