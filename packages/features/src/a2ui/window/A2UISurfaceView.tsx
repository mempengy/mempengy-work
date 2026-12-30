import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { parseA2UI, setAtPath, type A2UIComponent, type A2UISurface } from '@mempengy/shared/features/a2ui/common/surface';
import { cn } from '@mempengy/feature-api/renderer';
import { copy, errorMessage } from '@mempengy/shared/feature-api/shared';
import { copy as a2uiCopy } from '@mempengy/shared/features/a2ui/copy';
import { asStr } from './surface/context';
import { renderByType } from './surface/render';

interface Props {
  /** Raw JSON string (from a chat `a2ui_show` event). */
  code: string;
  /** Optional handler invoked when an interactive component with an `action` fires. */
  onAction?: (action: string, component: A2UIComponent, surfaceData: Record<string, unknown>) => void;
  /** Compact framing when embedded inline inside a doc or chat message. */
  inline?: boolean;
  className?: string;
}

function SurfaceError({ code, error, className }: { code: string; error: string | null; className?: string }) {
  return (
    <div className={cn('my-2 overflow-hidden rounded-lg border border-danger/40 bg-danger/5', className)}>
      <div className="flex items-center gap-1.5 border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[11px] font-medium text-danger">
        <AlertCircle size={12} />
        {a2uiCopy.visual.failed}
      </div>
      <div className="px-3 py-2 text-xs text-danger">{error}</div>
      <pre className="m-0 max-h-48 overflow-auto border-t border-danger/20 bg-muted/40 p-2.5 text-[11px] text-muted-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Shown when nothing handles the surface's actions, so a click still answers. */
function ActionNotice({ action, onDismiss }: { action: string; onDismiss: () => void }) {
  return (
    <div className="mt-3 flex items-center justify-between rounded-md border bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
      <span>
        {a2uiCopy.visual.actionTriggered}
        <span className="font-mono text-foreground">{action}</span>
      </span>
      <button type="button" className="cursor-pointer text-[11px] underline" onClick={onDismiss}>
        {copy.common.dismiss}
      </button>
    </div>
  );
}

/**
 * Declarative React renderer for A2UI surfaces.
 * Renders only allowlisted catalog components styled with Mempengy's Tailwind theme tokens — no raw HTML or JS execution.
 */
export function A2UISurfaceView({ code, onAction, inline, className }: Props) {
  const parsed = useMemo<{ surface: A2UISurface | null; error: string | null }>(() => {
    try {
      return { surface: parseA2UI(code), error: null };
    } catch (e) {
      return { surface: null, error: errorMessage(e) };
    }
  }, [code]);

  const [surfaceData, setSurfaceData] = useState<Record<string, unknown>>(() => parsed.surface?.data ?? {});
  const [tabState, setTabState] = useState<Record<string, number>>({});
  const [lastAction, setLastAction] = useState<string | null>(null);

  const byId = useMemo(() => new Map((parsed.surface?.components ?? []).map((component) => [component.id, component])), [parsed.surface]);

  useEffect(() => {
    setSurfaceData(parsed.surface?.data ?? {});
    setTabState({});
    setLastAction(null);
  }, [parsed.surface]);

  if (parsed.error || !parsed.surface) {
    return <SurfaceError code={code} error={parsed.error} className={className} />;
  }

  const updateValue = (path: string | null, nextVal: unknown) => {
    if (!path) {
      return;
    }

    setSurfaceData((prev) => setAtPath(prev, path, nextVal));
  };

  const trigger = (component: A2UIComponent) => {
    const name = component.action || asStr(component.props?.action);
    if (!name) {
      return;
    }

    if (onAction) {
      onAction(name, component, surfaceData);
    } else {
      setLastAction(name);
    }
  };

  const renderNode = (id: string, depth = 0): ReactNode => {
    if (depth > 20) {
      return null;
    }

    const component = byId.get(id);
    if (!component) {
      return null;
    }

    const props = component.props ?? {};
    const children = (component.children ?? []).map((ch) => renderNode(ch, depth + 1));

    return renderByType({ component, props, children, depth, surfaceData, tabState, setTabState, updateValue, trigger, renderNode });
  };

  const cardTitle = asStr(parsed.surface.title).trim();

  return (
    <div contentEditable={false} className={cn(inline && 'my-2 overflow-hidden rounded-lg border bg-background p-4', className)}>
      {cardTitle && (
        <div className="mb-3 flex items-center gap-1.5 border-b pb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{cardTitle}</div>
      )}
      {renderNode(parsed.surface.root)}
      {lastAction && !onAction && <ActionNotice action={lastAction} onDismiss={() => setLastAction(null)} />}
    </div>
  );
}
