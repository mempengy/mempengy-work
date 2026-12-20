import { useEffect, useState } from 'preact/hooks'
import { AlignCenter, AlignLeft, AlignRight, Bold, ChevronDown, Check, Grid2x2, Italic, List, Merge, PaintBucket, Plus, Redo2, Strikethrough, Type, Undo2, WrapText } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { Floating } from './Floating'
import { EditorToolbar, useXlsxCommand, useXlsxCommands, type XlsxCommandId } from '@betteroffice/xlsx-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { InputGroup } from '@/components/ui/input-group'
import { Separator } from '@/components/ui/separator'
import { Tip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const COLORS = ['#111111', '#6B6B6B', '#C0392B', '#E67E22', '#D4A017', '#2E8B57', '#2F6FED', '#8E44AD']
const FILLS = ['#FFFFFF', '#F1EFEA', '#FDE9E7', '#FDF0E1', '#FBF3D0', '#E4F3EA', '#E3EEFB', '#EFE6F7']
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 24, 36]
const FORMATS = [['automatic', 'Automatic'], ['number', 'Number'], ['percent', 'Percent'], ['currency', 'Currency'], ['date', 'Date'], ['time', 'Time'], ['scientific', 'Scientific'], ['plainText', 'Plain text']] as const

/** A click on a button must not move focus out of the grid, or the selection is lost. */
const keepFocus = (e: Event) => e.preventDefault()
const run = (p: Promise<unknown>) => void p.catch(() => undefined)

function IconButton({ label, onClick, disabled, active, children }: { label: string; onClick?: () => void; disabled?: boolean; active?: boolean; children: ComponentChildren }) {
  return (
    <Tip label={label}>
      <Button variant="ghost" size="icon" aria-label={label} aria-pressed={active} disabled={disabled} onMouseDown={keepFocus} onClick={onClick} class={cn('size-9', active && 'bg-accent text-foreground')}>
        {children}
      </Button>
    </Tip>
  )
}

/** A button wired to one editor command: enabled and pressed state come from the editor, so it follows the selection. */
function Cmd({ id, label, icon, active }: { id: 'undo' | 'redo' | 'bold' | 'italic' | 'strikethrough'; label: string; icon: ComponentChildren; active?: boolean }) {
  const c = useXlsxCommand(id as XlsxCommandId)
  return (
    <IconButton label={c.shortcut ? `${label} (${c.shortcut})` : label} disabled={!c.state.enabled} active={active ?? c.state.active === true} onClick={() => run(c.execute(null as never))}>
      {icon}
    </IconButton>
  )
}

const Swatch = ({ color, label, selected, onClick }: { color: string; label: string; selected?: boolean; onClick: () => void }) => (
  <button type="button" title={label} aria-label={label} onMouseDown={keepFocus} onClick={onClick} class={cn('size-6 cursor-pointer rounded-md border border-black/15 p-0', selected && 'ring-2 ring-ring ring-offset-1')} style={{ background: color }} />
)

function ColorPicker({ id, label, icon, colors, fallback }: { id: 'textColor' | 'fillColor'; label: string; icon: ComponentChildren; colors: string[]; fallback: string }) {
  const c = useXlsxCommand(id)
  const cur = (c.state.value ?? '').toString().toLowerCase()
  return (
    <Popover>
      <Tip label={label}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" disabled={!c.state.enabled} onMouseDown={keepFocus} aria-label={label} class="size-9">
            <span class="flex flex-col items-center gap-px">{icon}<span class="h-0.5 w-4 rounded" style={{ background: cur || fallback }} /></span>
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-auto p-2" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="flex flex-wrap gap-1.5" style={{ width: 4 * 30 }}>
          {colors.map((col) => <Swatch key={col} color={col} label={col} selected={cur === col.toLowerCase()} onClick={() => run(c.execute({ color: col }))} />)}
        </div>
        <label class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          Custom
          <input type="color" value={cur || fallback} onChange={(e) => run(c.execute({ color: (e.target as HTMLInputElement).value }))} />
        </label>
      </PopoverContent>
    </Popover>
  )
}

