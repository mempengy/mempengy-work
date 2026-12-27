import { AlertCircle, CheckCircle2, Info, AlertTriangle } from 'lucide-preact';
import { resolveBinding } from '@mempengy/shared/features/a2ui/common/surface';
import { cn } from '@mempengy/feature-api/renderer';

import { copy as a2uiCopy } from '@mempengy/shared/features/a2ui/copy';
import { asStr, asNum, isRecord, type NodeContext } from './context';

function deltaClass(isPositive: boolean, isNegative: boolean): string {
  if (isPositive) {
    return 'text-success';
  }

  return isNegative ? 'text-danger' : 'text-muted-foreground';
}

function alertStyle(variant: string) {
  switch (variant) {
    case 'success':
      return { Icon: CheckCircle2, className: 'border-success/30 bg-success/10 text-success' };
    case 'warning':
      return { Icon: AlertTriangle, className: 'border-warning/30 bg-warning/10 text-warning' };
    case 'danger':
      return { Icon: AlertCircle, className: 'border-danger/30 bg-danger/10 text-danger' };
    default:
      return { Icon: Info, className: 'border-primary/30 bg-primary/10 text-primary' };
  }
}

export function renderStat({ component, props, surfaceData }: NodeContext) {
  const label = asStr(resolveBinding(props.label, surfaceData));
  const value = asStr(resolveBinding(props.value, surfaceData));
  const delta = asStr(resolveBinding(props.delta ?? props.change, surfaceData));
  const positive = delta.startsWith('+');
  const negative = delta.startsWith('-');

  return (
    <div key={component.id} class="min-w-0 rounded-lg border bg-card p-3.5">
      {label && <div class="text-[11px] font-medium text-muted-foreground">{label}</div>}
      <div class="mt-1 flex items-baseline gap-2">
        <div class="truncate text-xl font-bold tracking-tight text-foreground">{value}</div>
        {delta && <span class={cn('text-[11px] font-medium', deltaClass(positive, negative))}>{delta}</span>}
      </div>
    </div>
  );
}

export function renderProgress({ component, props, surfaceData }: NodeContext) {
  const label = asStr(resolveBinding(props.label, surfaceData));
  const max = Math.max(1, asNum(props.max, 100));
  const progressValue = Math.min(max, Math.max(0, asNum(resolveBinding(props.value, surfaceData), 0)));
  const pct = Math.round((progressValue / max) * 100);

  return (
    <div key={component.id} class="w-full space-y-1">
      {(label || props.showValue !== false) && (
        <div class="flex items-center justify-between text-xs">
          <span class="text-foreground">{label}</span>
          <span class="font-mono text-[11px] text-muted-foreground">{pct}%</span>
        </div>
      )}
      <div class="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div class="h-full rounded-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function renderAlert({ component, props, surfaceData }: NodeContext) {
  const title = asStr(resolveBinding(props.title, surfaceData));
  const text = asStr(resolveBinding(props.text ?? props.message, surfaceData));
  const variant = asStr(props.variant, 'info');
  const { Icon, className: cls } = alertStyle(variant);

  return (
    <div key={component.id} class={cn('flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs', cls)}>
      <Icon size={14} class="mt-0.5 shrink-0" />
      <div class="min-w-0 flex-1 text-foreground">
        {title && <div class="font-semibold">{title}</div>}
        {text && <div class={cn('text-muted-foreground', title && 'mt-0.5')}>{text}</div>}
      </div>
    </div>
  );
}

export function renderList({ component, props, surfaceData }: NodeContext) {
  const raw = resolveBinding(props.items, surfaceData);
  const items = Array.isArray(raw) ? raw : [];

  return (
    <ul key={component.id} class="m-0 divide-y rounded-lg border bg-card p-0 list-none">
      {items.map((item: unknown, i: number) => (
        <li key={i} class="px-3 py-2 text-xs text-foreground">
          {isRecord(item) ? (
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
  );
}

export function renderTable({ component, props, surfaceData }: NodeContext) {
  const rawCols = Array.isArray(props.columns) ? props.columns : [];
  const rawRows = resolveBinding(props.rows, surfaceData);
  const rows = Array.isArray(rawRows) ? rawRows : [];

  return (
    <div key={component.id} class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full border-collapse text-left text-xs">
        {rawCols.length > 0 && (
          <thead class="border-b bg-muted/50 text-[11px] font-medium text-muted-foreground">
            <tr>
              {rawCols.map((col: unknown, i: number) => (
                <th key={i} class="px-3 py-2 font-medium">
                  {isRecord(col) ? asStr(col.label ?? col.key) : asStr(col)}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody class="divide-y">
          {rows.map((row: unknown, rIdx: number) => (
            <tr key={rIdx} class="hover:bg-muted/30">
              {Array.isArray(row)
                ? row.map((cell: unknown, cIdx: number) => (
                    <td key={cIdx} class="px-3 py-2 text-foreground">
                      {asStr(cell)}
                    </td>
                  ))
                : rawCols.map((col: unknown, cIdx: number) => {
                    const key = isRecord(col) ? asStr(col.key ?? col.label) : asStr(col);

                    return (
                      <td key={cIdx} class="px-3 py-2 text-foreground">
                        {asStr(isRecord(row) ? row[key] : undefined)}
                      </td>
                    );
                  })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function renderAvatar({ component, props, surfaceData }: NodeContext) {
  const name = asStr(resolveBinding(props.name ?? props.label, surfaceData), '?');
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');

  return (
    <div
      key={component.id}
      class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary"
      title={name}
    >
      {initials || '?'}
    </div>
  );
}

export function renderImage({ component, props, surfaceData }: NodeContext) {
  const src = asStr(resolveBinding(props.src, surfaceData));
  const alt = asStr(props.alt ?? props.label, a2uiCopy.visual.image);
  const safe = src.startsWith('data:image/') || src.startsWith('blob:');
  if (!safe) {
    return (
      <div key={component.id} class="flex h-28 items-center justify-center rounded-lg border border-dashed bg-muted/40 text-xs text-muted-foreground">
        {alt}
      </div>
    );
  }

  return <img key={component.id} src={src} alt={alt} class="max-h-64 w-full rounded-lg border object-cover" />;
}
