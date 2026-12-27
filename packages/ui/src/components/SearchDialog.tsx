import * as RadixDialog from '@radix-ui/react-dialog';
import { memo } from 'preact/compat';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Maximize2, File, FolderOpen, MessageSquare, PanelLeft, PanelRight, Plus, Puzzle, Search, Settings, Sparkles } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import type { ArtifactHit, ContentHit, FileHit, ThreadRow } from '@mempengy/shared/ipc';
import { matchesWords, splitSnippet } from '@mempengy/shared/search';
import { ArtifactIcon } from './artifact-types';
import { findArtifacts, findFiles, findMessages, findTitles, openArtifact, openFile, useFound } from './search-found';
import { featurePages } from '@/contrib-host/registry';
import {
  activeId,
  appMode,
  newThread,
  openFeaturePage,
  openPlugins,
  projectById,
  restartOnboarding,
  searchOpen,
  selectThread,
  settingsOpen,
  threads,
  workspaceTree
} from '../state';
import { completeLibrary, placeFilter, placeOf, places } from '../state/library';
import { switchPlace } from '../state/navigation';
import { PlacePicker } from './sidebar/PlacePicker';
import { overlays, paneFullWidth, paneOpen, setPane, setPaneFullWidth, setSidebarOpen, sidebarOpen } from '../layout';
import { cn } from '@/lib/utils';
import { UNMOUNT_ON_CLOSE } from './ui/motion';
import { copy } from '@mempengy/themes/active';

type Row = { key: string; group: string; icon: ComponentChildren; label: string; detail?: string; snippet?: string; run: () => void };

const ACTIONS: { id: string; label: string; icon: ComponentChildren; run: () => void }[] = [
  { id: 'new', label: copy.dialogs.search.newChat, icon: <Plus size={15} />, run: () => void newThread() },
  { id: 'plugins', label: copy.dialogs.search.plugins, icon: <Puzzle size={15} />, run: () => openPlugins() },
  { id: 'settings', label: copy.dialogs.search.settings, icon: <Settings size={15} />, run: () => (settingsOpen.value = true) },
  { id: 'welcome', label: copy.dialogs.search.setup, icon: <Sparkles size={15} />, run: () => void restartOnboarding() },
  { id: 'sidebar', label: copy.dialogs.search.sidebar, icon: <PanelLeft size={15} />, run: () => setSidebarOpen(!sidebarOpen.value) },
  { id: 'pane', label: copy.dialogs.search.panel, icon: <PanelRight size={15} />, run: () => setPane(activeId.value, !paneOpen.value) },
  {
    id: 'pane-full-width',
    label: copy.dialogs.search.panelFullWidth,
    icon: <Maximize2 size={15} />,
    run: () => setPaneFullWidth(activeId.value, !(paneOpen.value && paneFullWidth.value))
  }
];

const RECENT = 6;
const MAX_TITLES = 8;

const Snippet = memo(function Snippet({ text }: { text: string }) {
  return (
    <>
      {splitSnippet(text).map((part, i) =>
        part.hit ? (
          <mark key={i} class="rounded-[3px] bg-primary/15 px-0.5 font-semibold text-foreground">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        )
      )}
    </>
  );
});

/** Runs a command once the dialog is closed. */
const go = (run: () => void) => () => {
  searchOpen.value = false;
  run();
};

const chatRow = (thread: (typeof threads.value)[number], snippet?: string): Row => ({
  key: `t:${thread.id}`,
  group: copy.dialogs.search.groups.chats,
  icon: <MessageSquare size={15} />,
  label: thread.title,
  detail: (thread.projectId && projectById(thread.projectId)?.name) || undefined,
  snippet,
  run: go(() => void selectThread(thread.id))
});

function actionRows(query: string): Row[] {
  const pageActions = featurePages(appMode.value).map((page) => {
    const PageIcon = page.icon;

    return { id: page.id, label: page.label, icon: <PageIcon size={15} />, run: () => openFeaturePage(page.id) };
  });

  return [...ACTIONS, ...pageActions]
    .filter((action) => !query || matchesWords(action.label, query))
    .map<Row>((action) => ({
      key: `a:${action.id}`,
      group: copy.dialogs.search.groups.actions,
      icon: action.icon,
      label: action.label,
      run: go(action.run)
    }));
}

const isInPlace = (item: { id: string }) => placeOf(item.id) === placeFilter.value;