function FontSize() {
  const size = useXlsxCommand('fontSize')
  return (
    <Popover>
      <Tip label="Font size">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" disabled={!size.state.enabled} onMouseDown={keepFocus} aria-label="Font size" class="h-9 gap-0.5 px-1.5 tabular-nums text-foreground">
            {size.state.value ?? '–'}<ChevronDown size={13} class="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-20 p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid max-h-60 gap-0.5 overflow-auto">
          {SIZES.map((n) => (
            <Button key={n} variant="ghost" size="sm" onMouseDown={keepFocus} onClick={() => run(size.execute({ points: n }))} class={cn('justify-start', size.state.value === n && 'bg-accent text-foreground')}>{n}</Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function Align() {
  const a = useXlsxCommand('horizontalAlignment')
  const items = [['left', 'Align left', AlignLeft], ['center', 'Center', AlignCenter], ['right', 'Align right', AlignRight]] as const
  const Current = (items.find(([v]) => v === a.state.value) ?? items[0])[2]
  return (
    <Popover>
      <Tip label="Alignment">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" disabled={!a.state.enabled} onMouseDown={keepFocus} aria-label="Alignment" class="size-9"><Current size={18} /></Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-auto p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="flex gap-0.5">
          {items.map(([v, label, Icon]) => (
            <IconButton key={v} label={label} active={a.state.value === v} onClick={() => run(a.execute({ value: v }))}><Icon size={18} /></IconButton>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function Wrap() {
  const w = useXlsxCommand('textWrapping')
  const on = w.state.value === 'wrap'
  return <IconButton label="Wrap text" disabled={!w.state.enabled} active={on} onClick={() => run(w.execute({ value: on ? 'overflow' : 'wrap' }))}><WrapText size={18} /></IconButton>
}

function Format() {
  const f = useXlsxCommand('numberFormat')
  const kind = f.state.value?.kind
    return (
    <Popover>
      <Tip label="Number format">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" disabled={!f.state.enabled} onMouseDown={keepFocus} aria-label="Number format" class="h-9 gap-1 px-2 text-foreground">
            <span class="tabular-nums">123</span><ChevronDown size={13} class="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-40 p-1" align="start" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid gap-0.5">
          {FORMATS.map(([v, label]) => (
            <Button key={v} variant="ghost" size="sm" onMouseDown={keepFocus} onClick={() => run(f.execute({ value: v }))} class={cn('justify-start', kind === v && 'bg-accent text-foreground')}>{label}</Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function Borders() {
  const b = useXlsxCommand('borderPreset')
  const items = [['all', 'All borders'], ['outer', 'Outer'], ['inner', 'Inner'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right'], ['none', 'None']] as const
  return (
    <Popover>
      <Tip label="Borders">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" disabled={!b.state.enabled} onMouseDown={keepFocus} aria-label="Borders" class="size-9"><Grid2x2 size={18} /></Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-36 p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid gap-0.5">
          {items.map(([v, label]) => <Button key={v} variant="ghost" size="sm" onMouseDown={keepFocus} onClick={() => run(b.execute({ value: v }))} class="justify-start">{label}</Button>)}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function MergeCells() {
  const m = useXlsxCommand('merge')
  const items = [['all', 'Merge all'], ['horizontal', 'Merge horizontally'], ['vertical', 'Merge vertically'], ['unmerge', 'Unmerge']] as const
  return (
    <Popover>
      <Tip label="Merge cells">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" disabled={!m.state.enabled} onMouseDown={keepFocus} aria-label="Merge cells" class="size-9"><Merge size={18} /></Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-48 p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid gap-0.5">
          {items.map(([v, label]) => <Button key={v} variant="ghost" size="sm" onMouseDown={keepFocus} onClick={() => run(m.execute({ value: v }))} class="justify-start">{label}</Button>)}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const Sep = () => <Separator orientation="vertical" class="mx-1.5 h-6" />

/** Flat, borderless formula bar: the editor's own inputs, stripped of their boxes and stretched to the edge of the pane. */
const FORMULA_CSS = `
.pengy-formula [data-testid='xlsx-editor-toolbar'] { flex: 1 1 auto !important; min-width: 0; }
.pengy-formula [role='group'][aria-label='Formula bar'] { flex: 1 1 auto !important; min-width: 0 !important; gap: 2px !important; }
.pengy-formula input { border: 0 !important; background: transparent !important; box-shadow: none !important; outline: none !important; height: 32px !important; color: inherit !important; }
.pengy-formula input[data-testid='xlsx-name-box'] { width: 64px !important; border-radius: 6px !important; }
.pengy-formula input[data-testid='xlsx-formula-input'] { flex: 1 1 0 !important; min-width: 0 !important; }
.pengy-formula input::placeholder { color: var(--muted-foreground); }`

/** The formula bar, docked on top: name box, fx and the input, running to the right edge of the pane. */
export function XlsxFormulaBar() {
  return (
    <div class="pengy-formula flex h-11 flex-none items-center border-b border-border bg-card px-2">
      <style>{FORMULA_CSS}</style>
      <InputGroup class="w-full flex-1">
        <EditorToolbar mode="commands"><EditorToolbar.FormulaBar /></EditorToolbar>
      </InputGroup>
    </div>
  )
}

const TABS = "[role='tablist'][aria-label='Sheets']"
type Sheet = { index: number; name: string; active: boolean }

/** The editor draws its own sheet tabs and offers no list of them, so read them back from there. */
function useSheets(): Sheet[] {
  const [sheets, set] = useState<Sheet[]>([])
  useEffect(() => {
    const read = () => set([...document.querySelectorAll<HTMLElement>(`${TABS} [role='tab']`)].map((t, i) => ({ index: Number(t.dataset['sheetIndex'] ?? i), name: t.textContent ?? '', active: t.getAttribute('aria-selected') === 'true' })))
    read()
    const mo = new MutationObserver(read)
    const attach = () => { const l = document.querySelector(TABS); if (l) mo.observe(l, { childList: true, subtree: true, attributes: true, characterData: true }); return l }
    // The list mounts after the toolbar does.
    if (!attach()) { const wait = new MutationObserver(() => { if (attach()) { wait.disconnect(); read() } }); wait.observe(document.body, { childList: true, subtree: true }); return () => { wait.disconnect(); mo.disconnect() } }
    return () => mo.disconnect()
  }, [])
  return sheets
}

/** The editor's own tab strip stays (it still holds the height and takes the clicks) but is hidden: ours replaces it, so the tabs can be dragged. */
const SHEET_CSS = `[role='application'][aria-label='Spreadsheet editor'] ${TABS} { height: 40px; visibility: hidden; }`

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Bottom left, as in the reference: a button for a new sheet and one that lists the sheets in a popover. */
export function XlsxSheetControls() {
  const add = useXlsxCommand('insertSheet')
  const store = useXlsxCommands()
  const sheets = useSheets()
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null)
  const go = (i: number) => document.querySelector<HTMLElement>(`${TABS} [data-sheet-index='${i}']`)?.click()
  /** Moves a sheet to a new place: the editor only moves the active sheet one step at a time, so select it and step. */
  const move = async (from: number, to: number) => {
    if (from === to) return
    go(from)
    await sleep(40)
    const dir = to > from ? 'right' : 'left'
    for (let n = Math.abs(to - from); n > 0; n--) { await store.execute('moveSheet', { direction: dir }).catch(() => undefined); await sleep(20) }
  }
  return (
    <div class="absolute bottom-0 left-0 right-0 z-40 flex h-10 items-center gap-0.5 border-t border-border bg-card pl-1.5 pr-2">
      <style>{SHEET_CSS}</style>
      <IconButton label="New sheet" disabled={!add.state.enabled} onClick={() => run(add.execute(null as never))}><Plus size={18} /></IconButton>
      <Popover>
        <Tip label="All sheets">
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="All sheets" onMouseDown={keepFocus} class="size-9"><List size={18} /></Button>
          </PopoverTrigger>
        </Tip>
        <PopoverContent class="w-52 p-1" align="start" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
          <div class="grid max-h-72 gap-0.5 overflow-auto">
            {sheets.map((sh) => (
              <Button key={sh.index} variant="ghost" size="sm" onMouseDown={keepFocus} onClick={() => go(sh.index)} class={cn('justify-start gap-2', sh.active && 'bg-accent text-foreground')}>
                <Check size={14} class={sh.active ? 'opacity-100' : 'opacity-0'} />{sh.name}
              </Button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <div class="ml-1 flex min-w-0 items-center gap-0.5 overflow-x-auto" role="presentation">
        {sheets.map((sh) => (
          <button
            key={sh.index}
            type="button"
            draggable
            onMouseDown={keepFocus}
            onClick={() => go(sh.index)}
            onDragStart={(e) => { e.dataTransfer!.effectAllowed = 'move'; setDrag({ from: sh.index, over: null }) }}
            onDragOver={(e) => { if (drag) { e.preventDefault(); if (drag.over !== sh.index) setDrag({ ...drag, over: sh.index }) } }}
            onDrop={(e) => { e.preventDefault(); const from = drag?.from; setDrag(null); if (from !== undefined) void move(from, sh.index) }}
            onDragEnd={() => setDrag(null)}
            class={cn('shrink-0 cursor-pointer rounded-md px-3 py-1.5 text-[13px] text-foreground transition-colors hover:bg-accent/60', sh.active && 'bg-accent font-semibold', drag?.from === sh.index && 'opacity-40', drag && drag.over === sh.index && drag.from !== sh.index && 'ring-2 ring-ring')}
          >
            {sh.name}
          </button>
        ))}
      </div>
    </div>
  )
}

/** The formatting pill that floats over the bottom of the grid. Every button runs one editor command and reads its state from it, so only the look is ours. */
export function XlsxToolbar() {
  return (
    <Floating bottom={52} plain>
      <div class="flex max-w-full items-center gap-0.5 overflow-x-auto whitespace-nowrap px-1" role="toolbar" aria-label="Spreadsheet">
        <Cmd id="undo" label="Undo" icon={<Undo2 size={18} />} />
        <Cmd id="redo" label="Redo" icon={<Redo2 size={18} />} />
        <Sep />
        <Cmd id="bold" label="Bold" icon={<Bold size={18} />} />
        <Cmd id="italic" label="Italic" icon={<Italic size={18} />} />
        <Cmd id="strikethrough" label="Strikethrough" icon={<Strikethrough size={18} />} />
        <FontSize />
        <Align />
        <Wrap />
        <Sep />
        <ColorPicker id="textColor" label="Text color" icon={<Type size={18} />} colors={COLORS} fallback="#111111" />
        <ColorPicker id="fillColor" label="Fill color" icon={<PaintBucket size={18} />} colors={FILLS} fallback="#ffffff" />
        <Borders />
        <MergeCells />
        <Sep />
        <Format />
      </div>
    </Floating>
  )
}
