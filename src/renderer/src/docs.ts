import { computed, signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { activeId } from '@/state';
import { artifactTick } from '@/components/editor-state';
import { focusPane, isPaneShown, setPane } from '@/layout';
import { addWritten, hasLayout, openTab, pruneTabs } from '@/tabs';
import type { ArtifactSummary } from '../../shared/ipc';
import { api } from './api';
import { isFeatureLive } from './chat-slots';
import { memberIdOf } from '../../shared/actor';

/** The active chat's documents (titles for tabs and the picker). */
export const docList = signal<ArtifactSummary[]>([]);

/** The active chat's documents, newest first. */
export const sortedDocList = computed(() => [...docList.value].sort((left, right) => right.updatedAt - left.updatedAt));

let seen = new Map<number, number>(); // doc id -> updatedAt at the last look, to spot agent changes
let seenFor: string | null = null;

/** The editor's own saves are not agent changes: call this after saving so they are not mistaken for one. */
export function markSeen(list: ArtifactSummary[]) {
  docList.value = list;
  seen = new Map(list.map((doc) => [doc.id, doc.updatedAt]));
}

/**
 * Keeps docList fresh and decides which document tabs open by themselves:
 * - a document the agent creates or changes opens as a tab, even one you closed, since it just changed. It takes focus only
 *   when the pane is closed or has no tab: otherwise you stay where you are and the tab is marked unread. Work
 *   in a feature that runs in the chat (a huddle) does not, whoever does it: its documents are in the Artifacts list and linked from its messages, and the pane stays where you left it;
 * - opening a chat with no saved layout shows its newest document; a chat with a layout is restored as you left it.
 */
export function useDocSync() {
  const id = activeId.value;
  const tick = artifactTick.value;

  useEffect(() => {
    if (!id) {
      docList.value = [];
      focusPane(null); // a new chat starts with the pane closed

      return;
    }

    focusPane(id); // show the pane the way this chat left it
    let dead = false;
    void api.artifacts.list(id).then((list) => {
      if (dead) {
        return;
      }

      const switched = seenFor !== id;
      const prev = switched ? new Map<number, number>() : seen;
      seenFor = id;
      markSeen(list);
      pruneTabs(id, new Set(list.map((doc) => doc.id)));
      if (switched) {
        if (!hasLayout(id) && list.length) {
          const newest = [...list].sort((left, right) => right.updatedAt - left.updatedAt)[0];
          openTab(id, { kind: newest.kind, id: newest.id });
        }

        return;
      }

      const changed = list
        .filter((doc) => (!prev.has(doc.id) || doc.updatedAt > prev.get(doc.id)!) && !(doc.actor && memberIdOf(doc.actor)))
        .sort((left, right) => left.updatedAt - right.updatedAt);
      // While a feature runs in the chat, nobody's documents open on their own, the persona's included: they are in the work logs and the Artifacts list.
      const written = changed.map((doc) => ({ kind: doc.kind, id: doc.id }));
      if (written.length && !isFeatureLive() && addWritten(id, written, isPaneShown(id))) {
        setPane(id, true);
      }
    });

    return () => void (dead = true);
  }, [id, tick]);
}
