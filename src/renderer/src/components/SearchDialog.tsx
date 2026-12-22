import * as D from '@radix-ui/react-dialog';
import { memo } from 'preact/compat';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { FolderOpen, MessageSquare, PanelLeft, PanelRight, Plus, Puzzle, Search, Settings, Sparkles } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import type { ContentHit } from '../../../shared/ipc';
import { matchesWords, splitSnippet } from '../../../shared/search';
import { api } from '../api';
import { activeId, newThread, openPlugins, projectById, restartOnboarding, searchOpen, selectThread, settingsOpen, threads, workspaceTree } from '../state';
import { overlays, paneOpen, setPane, setSidebarOpen, sidebarOpen } from '../layout';
import { cn } from '@/lib/utils';
import { UNMOUNT_ON_CLOSE } from './ui/motion';
import { copy } from '../../../themes/active';

type Row = { key: string; group: string; icon: ComponentChildren; label: string; detail?: string; snippet?: string; run: () => void };

const ACTIONS: { id: string; label: string; icon: ComponentChildren; run: () => void }[] = [
  { id: 'new', label: copy.dialogs.search.newChat, icon: <Plus size={15} />, run: () => void newThread() },
  { id: 'plugins', label: copy.dialogs.search.plugins, icon: <Puzzle size={15} />, run: () => openPlugins() },
  { id: 'settings', label: copy.dialogs.search.settings, icon: <Settings size={15} />, run: () => (settingsOpen.value = true) },
  { id: 'welcome', label: copy.dialogs.search.setup, icon: <Sparkles size={15} />, run: () => void restartOnboarding() },
  { id: 'sidebar', label: copy.dialogs.search.sidebar, icon: <PanelLeft size={15} />, run: () => setSidebarOpen(!sidebarOpen.value) },
  { id: 'pane', label: copy.dialogs.search.panel, icon: <PanelRight size={15} />, run: () => setPane(activeId.value, !paneOpen.value) }
];

const RECENT = 6;
const MAX_TITLES = 8;

const Snippet = memo(function Snippet({ text }: { text: string }) {
  return (
    <>
      {splitSnippet(text).map((p, i) =>
        p.hit ? (
          <mark key={i} class="rounded-[3px] bg-primary/15 px-0.5 font-semibold text-foreground">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        )
      )}
    </>
  );
});

