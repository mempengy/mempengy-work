import { computed, signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { activeId } from '@/state';
import { artifactTick } from '@/components/editor-state';
import { focusPane, setPane } from '@/layout';
import { hasLayout, openTab, pruneTabs } from '@/tabs';
import type { ArtifactSummary } from '../../shared/ipc';
import { api } from './api';
import { huddle } from './huddle/state';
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
 * - a document the agent creates or changes opens as a tab and takes focus, even one you closed, since it just changed. Work
 *   in a huddle does not, whoever does it (expert or moderator): its documents are in the Artifacts list and linked from its messages, and the pane stays where you left it;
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
        .sort((left, right) => right.updatedAt - left.updatedAt)[0];
      // While a huddle runs, nobody's documents open on their own, the moderator's included: its work is in the work logs and the Artifacts list.
      const inHuddle = !!huddle.value && huddle.value.status !== 'ended';
      if (changed && !inHuddle) {
        openTab(id, { kind: changed.kind, id: changed.id });
        setPane(id, true);
      }
    });

    return () => void (dead = true);
  }, [id, tick]);
}
