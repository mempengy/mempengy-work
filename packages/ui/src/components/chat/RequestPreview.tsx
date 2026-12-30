import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { base, toolInput } from './tool-words';
import { isShellTool } from '@/tool-kinds';
import { copy } from '@mempengy/themes/active';

const BOILERPLATE_DESC = /^Tool execution requires approval\b/i;

export function customDescription(desc?: string): string | undefined {
  const trimmed = desc?.trim();

  return trimmed && !BOILERPLATE_DESC.test(trimmed) ? trimmed : undefined;
}

function shellMetaChips(args: Record<string, unknown>): string[] {
  const chips: string[] = [];
  if (typeof args.timeout_sec === 'number' && Number.isFinite(args.timeout_sec) && args.timeout_sec > 0) {
    chips.push(copy.chat.approval.timeout(args.timeout_sec));
  }

  return chips;
}

function summarizeCommand(text: string): string | null {
  const match = text.match(/cat\s+>>?\s*([^\s;&|'"]+)\s*<<-?\s*['"]?[A-Za-z_]\w*['"]?/);
  if (!match) {
    return null;
  }

  const lines = text.split('\n').length;

  return copy.chat.approval.writes(base(match[1]), lines);
}

/** Whether the collapsed preview is cut off. */
function useOverflow(input: string | null | undefined, isExpanded: boolean) {
  const [overflows, setOverflows] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (isExpanded) {
      return;
    }

    const el = preRef.current;
    if (!el) {
      return;
    }

    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 2);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);

    return () => ro.disconnect();
  }, [input, isExpanded]);

  return { preRef, overflows };
}

/** The line count, and for a command what it writes and how it is limited. */
function describeInput(name: string, args: Record<string, unknown>, input: string | null | undefined) {
  const isShell = isShellTool(name);
  const lines = input ? input.split('\n').length : 0;
  const summary = isShell && input ? summarizeCommand(input) : null;
  const chips = isShell ? shellMetaChips(args) : [];

  return { lines, summary, chips };
}

export function RequestPreview({ name, args }: { name: string; args: Record<string, unknown> }) {
  const input = toolInput(name, args);
  const [expanded, setExpanded] = useState(false);
  const { preRef, overflows } = useOverflow(input, expanded);
  const { lines, summary, chips } = describeInput(name, args, input);

  if (!input) {
    return null;
  }

  const showToggle = expanded || overflows;

  return (
    <div className="mt-2">
      {(summary || chips.length > 0) && (
        <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {summary && <span>{summary}</span>}
          {chips.map((chip) => (
            <span key={chip} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
              {chip}
            </span>
          ))}
        </div>
      )}
      <div className="relative overflow-hidden rounded-md border border-border/70 bg-muted/50">
        <pre ref={preRef} className={cn('select-text overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-xs', !expanded && 'max-h-48')}>
          {input}
        </pre>
        {!expanded && overflows && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-muted/95 to-transparent" />}
      </div>
      {showToggle && (
        <button
          type="button"
          className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => setExpanded((isExpanded) => !isExpanded)}
        >
          <ChevronDown size={12} className={cn('transition-transform', expanded && 'rotate-180')} />
          {expanded ? copy.chat.approval.showLess : copy.chat.approval.showAll(lines)}
        </button>
      )}
    </div>
  );
}
