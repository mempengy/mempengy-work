import { ArrowUpRight, LayoutGrid } from 'lucide-preact'
import { activeId } from '@/state'
import { docList } from '@/docs'
import { setPane } from '@/layout'
import { openTab } from '@/tabs'
import { cn } from '@/lib/utils'

/** Clickable preview card for a `kind: 'a2ui'` artifact. */
export function A2UILinkCard({ a2uiId, title: fallbackTitle, className }: { a2uiId: number; title?: string; className?: string }) {
  const tid = activeId.value
  const item = docList.value.find((d) => d.id === a2uiId && d.kind === 'a2ui')
  const title = item?.title || fallbackTitle || `UI #${a2uiId || '?'}`
  const missing = !item && docList.value.length > 0

  return (
    <button
      type="button"
      contentEditable={false}
      disabled={missing || !a2uiId}
      onClick={() => {
        if (tid && a2uiId && !missing) {
          openTab(tid, { kind: 'a2ui', id: a2uiId })
          setPane(tid, true)
        }
      }}
      class={cn(
        'my-2 flex w-full items-center gap-3 rounded-lg border bg-card p-3.5 text-left transition-colors',
        missing ? 'cursor-default opacity-65' : 'cursor-pointer hover:border-primary/50 hover:bg-accent/40',
        className
      )}
    >
      <div class="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <LayoutGrid size={18} />
      </div>
      <div class="min-w-0 flex-1">
        <div class="truncate text-sm font-medium text-foreground">{title}</div>
        <div class="text-[11px] text-muted-foreground">
          {missing ? `Visual artifact #${a2uiId} was not found` : `Visual artifact · v${item?.version ?? 1} · Click to open`}
        </div>
      </div>
      {!missing && <ArrowUpRight size={15} class="shrink-0 text-muted-foreground" />}
    </button>
  )
}
