import { useEffect, useMemo, useState } from 'preact/hooks'
import { AlertCircle, CheckCircle2, Info, AlertTriangle } from 'lucide-preact'
import { parseA2UI, resolveBinding, setAtPath, type A2UIComponent, type A2UISurface } from '../../../shared/a2ui'
import { cn } from '@/lib/utils'

interface Props {
  /** Raw JSON string (from fenced ```a2ui block or artifact.markdown). */
  code: string
  /** Optional handler invoked when an interactive component with an `action` fires. */
  onAction?: (action: string, component: A2UIComponent, data: Record<string, unknown>) => void
  /** Compact framing when embedded inline inside a doc or chat message. */
  inline?: boolean
  /** The block is still streaming in (docs): an unfinished parse shows the loading skeleton, not an error. */
  pending?: boolean
  className?: string
}

const asStr = (v: unknown, fallback = ''): string => (v === null || v === undefined ? fallback : String(v))
const asNum = (v: unknown, fallback = 0): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}
const asBool = (v: unknown): boolean => Boolean(v)
const bindingPath = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('@') && v.length > 1 ? v : null)

/** Skeleton card shown while an ```a2ui block streams in, before its JSON is complete. */
export function A2UISkeleton({ className }: { className?: string }) {
  return (
    <div contentEditable={false} class={cn('my-2 flex h-32 flex-col overflow-hidden rounded-lg border bg-card p-4', className)}>
      <div class="flex-1 space-y-2">
        <div class="h-2.5 w-1/2 animate-pulse rounded bg-muted" />
        <div class="h-2.5 w-3/4 animate-pulse rounded bg-muted" style={{ animationDelay: '200ms' }} />
      </div>
      <span class="shimmer text-[11px] font-medium">Rendering visual</span>
    </div>
  )
}

/**
 * Declarative Preact renderer for A2UI surfaces.
 * Renders only allowlisted catalog components styled with Pengy's Tailwind theme tokens — no raw HTML or JS execution.
 */
