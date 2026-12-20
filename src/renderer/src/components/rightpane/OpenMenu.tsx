import { FileText, Files, Globe, Plus, LayoutGrid, Monitor, MessageSquare, ListTodo, Undo2, Workflow } from 'lucide-preact'
import { docList } from '@/docs'
import { runningJobs } from '@/jobs'
import { keyOf, layoutOf, openTab } from '@/tabs'
import { Button } from '../ui/button'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu'
import { when } from '@/lib/format'
import { labelOf } from './tab-labels'

/** The + menu: everything that exists (open or not) and what was closed recently. */
export function OpenMenu({ id }: { id: string }) {
  const lay = layoutOf(id)
  const titleOf = labelOf
  const allArtifacts = [...docList.value].sort((a, b) => b.updatedAt - a.updatedAt)
  const docs = allArtifacts.filter((d) => d.kind === 'doc')
  const flows = allArtifacts.filter((d) => d.kind === 'flow')
  const a2uis = allArtifacts.filter((d) => d.kind === 'a2ui')
  const htmls = allArtifacts.filter((d) => d.kind === 'html')
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" class="no-drag shrink-0" title="Open a tab">
          <Plus size={14} />
        </Button>
      </MenuTrigger>
      <MenuContent class="w-72">
        <MenuLabel>Documents</MenuLabel>
        {docs.length === 0 && <div class="px-2 py-1.5 text-xs text-muted-foreground">None yet. Ask Pengy to write one.</div>}
        {docs.map((d) => (
          <MenuItem key={d.id} onSelect={() => openTab(id, { kind: 'doc', id: d.id })}>
            <FileText size={13} class="shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{d.title}</span>
            <span class="shrink-0 text-[11px] text-muted-foreground">{when(d.updatedAt)}</span>
          </MenuItem>
        ))}
        {flows.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Flows</MenuLabel>
            {flows.map((f) => (
              <MenuItem key={f.id} onSelect={() => openTab(id, { kind: 'flow', id: f.id })}>
                <Workflow size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{f.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(f.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        {a2uis.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Visual artifacts</MenuLabel>
            {a2uis.map((u) => (
              <MenuItem key={u.id} onSelect={() => openTab(id, { kind: 'a2ui', id: u.id })}>
                <LayoutGrid size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{u.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(u.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        {htmls.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Canvases</MenuLabel>
            {htmls.map((h) => (
              <MenuItem key={h.id} onSelect={() => openTab(id, { kind: 'html', id: h.id })}>
                <Monitor size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{h.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(h.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        <MenuSeparator />
        <MenuItem onSelect={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}` })}>
          <Globe size={13} />
          <span class="flex-1">New browser tab</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'files' })}>
          <Files size={13} />
          <span class="flex-1">Files</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'jobs' })}>
          <ListTodo size={13} />
          <span class="flex-1">Background tasks</span>
          {runningJobs(id) > 0 && <span class="rounded-full bg-primary px-1.5 text-[11px] text-primary-foreground">{runningJobs(id)}</span>}
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'sideChats' })}>
          <MessageSquare size={13} />
          <span class="flex-1">Side chats</span>
        </MenuItem>
        {lay.closed.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Recently closed</MenuLabel>
            {lay.closed.slice(0, 5).map((t) => (
              <MenuItem key={keyOf(t)} onSelect={() => openTab(id, t)}>
                <Undo2 size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{titleOf(t)}</span>
              </MenuItem>
            ))}
          </>
        )}
      </MenuContent>
    </Menu>
  )
}