/** ⌘K: jump to a chat (by title or by what was said), a project, or a command. */
export function SearchDialog() {
  const open = searchOpen.value;
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ContentHit[]>([]);
  const [cursor, setCursor] = useState(0);
  const seq = useRef(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    overlays.value++;
    setQuery('');
    setHits([]);
    setCursor(0);

    return () => void overlays.value--;
  }, [open]);

  // Message search goes to the main process, a beat after typing stops; late answers to old queries are dropped.
  useEffect(() => {
    const q = query.trim();
    const mine = ++seq.current;
    if (!q) {
      return void setHits([]);
    }

    const t = setTimeout(() => {
      api.threads.search(q).then(
        (r) => mine === seq.current && setHits(r),
        () => mine === seq.current && setHits([])
      );
    }, 120);

    return () => clearTimeout(t);
  }, [query]);

  const close = () => (searchOpen.value = false);
  const go = (run: () => void) => () => {
    close();
    run();
  };

  const rows = useMemo<Row[]>(() => {
    const q = query.trim();
    const chat = (t: (typeof threads.value)[number], snippet?: string): Row => ({
      key: `t:${t.id}`,
      group: copy.dialogs.search.groups.chats,
      icon: <MessageSquare size={15} />,
      label: t.title,
      detail: (t.projectId && projectById(t.projectId)?.name) || undefined,
      snippet,
      run: go(() => void selectThread(t.id))
    });
    const actions = ACTIONS.filter((a) => !q || matchesWords(a.label, q)).map<Row>((a) => ({
      key: `a:${a.id}`,
      group: copy.dialogs.search.groups.actions,
      icon: a.icon,
      label: a.label,
      run: go(a.run)
    }));
    if (!q) {
      return [...threads.value.slice(0, RECENT).map((t) => ({ ...chat(t), group: copy.dialogs.search.groups.recent })), ...actions];
    }

    const allThreads = threads.value;
    const threadsById = new Map(allThreads.map((t) => [t.id, t]));
    const byTitle = allThreads.filter((t) => matchesWords(t.title, q)).slice(0, MAX_TITLES);
    const seen = new Set(byTitle.map((t) => t.id));
    const snippets = new Map(hits.map((h) => [h.threadId, h.snippet]));
    const byContent = hits.flatMap((h) => {
      const t = threadsById.get(h.threadId);

      return t && !seen.has(t.id) ? [chat(t, h.snippet)] : [];
    });
    const firstByProject = new Map<string, (typeof allThreads)[number]>();
    for (const t of allThreads) {
      if (t.projectId && !firstByProject.has(t.projectId)) {
        firstByProject.set(t.projectId, t);
      }
    }

    const projects = workspaceTree.value.projects
      .filter((p) => matchesWords(p.name, q))
      .slice(0, 4)
      .map<Row>((p) => {
        const first = firstByProject.get(p.id);

        return {
          key: `p:${p.id}`,
          group: copy.dialogs.search.groups.projects,
          icon: <FolderOpen size={15} />,
          label: p.name,
          run: go(() => void (first ? selectThread(first.id) : newThread(p.id)))
        };
      });

    return [...actions, ...byTitle.map((t) => chat(t, snippets.get(t.id))), ...byContent, ...projects];
  }, [query, hits, threads.value, workspaceTree.value]);

  useEffect(() => setCursor(0), [query]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, rows]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      setCursor((c) => (rows.length ? (c + 1) % rows.length : 0));
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      setCursor((c) => (rows.length ? (c - 1 + rows.length) % rows.length : 0));
    } else if (e.key === 'Enter' && !e.isComposing) {
      rows[cursor]?.run();
    } else {
      return;
    }

    e.preventDefault();
  };

  let lastGroup = '';

  return (
    <D.Root open={open} onOpenChange={(o) => (searchOpen.value = o)}>
      <D.Portal forceMount>
        <D.Overlay
          forceMount={UNMOUNT_ON_CLOSE}
          class="fixed inset-0 z-40 bg-scrim/35 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_0.16s_var(--ease)] data-[state=closed]:animate-[fade-out_0.12s_ease-in]"
        />
        <D.Content
          forceMount={UNMOUNT_ON_CLOSE}
          aria-describedby={undefined}
          class="fixed left-1/2 top-[16vh] z-50 flex max-h-[min(520px,70vh)] w-[640px] max-w-[92vw] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-popover outline-none data-[state=open]:animate-[dialog-in_0.18s_var(--ease)] data-[state=closed]:animate-[dialog-out_0.12s_ease-in]"
        >
          <D.Title class="sr-only">{copy.dialogs.search.title}</D.Title>
          <div class="flex items-center gap-3 border-b px-4">
            <Search size={17} class={cn('shrink-0 transition-colors', query.trim() ? 'text-primary' : 'text-muted-foreground')} />
            <input
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls="search-results"
              aria-activedescendant={rows[cursor] ? `sr-${cursor}` : undefined}
              class="h-14 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground"
              placeholder={copy.dialogs.search.placeholder}
              value={query}
              onInput={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={onKey}
            />
            <kbd class="rounded-sm border px-1 font-mono text-[11px] text-muted-foreground">{copy.dialogs.search.esc}</kbd>
          </div>
          <div ref={list} id="search-results" role="listbox" class="scroll-y flex-1 p-2">
            {rows.length === 0 && <div class="px-3 py-10 text-center text-[13px] text-muted-foreground">{copy.dialogs.search.noResults(query.trim())}</div>}
            {rows.map((r, i) => {
              const header = r.group !== lastGroup ? r.group : null;
              lastGroup = r.group;

              return (
                <div key={r.key}>
                  {header && <div class="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{header}</div>}
                  <div
                    id={`sr-${i}`}
                    role="option"
                    aria-selected={i === cursor}
                    class={cn(
                      'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-[14px] transition-colors',
                      i === cursor ? 'bg-accent text-foreground' : 'text-foreground/90'
                    )}
                    onMouseMove={() => i !== cursor && setCursor(i)}
                    onClick={r.run}
                  >
                    <span class={cn('shrink-0 transition-colors', i === cursor ? 'text-primary' : 'text-muted-foreground')}>{r.icon}</span>
                    <div class="min-w-0 flex-1">
                      <div class="truncate">{r.label}</div>
                      {r.snippet && (
                        <div class="truncate text-[12px] text-muted-foreground">
                          <Snippet text={r.snippet} />
                        </div>
                      )}
                    </div>
                    {r.detail && <span class="shrink-0 text-[12px] text-muted-foreground">{r.detail}</span>}
                    {i === cursor && <kbd class="shrink-0 rounded-sm border px-1 font-mono text-[11px] text-muted-foreground">↵</kbd>}
                  </div>
                </div>
              );
            })}
          </div>
          <div class="flex gap-4 border-t px-4 py-2 text-[11px] text-muted-foreground">
            <span>{copy.dialogs.search.navigate}</span>
            <span>{copy.dialogs.search.open}</span>
            <span>{copy.dialogs.search.close}</span>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
