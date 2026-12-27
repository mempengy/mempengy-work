/** What search asks the main process for, and how a result it found is opened. */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ArtifactHit, FileHit } from '../../../shared/ipc';
import { invokeAtPlace } from '../api';
import { activeThread, appMode, projectById, refreshThreads, selectThread, threads } from '../state';
import { completeLibrary, threadById, places, placeFilter, placeOf } from '../state/library';
import { setPane } from '../layout';
import { openTab, type Tab } from '../tabs';

/**
 * One kind of result, asked for a beat after typing stops; late answers to old queries are dropped. `ask` must be the same function
 * on every render.
 */
export function useFound<Hit>(query: string, ask: (query: string) => Promise<Hit[]>) {
  const [hits, setHits] = useState<Hit[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    const trimmedQuery = query.trim();
    const mine = ++seq.current;
    if (!trimmedQuery) {
      return void setHits([]);
    }

    const timer = setTimeout(() => {
      ask(trimmedQuery).then(
        (found) => mine === seq.current && setHits(found),
        () => mine === seq.current && setHits([])
      );
    }, 120);

    return () => clearTimeout(timer);
  }, [query, ask]);

  return [hits, setHits] as const;
}

async function searchPlaces<Hit>(search: (id: string | null) => Promise<Hit[]>) {
  const filter = placeFilter.peek();
  const targets = [null, ...places.peek().map((place) => place.id)].filter((id) => filter === null || filter === (id ?? ''));
  const results = await Promise.allSettled(targets.map(search));

  return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
}

export const findTitles = (query: string) => searchPlaces((id) => invokeAtPlace(id, 'threads:titles', query, appMode.value));

// A full-text hit can precede its sidebar page. Resolve owners before filtering by mode.
async function withOwners<Hit extends { threadId: string }>(pending: Promise<Hit[]>) {
  const hits = await pending;
  if (hits.some((hit) => !threadById(hit.threadId))) {
    await completeLibrary();
  }

  return hits;
}

export const findMessages = (query: string) => withOwners(searchPlaces((id) => invokeAtPlace(id, 'threads:search', query)));
export const findArtifacts = (query: string) => withOwners(searchPlaces((id) => invokeAtPlace(id, 'artifacts:search', query, appMode.value)));
export const findFiles = (query: string) =>
  searchPlaces((id) => invokeAtPlace(id, 'files:search', query, appMode.value, placeOf(activeThread()?.id) === id ? (activeThread()?.id ?? null) : null));

async function show(threadId: string, tab: Tab) {
  await selectThread(threadId);
  openTab(threadId, tab);
  setPane(threadId, true);
}

export const openArtifact = (hit: ArtifactHit) => show(hit.threadId, { kind: hit.kind, id: hit.id });

/** A file opens in a chat that can reach it: the open one, else the project's latest, else a new one. */
export async function openFile(hit: FileHit) {
  const tab: Tab = { kind: 'workspaceFile', id: hit.path };
  if (hit.threadId) {
    return show(hit.threadId, tab);
  }

  await completeLibrary();
  const current = activeThread();
  const chat = current?.projectId === hit.projectId ? current : threads.value.find((thread) => thread.projectId === hit.projectId);
  if (chat) {
    return show(chat.id, tab);
  }

  const project = projectById(hit.projectId);
  if (!project) {
    return;
  }

  const created = await invokeAtPlace(placeOf(project.id), 'threads:create', undefined, project.id, project.workspaceId, project.mode);
  await refreshThreads();

  return show(created.id, tab);
}