/** Chats whose title matches, then those where the words were said. */
function chatRows(query: string, hits: ContentHit[], titles: ThreadRow[]): Row[] {
  const allThreads = threads.value.filter(isInPlace);
  const threadsById = new Map(allThreads.map((thread) => [thread.id, thread]));
  const candidates = new Map(titles.map((row) => [row.id, row]));
  for (const row of allThreads.slice(0, RECENT)) {
    candidates.set(row.id, row);
  }

  const byTitle = [...candidates.values()].filter((thread) => matchesWords(thread.title, query)).slice(0, MAX_TITLES);
  const seen = new Set(byTitle.map((thread) => thread.id));
  const snippets = new Map(hits.map((hit) => [hit.threadId, hit.snippet]));
  const byContent = hits.flatMap((hit) => {
    const thread = threadsById.get(hit.threadId);

    return thread && !seen.has(thread.id) ? [chatRow(thread, hit.snippet)] : [];
  });

  return [...byTitle.map((thread) => chatRow(thread, snippets.get(thread.id))), ...byContent];
}

/** A project opens its latest chat, or starts one. */
function projectRows(query: string): Row[] {
  return workspaceTree.value.projects
    .filter(isInPlace)
    .filter((project) => matchesWords(project.name, query))
    .slice(0, 4)
    .map<Row>((project) => {
      return {
        key: `p:${project.id}`,
        group: copy.dialogs.search.groups.projects,
        icon: <FolderOpen size={15} />,
        label: project.name,
        run: go(async () => {
          await completeLibrary();
          const first = threads.value.find((thread) => thread.projectId === project.id);
          await (first ? selectThread(first.id) : newThread(project.id));
        })
      };
    });
}

function artifactRows(hits: ArtifactHit[]): Row[] {
  const threadsById = new Map(threads.value.map((thread) => [thread.id, thread]));

  return hits.flatMap((hit) => {
    const thread = threadsById.get(hit.threadId);

    return thread
      ? [
          {
            key: `d:${hit.id}`,
            group: copy.dialogs.search.groups.artifacts,
            icon: <ArtifactIcon kind={hit.kind} format={hit.format} size={15} />,
            label: hit.title,
            detail: thread.title,
            snippet: hit.snippet,
            run: go(() => void openArtifact(hit))
          }
        ]
      : [];
  });
}

/** The project or chat a file is in, and where inside it. */
function fileRows(hits: FileHit[]): Row[] {
  return hits.map<Row>((hit) => {
    const owner = hit.projectId ? projectById(hit.projectId)?.name : threads.value.find((thread) => thread.id === hit.threadId)?.title;

    return {
      key: `f:${hit.projectId ?? hit.threadId}:${hit.path}`,
      group: copy.dialogs.search.groups.files,
      icon: <File size={15} />,
      label: hit.name,
      detail: [owner, hit.directory].filter(Boolean).join(' · ') || undefined,
      run: go(() => void openFile(hit))
    };
  });
}

interface Found {
  messages: ContentHit[];
  titles: ThreadRow[];
  artifacts: ArtifactHit[];
  files: FileHit[];
}

function buildRows(query: string, found: Found): Row[] {
  if (!query) {
    const recent = threads.value
      .filter(isInPlace)
      .slice(0, RECENT)
      .map((thread) => ({ ...chatRow(thread), group: copy.dialogs.search.groups.recent }));

    return [...recent, ...actionRows(query)];
  }

  return [
    ...actionRows(query),
    ...chatRows(query, found.messages, found.titles),
    ...artifactRows(found.artifacts),
    ...fileRows(found.files),
    ...projectRows(query)
  ];
}

