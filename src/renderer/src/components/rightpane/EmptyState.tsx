import { FileText, Files, Globe, LayoutGrid, Monitor, MessageSquare, ListTodo, Undo2, Workflow } from 'lucide-preact'
import { docList } from '@/docs'
import { runningJobs } from '@/jobs'
import { keyOf, layoutOf, openTab, type Tab } from '@/tabs'
import { labelOf, officeMeta } from './tab-labels'
import { Badge } from '../ui/badge'
import { NEW_ITEMS, createArtifact } from './new-artifact'

/** The empty pane: the tabs you can open, mirroring the + menu. */
export function EmptyState({ id }: { id: string }) {
  const lay = layoutOf(id)
  const row = 'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
  const head = 'px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground'
  const all = [...docList.value].sort((a, b) => b.updatedAt - a.updatedAt)
  const items = (kind: 'doc' | 'flow' | 'a2ui' | 'html' | 'office') =>
    all.filter((d) => d.kind === kind).map((d) => ({ t: { kind: kind, id: d.id } as Tab, icon: kind === 'flow' ? Workflow : kind === 'a2ui' ? LayoutGrid : kind === 'html' ? Monitor : kind === 'office' ? officeMeta(d.format).icon : FileText, label: d.title }))
  const groups = [
    { label: 'Documents', items: items('doc') },
    { label: 'Flows', items: items('flow') },
    { label: 'Visual artifacts', items: items('a2ui') },
    { label: 'Canvases', items: items('html') },
    { label: 'Office files', items: items('office') }
  ]
  return (
    <div class="enter-soft flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <div class="no-scrollbar max-h-full w-64 overflow-y-auto rounded-lg text-left">
        <div class={head}>New</div>
        {NEW_ITEMS.map((n) => (
          <button key={n.what} class={row} onClick={() => void createArtifact(id, n.what)}>
            <n.icon size={14} class="shrink-0" />
            <span class="flex-1">{n.label}</span>
          </button>
        ))}
        {groups.filter((g) => g.items.length > 0).map((g) => (
          <div key={g.label}>
            <div class={head}>{g.label}</div>
            {g.items.map((it) => (
              <button key={keyOf(it.t)} class={row} title={it.label} onClick={() => openTab(id, it.t)}>
                <it.icon size={14} class="shrink-0" />
                <span class="min-w-0 flex-1 truncate">{it.label}</span>
              </button>
            ))}
          </div>
        ))}
        <div class={head}>Open</div>
        <button class={row} onClick={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}` })}>
          <Globe size={14} class="shrink-0" />
          <span class="flex-1">New browser tab</span>
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'files' })}>
          <Files size={14} class="shrink-0" />
          <span class="flex-1">Files</span>
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'jobs' })}>
          <ListTodo size={14} class="shrink-0" />
          <span class="flex-1">Background tasks</span>
          {runningJobs(id) > 0 && <Badge variant="solid" shape="count">{runningJobs(id)}</Badge>}
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'sideChats' })}>
          <MessageSquare size={14} class="shrink-0" />
          <span class="flex-1">Side chats</span>
        </button>
        {lay.closed.length > 0 && (
          <>
            <div class={head}>Recently closed</div>
            {lay.closed.slice(0, 5).map((t) => (
              <button key={keyOf(t)} class={row} title={labelOf(t)} onClick={() => openTab(id, t)}>
                <Undo2 size={14} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{labelOf(t)}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
