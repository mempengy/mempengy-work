import { resolveBinding } from '@mempengy/shared/features/a2ui/common/surface';
import { cn } from '@mempengy/feature-api/renderer';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Separator } from '@mempengy/ui/components/ui/separator';

import { copy as a2uiCopy } from '@mempengy/shared/features/a2ui/copy';
import { asStr, asNum, type NodeContext } from './context';

function gapClass(gap: unknown): string {
  if (gap === 'sm') {
    return 'gap-2';
  }

  return gap === 'lg' ? 'gap-5' : 'gap-3';
}

function alignClass(align: unknown): string {
  switch (align) {
    case 'center':
      return 'items-center';
    case 'end':
      return 'items-end';
    case 'stretch':
      return 'items-stretch';
    default:
      return 'items-start';
  }
}

function justifyClass(justify: unknown): string {
  switch (justify) {
    case 'between':
      return 'justify-between';
    case 'center':
      return 'justify-center';
    case 'end':
      return 'justify-end';
    default:
      return 'justify-start';
  }
}

function gridColumnsClass(columns: number): string {
  switch (columns) {
    case 1:
      return 'grid-cols-1';
    case 2:
      return 'grid-cols-1 sm:grid-cols-2';
    case 3:
      return 'grid-cols-1 sm:grid-cols-3';
    default:
      return 'grid-cols-2 sm:grid-cols-4';
  }
}

function headingClass(level: number): string {
  switch (level) {
    case 1:
      return 'text-xl font-bold tracking-tight';
    case 2:
      return 'text-base font-semibold tracking-tight';
    case 3:
      return 'text-sm font-semibold';
    default:
      return 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
  }
}

function spacerClass(size: unknown): string {
  if (size === 'lg') {
    return 'h-6';
  }

  return size === 'sm' ? 'h-2' : 'h-4';
}

export function renderColumn({ component, props, children }: NodeContext) {
  const gap = gapClass(props.gap);

  return (
    <div key={component.id} className={cn('flex flex-col', gap)}>
      {children}
    </div>
  );
}

export function renderRow({ component, props, children }: NodeContext) {
  const gap = gapClass(props.gap);
  const align = alignClass(props.align);
  const justify = justifyClass(props.justify);

  return (
    <div key={component.id} className={cn('flex flex-wrap', gap, align, justify)}>
      {children}
    </div>
  );
}

export function renderGrid({ component, props, children }: NodeContext) {
  const cols = Math.min(4, Math.max(1, asNum(props.columns, 2)));
  const colsCls = gridColumnsClass(cols);
  const gap = gapClass(props.gap);

  return (
    <div key={component.id} className={cn('grid', colsCls, gap)}>
      {children}
    </div>
  );
}

export function renderCard({ component, props, children, surfaceData }: NodeContext) {
  const title = asStr(resolveBinding(props.title, surfaceData));
  const subtitle = asStr(resolveBinding(props.subtitle ?? props.description, surfaceData));

  return (
    <div key={component.id} className="min-w-0 rounded-lg border bg-card p-4 text-card-foreground shadow-sm">
      {(title || subtitle) && (
        <div className="mb-3">
          {title && <div className="text-sm font-semibold leading-snug">{title}</div>}
          {subtitle && <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>}
        </div>
      )}
      <div className="flex flex-col gap-3">{children}</div>
    </div>
  );
}

export function renderHeading({ component, props, surfaceData }: NodeContext) {
  const text = asStr(resolveBinding(props.text ?? props.label, surfaceData));
  const level = Math.min(4, Math.max(1, asNum(props.level, 2)));
  const cls = headingClass(level);

  return (
    <div key={component.id} className={cls}>
      {text}
    </div>
  );
}

export function renderText({ component, props, surfaceData }: NodeContext) {
  const text = asStr(resolveBinding(props.text ?? props.value, surfaceData));
  const muted = props.variant === 'muted' || props.muted === true;
  const small = props.size === 'sm' || props.variant === 'caption';

  return (
    <p key={component.id} className={cn('m-0 leading-relaxed', small ? 'text-xs' : 'text-sm', muted ? 'text-muted-foreground' : 'text-foreground')}>
      {text}
    </p>
  );
}

export function renderBadge({ component, props, surfaceData }: NodeContext) {
  const text = asStr(resolveBinding(props.text ?? props.label, surfaceData));
  const variantProp = asStr(props.variant, 'default');
  const variant = (['success', 'warning', 'danger', 'primary'] as const).find((known) => known === variantProp) ?? 'muted';

  return (
    <Badge key={component.id} variant={variant} shape="pill" className="border border-current/30">
      {text}
    </Badge>
  );
}

export function renderDivider({ component }: NodeContext) {
  return <Separator key={component.id} className="my-1" />;
}

export function renderSpacer({ component, props }: NodeContext) {
  return <div key={component.id} className={spacerClass(props.size)} />;
}

export function renderTabs({ component, props, tabState, setTabState, depth, renderNode }: NodeContext) {
  const labels: string[] = Array.isArray(props.tabs)
    ? props.tabs.map((tab: unknown) => asStr(tab))
    : (component.children ?? []).map((id, i) => a2uiCopy.visual.tab(i + 1));
  const activeIdx = tabState[component.id] ?? 0;
  const childId = component.children?.[activeIdx];

  return (
    <div key={component.id} className="w-full">
      <div className="mb-3 flex gap-1 border-b">
        {labels.map((lbl, i) => (
          <button
            key={`${lbl}_${i}`}
            type="button"
            onClick={() => setTabState((prev) => ({ ...prev, [component.id]: i }))}
            className={cn(
              'cursor-pointer border-b-2 px-3 py-1.5 text-xs font-medium transition-colors',
              i === activeIdx ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            {lbl}
          </button>
        ))}
      </div>
      {childId ? renderNode(childId, depth + 1) : null}
    </div>
  );
}