export function A2UISurfaceView({ code, onAction, inline, pending, className }: Props) {
  const parsed = useMemo<{ surface: A2UISurface | null; error: string | null }>(() => {
    try {
      return { surface: parseA2UI(code), error: null }
    } catch (e: any) {
      return { surface: null, error: e?.message ?? String(e) }
    }
  }, [code])

  const [data, setData] = useState<Record<string, unknown>>(() => parsed.surface?.data ?? {})
  const [tabState, setTabState] = useState<Record<string, number>>({})
  const [lastAction, setLastAction] = useState<string | null>(null)

  useEffect(() => {
    setData(parsed.surface?.data ?? {})
    setTabState({})
    setLastAction(null)
  }, [parsed.surface])

  if (parsed.error || !parsed.surface) {
    if (pending) return <A2UISkeleton className={className} />
    return (
      <div class={cn('my-2 overflow-hidden rounded-lg border border-danger/40 bg-danger/5', className)}>
        <div class="flex items-center gap-1.5 border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[11px] font-medium text-danger">
          <AlertCircle size={12} /> Could not render visual block
        </div>
        <div class="px-3 py-2 text-xs text-danger">{parsed.error}</div>
        <pre class="m-0 max-h-48 overflow-auto border-t border-danger/20 bg-muted/40 p-2.5 text-[11px] text-muted-foreground">
          <code>{code}</code>
        </pre>
      </div>
    )
  }

  const byId = new Map(parsed.surface.components.map((c) => [c.id, c]))
  const updateValue = (path: string | null, nextVal: unknown) => {
    if (!path) return
    setData((prev) => setAtPath(prev, path, nextVal))
  }
  const trigger = (c: A2UIComponent) => {
    const name = c.action || asStr(c.props?.action)
    if (!name) return
    if (onAction) onAction(name, c, data)
    else setLastAction(name)
  }

  const renderNode = (id: string, depth = 0): any => {
    if (depth > 20) return null
    const c = byId.get(id)
    if (!c) return null
    const p = c.props ?? {}
    const children = (c.children ?? []).map((ch) => renderNode(ch, depth + 1))

    switch (c.type) {
      case 'Column': {
        const gap = p.gap === 'sm' ? 'gap-2' : p.gap === 'lg' ? 'gap-5' : 'gap-3'
        return (
          <div key={c.id} class={cn('flex flex-col', gap)}>
            {children}
          </div>
        )
      }
      case 'Row': {
        const gap = p.gap === 'sm' ? 'gap-2' : p.gap === 'lg' ? 'gap-5' : 'gap-3'
        const align = p.align === 'center' ? 'items-center' : p.align === 'end' ? 'items-end' : p.align === 'stretch' ? 'items-stretch' : 'items-start'
        const justify = p.justify === 'between' ? 'justify-between' : p.justify === 'center' ? 'justify-center' : p.justify === 'end' ? 'justify-end' : 'justify-start'
        return (
          <div key={c.id} class={cn('flex flex-wrap', gap, align, justify)}>
            {children}
          </div>
        )
      }
      case 'Grid': {
        const cols = Math.min(4, Math.max(1, asNum(p.columns, 2)))
        const colsCls = cols === 1 ? 'grid-cols-1' : cols === 2 ? 'grid-cols-1 sm:grid-cols-2' : cols === 3 ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'
        const gap = p.gap === 'sm' ? 'gap-2' : p.gap === 'lg' ? 'gap-5' : 'gap-3'
        return (
          <div key={c.id} class={cn('grid', colsCls, gap)}>
            {children}
          </div>
        )
      }
      case 'Card': {
        const title = asStr(resolveBinding(p.title, data))
        const subtitle = asStr(resolveBinding(p.subtitle ?? p.description, data))
        return (
          <div key={c.id} class="min-w-0 rounded-lg border bg-card p-4 text-card-foreground shadow-sm">
            {(title || subtitle) && (
              <div class="mb-3">
                {title && <div class="text-sm font-semibold leading-snug">{title}</div>}
                {subtitle && <div class="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>}
              </div>
            )}
            <div class="flex flex-col gap-3">{children}</div>
          </div>
        )
      }
      case 'Heading': {
        const text = asStr(resolveBinding(p.text ?? p.label, data))
        const level = Math.min(4, Math.max(1, asNum(p.level, 2)))
        const cls = level === 1 ? 'text-xl font-bold tracking-tight' : level === 2 ? 'text-base font-semibold tracking-tight' : level === 3 ? 'text-sm font-semibold' : 'text-xs font-semibold uppercase tracking-wide text-muted-foreground'
        return (
          <div key={c.id} class={cls}>
            {text}
          </div>
        )
      }
      case 'Text': {
        const text = asStr(resolveBinding(p.text ?? p.value, data))
        const muted = p.variant === 'muted' || p.muted === true
        const small = p.size === 'sm' || p.variant === 'caption'
        return (
          <p key={c.id} class={cn('m-0 leading-relaxed', small ? 'text-xs' : 'text-sm', muted ? 'text-muted-foreground' : 'text-foreground')}>
            {text}
          </p>
        )
      }
      case 'Badge': {
        const text = asStr(resolveBinding(p.text ?? p.label, data))
        const v = asStr(p.variant, 'default')
        const cls =
          v === 'success'
            ? 'bg-success/15 text-success border-success/30'
            : v === 'warning'
              ? 'bg-warning/15 text-warning border-warning/30'
              : v === 'danger'
                ? 'bg-danger/15 text-danger border-danger/30'
                : v === 'primary'
                  ? 'bg-primary/15 text-primary border-primary/30'
                  : 'bg-muted text-muted-foreground border-border'
        return (
          <span key={c.id} class={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium', cls)}>
            {text}
          </span>
        )
      }
      case 'Divider':
        return <hr key={c.id} class="my-1 border-t border-border" />
      case 'Spacer':
        return <div key={c.id} class={p.size === 'lg' ? 'h-6' : p.size === 'sm' ? 'h-2' : 'h-4'} />
      case 'Button': {
        const label = asStr(resolveBinding(p.label ?? p.text, data), 'Button')
        const v = asStr(p.variant, 'default')
        const cls =
          v === 'primary' || v === 'default'
            ? 'bg-primary text-primary-foreground hover:bg-primary/90 border-transparent'
            : v === 'danger'
              ? 'bg-danger text-white hover:bg-danger/90 border-transparent'
              : v === 'ghost'
                ? 'bg-transparent hover:bg-accent text-foreground border-transparent'
                : 'bg-background hover:bg-accent text-foreground border-border'
        return (
          <button
            key={c.id}
            type="button"
            disabled={Boolean(p.disabled)}
            onClick={() => trigger(c)}
            class={cn('inline-flex h-8 cursor-pointer items-center justify-center rounded-md border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50', cls)}
          >
            {label}
          </button>
        )
      }
      case 'TextField': {
        const label = asStr(p.label)
        const path = bindingPath(p.value)
        const val = asStr(resolveBinding(p.value, data))
        return (
          <label key={c.id} class="flex min-w-[160px] flex-1 flex-col gap-1">
            {label && <span class="text-xs font-medium text-foreground">{label}</span>}
            <input
              type={asStr(p.inputType, 'text') as any}
              value={val}
              placeholder={asStr(p.placeholder)}
              readOnly={!path}
              onInput={(e) => updateValue(path, (e.target as HTMLInputElement).value)}
              class="h-8 w-full rounded-md border bg-background px-2.5 text-xs outline-none focus:ring-2 focus:ring-ring"
            />
          </label>
        )
      }
      case 'TextArea': {
        const label = asStr(p.label)
        const path = bindingPath(p.value)
        const val = asStr(resolveBinding(p.value, data))
        return (
          <label key={c.id} class="flex w-full flex-col gap-1">
            {label && <span class="text-xs font-medium text-foreground">{label}</span>}
            <textarea
              rows={Math.max(2, asNum(p.rows, 3))}
              value={val}
              placeholder={asStr(p.placeholder)}
              readOnly={!path}
              onInput={(e) => updateValue(path, (e.target as HTMLTextAreaElement).value)}
              class="w-full resize-y rounded-md border bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring"
            />
          </label>
        )
      }
      case 'Select': {
        const label = asStr(p.label)
        const path = bindingPath(p.value)
        const val = asStr(resolveBinding(p.value, data))
        const opts = Array.isArray(p.options) ? p.options : []
        return (
          <label key={c.id} class="flex min-w-[160px] flex-1 flex-col gap-1">
            {label && <span class="text-xs font-medium text-foreground">{label}</span>}
            <select
              value={val}
              onChange={(e) => updateValue(path, (e.target as HTMLSelectElement).value)}
              class="h-8 w-full rounded-md border bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
            >
              {opts.map((o: any, i: number) => {
                const ov = typeof o === 'object' && o !== null ? asStr(o.value ?? o.label) : asStr(o)
                const ol = typeof o === 'object' && o !== null ? asStr(o.label ?? o.value) : asStr(o)
                return (
                  <option key={`${ov}_${i}`} value={ov}>
                    {ol}
                  </option>
                )
              })}
            </select>
          </label>
        )
      }
      case 'Checkbox': {
        const label = asStr(p.label ?? p.text)
        const path = bindingPath(p.checked ?? p.value)
        const checked = asBool(resolveBinding(p.checked ?? p.value, data))
        return (
          <label key={c.id} class="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => updateValue(path, (e.target as HTMLInputElement).checked)}
              class="size-3.5 rounded accent-primary"
            />
            <span>{label}</span>
          </label>
        )
      }
      case 'Switch': {
        const label = asStr(p.label ?? p.text)
        const path = bindingPath(p.checked ?? p.value)
        const checked = asBool(resolveBinding(p.checked ?? p.value, data))
        return (
          <label key={c.id} class="inline-flex cursor-pointer items-center gap-2.5 text-xs text-foreground">
            <button
              type="button"
              role="switch"
              aria-checked={checked}
              onClick={() => updateValue(path, !checked)}
              class={cn('relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors', checked ? 'bg-primary' : 'bg-muted-foreground/30')}
            >
              <span class={cn('inline-block size-3.5 transform rounded-full bg-white shadow transition-transform', checked ? 'translate-x-4.5' : 'translate-x-1')} />
            </button>
            <span>{label}</span>
          </label>
        )
      }
      case 'Tabs': {
        const labels: string[] = Array.isArray(p.tabs) ? p.tabs.map((t: any) => asStr(t)) : (c.children ?? []).map((id, i) => `Tab ${i + 1}`)
        const activeIdx = tabState[c.id] ?? 0
        const childId = c.children?.[activeIdx]
        return (
          <div key={c.id} class="w-full">
            <div class="mb-3 flex gap-1 border-b">
              {labels.map((lbl, i) => (
                <button
                  key={`${lbl}_${i}`}
                  type="button"
                  onClick={() => setTabState((prev) => ({ ...prev, [c.id]: i }))}
                  class={cn('cursor-pointer border-b-2 px-3 py-1.5 text-xs font-medium transition-colors', i === activeIdx ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
                >
                  {lbl}
                </button>
              ))}
            </div>
            {childId ? renderNode(childId, depth + 1) : null}
          </div>
        )
      }
      case 'Stat': {
        const label = asStr(resolveBinding(p.label, data))
        const value = asStr(resolveBinding(p.value, data))
        const delta = asStr(resolveBinding(p.delta ?? p.change, data))
        const positive = delta.startsWith('+')
        const negative = delta.startsWith('-')
        return (
          <div key={c.id} class="min-w-0 rounded-lg border bg-card p-3.5">
            {label && <div class="text-[11px] font-medium text-muted-foreground">{label}</div>}
            <div class="mt-1 flex items-baseline gap-2">
              <div class="truncate text-xl font-bold tracking-tight text-foreground">{value}</div>
              {delta && <span class={cn('text-[11px] font-medium', positive ? 'text-success' : negative ? 'text-danger' : 'text-muted-foreground')}>{delta}</span>}
            </div>
          </div>
        )
      }
      case 'Progress': {
        const label = asStr(resolveBinding(p.label, data))
        const max = Math.max(1, asNum(p.max, 100))
        const val = Math.min(max, Math.max(0, asNum(resolveBinding(p.value, data), 0)))
        const pct = Math.round((val / max) * 100)
        return (
          <div key={c.id} class="w-full space-y-1">
            {(label || p.showValue !== false) && (
              <div class="flex items-center justify-between text-xs">
                <span class="text-foreground">{label}</span>
                <span class="font-mono text-[11px] text-muted-foreground">{pct}%</span>
              </div>
            )}
            <div class="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div class="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )
      }
      case 'Alert': {
        const title = asStr(resolveBinding(p.title, data))
        const text = asStr(resolveBinding(p.text ?? p.message, data))
        const v = asStr(p.variant, 'info')
        const Icon = v === 'success' ? CheckCircle2 : v === 'warning' ? AlertTriangle : v === 'danger' ? AlertCircle : Info
        const cls =
          v === 'success'
            ? 'border-success/30 bg-success/10 text-success'
            : v === 'warning'
              ? 'border-warning/30 bg-warning/10 text-warning'
              : v === 'danger'
                ? 'border-danger/30 bg-danger/10 text-danger'
                : 'border-primary/30 bg-primary/10 text-primary'
        return (
          <div key={c.id} class={cn('flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs', cls)}>
            <Icon size={14} class="mt-0.5 shrink-0" />
            <div class="min-w-0 flex-1 text-foreground">
              {title && <div class="font-semibold">{title}</div>}
              {text && <div class={cn('text-muted-foreground', title && 'mt-0.5')}>{text}</div>}
            </div>
          </div>
        )
      }
      case 'List': {
        const raw = resolveBinding(p.items, data)
        const items = Array.isArray(raw) ? raw : []
        return (
          <ul key={c.id} class="m-0 divide-y rounded-lg border bg-card p-0 list-none">
            {items.map((item: any, i: number) => (
              <li key={i} class="px-3 py-2 text-xs text-foreground">
                {typeof item === 'object' && item !== null ? (
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-medium">{asStr(item.title ?? item.label ?? item.name)}</span>
                    {item.meta && <span class="text-muted-foreground">{asStr(item.meta)}</span>}
                  </div>
                ) : (
                  asStr(item)
                )}
              </li>
            ))}
          </ul>
        )
      }
      case 'Table': {
        const rawCols = Array.isArray(p.columns) ? p.columns : []
        const rawRows = resolveBinding(p.rows, data)
        const rows = Array.isArray(rawRows) ? rawRows : []
        return (
          <div key={c.id} class="overflow-x-auto rounded-lg border bg-card">
            <table class="w-full border-collapse text-left text-xs">
              {rawCols.length > 0 && (
                <thead class="border-b bg-muted/50 text-[11px] font-medium text-muted-foreground">
                  <tr>
                    {rawCols.map((col: any, i: number) => (
                      <th key={i} class="px-3 py-2 font-medium">
                        {typeof col === 'object' && col !== null ? asStr(col.label ?? col.key) : asStr(col)}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody class="divide-y">
                {rows.map((row: any, rIdx: number) => (
                  <tr key={rIdx} class="hover:bg-muted/30">
                    {Array.isArray(row)
                      ? row.map((cell: any, cIdx: number) => (
                          <td key={cIdx} class="px-3 py-2 text-foreground">
                            {asStr(cell)}
                          </td>
                        ))
                      : rawCols.map((col: any, cIdx: number) => {
                          const key = typeof col === 'object' && col !== null ? asStr(col.key ?? col.label) : asStr(col)
                          return (
                            <td key={cIdx} class="px-3 py-2 text-foreground">
                              {asStr(row?.[key])}
                            </td>
                          )
                        })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      case 'Avatar': {
        const name = asStr(resolveBinding(p.name ?? p.label, data), '?')
        const initials = name
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((s) => s[0]?.toUpperCase())
          .join('')
        return (
          <div key={c.id} class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary" title={name}>
            {initials || '?'}
          </div>
        )
      }
      case 'Image': {
        const src = asStr(resolveBinding(p.src, data))
        const alt = asStr(p.alt ?? p.label, 'Image')
        const safe = src.startsWith('data:image/') || src.startsWith('blob:')
        if (!safe) {
          return (
            <div key={c.id} class="flex h-28 items-center justify-center rounded-lg border border-dashed bg-muted/40 text-xs text-muted-foreground">
              {alt}
            </div>
          )
        }
        return <img key={c.id} src={src} alt={alt} class="max-h-64 w-full rounded-lg border object-cover" />
      }
      default:
        return null
    }
  }

  return (
    <div contentEditable={false} class={cn(inline && 'my-2 overflow-hidden rounded-lg border bg-background p-4', className)}>
      {renderNode(parsed.surface.root)}
      {lastAction && !onAction && (
        <div class="mt-3 flex items-center justify-between rounded-md border bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <span>Action triggered: <span class="font-mono text-foreground">{lastAction}</span></span>
          <button type="button" class="cursor-pointer text-[11px] underline" onClick={() => setLastAction(null)}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}