function Results({ rows, cursor, onCursor }: { rows: Row[]; cursor: number; onCursor: (cursor: number) => void }) {
  return (
    <>
      {rows.map((row, i) => {
        const header = row.group !== rows[i - 1]?.group ? row.group : null;
        const isCurrent = i === cursor;

        return (
          <div key={row.key}>
            {header && <div class="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{header}</div>}
            <div
              id={`sr-${i}`}
              role="option"
              aria-selected={isCurrent}
              class={cn(
                'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-[14px] transition-colors',
                isCurrent ? 'bg-accent text-foreground' : 'text-foreground/90'
              )}
              onMouseMove={() => !isCurrent && onCursor(i)}
              onClick={row.run}
            >
              <span class={cn('shrink-0 transition-colors', isCurrent ? 'text-primary' : 'text-muted-foreground')}>{row.icon}</span>
              <div class="min-w-0 flex-1">
                <div class="truncate">{row.label}</div>
                {row.snippet && (
                  <div class="truncate text-[12px] text-muted-foreground">
                    <Snippet text={row.snippet} />
                  </div>
                )}
              </div>
              {row.detail && <span class="shrink-0 text-[12px] text-muted-foreground">{row.detail}</span>}
              {isCurrent && <kbd class="shrink-0 rounded-sm border px-1 font-mono text-[11px] text-muted-foreground">↵</kbd>}
            </div>
          </div>
        );
      })}
    </>
  );
}

interface SearchFieldProps {
  query: string;
  onQuery: (query: string) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  activeRow: number | null;
}

function SearchField({ query, onQuery, onKeyDown, activeRow }: SearchFieldProps) {
  return (
    <div class="flex items-center gap-3 border-b px-4">
      <Search size={17} class={cn('shrink-0 transition-colors', query.trim() ? 'text-primary' : 'text-muted-foreground')} />
      <input
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls="search-results"
        aria-activedescendant={activeRow === null ? undefined : `sr-${activeRow}`}
        class="h-14 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground"
        placeholder={copy.dialogs.search.placeholder}
        value={query}
        onInput={(e) => onQuery(e.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      {places.value.length > 0 && <PlacePicker managing selected={placeFilter.value} onPick={(id) => void switchPlace(id)} class="h-7 shrink-0 px-2" />}
      <kbd class="rounded-sm border px-1 font-mono text-[11px] text-muted-foreground">{copy.dialogs.search.esc}</kbd>
    </div>
  );
}

/** ⌘K: jump to a chat (by title or by what was said), an artifact, a file, a project, or a command. */
export function SearchDialog() {
  const open = searchOpen.value;
  const place = placeFilter.value;
  const [query, setQuery] = useState('');
  const [titles, setTitles] = useFound(query, findTitles);
  const [messages, setMessages] = useFound(query, findMessages);
  const [artifacts, setArtifacts] = useFound(query, findArtifacts);
  const [files, setFiles] = useFound(query, findFiles);
  const [cursor, setCursor] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    overlays.value++;
    setQuery('');
    setTitles([]);
    setMessages([]);
    setArtifacts([]);
    setFiles([]);
    setCursor(0);

    return () => void overlays.value--;
  }, [open, setTitles, setMessages, setArtifacts, setFiles]);

  const rows = useMemo<Row[]>(
    () => buildRows(query.trim(), { titles, messages, artifacts, files }),
    // oxlint-disable-next-line react/exhaustive-deps -- the signals are read inside, so their values are the triggers
    [query, titles, messages, artifacts, files, threads.value, workspaceTree.value, place]
  );

  useEffect(() => setCursor(0), [query, place]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, rows]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      setCursor((current) => (rows.length ? (current + 1) % rows.length : 0));
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      setCursor((current) => (rows.length ? (current - 1 + rows.length) % rows.length : 0));
    } else if (e.key === 'Enter' && !e.isComposing) {
      rows[cursor]?.run();
    } else {
      return;
    }

    e.preventDefault();
  };

  return (
    <RadixDialog.Root open={open} onOpenChange={(isOpen) => (searchOpen.value = isOpen)}>
      <RadixDialog.Portal forceMount>
        <RadixDialog.Overlay
          forceMount={UNMOUNT_ON_CLOSE}
          class="fixed inset-0 z-40 bg-scrim/35 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_0.16s_var(--ease)] data-[state=closed]:animate-[fade-out_0.12s_ease-in]"
        />
        <RadixDialog.Content
          forceMount={UNMOUNT_ON_CLOSE}
          aria-describedby={undefined}
          class="fixed left-1/2 top-[16vh] z-50 flex max-h-[min(520px,70vh)] w-[640px] max-w-[92vw] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-popover outline-none data-[state=open]:animate-[dialog-in_0.18s_var(--ease)] data-[state=closed]:animate-[dialog-out_0.12s_ease-in]"
        >
          <RadixDialog.Title class="sr-only">{copy.dialogs.search.title}</RadixDialog.Title>
          <SearchField query={query} onQuery={setQuery} onKeyDown={onKey} activeRow={rows[cursor] ? cursor : null} />
          <div ref={list} id="search-results" role="listbox" class="scroll-y flex-1 p-2">
            {rows.length === 0 && <div class="px-3 py-10 text-center text-[13px] text-muted-foreground">{copy.dialogs.search.noResults(query.trim())}</div>}
            <Results rows={rows} cursor={cursor} onCursor={setCursor} />
          </div>
          <div class="flex gap-4 border-t px-4 py-2 text-[11px] text-muted-foreground">
            <span>{copy.dialogs.search.navigate}</span>
            <span>{copy.dialogs.search.open}</span>
            <span>{copy.dialogs.search.close}</span>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
