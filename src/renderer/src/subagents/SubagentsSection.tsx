import { Loader2, TriangleAlert, Users } from 'lucide-preact';
import { Check } from 'lucide-preact';
import { activeId } from '@/state';
import { openTab, layoutOf } from '@/tabs';
import { setPane } from '@/layout';
import { cn } from '@/lib/utils';
import { delegationsOf, isActive } from '@/background';
import { copy } from '../../../themes/active';

const kind = (type: unknown) => (typeof type === 'string' && type && type !== 'general-purpose' ? type : 'subagent');

/** The sub-agents the chat delegated work to, with what each was asked. Clicking one opens its trace beside the chat. */
export function SubagentsSection() {
  const id = activeId.value;
  const list = delegationsOf(id);
  if (!id || !list.length) {
    return null;
  }

  return (
    <div class="mb-3">
      <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{copy.pane.subagents.title}</div>
      {list.map((d) => {
        const on = layoutOf(id).active === `trace:${d.callId}`;
        const task = String(d.args.description ?? '').trim();

        return (
          <button
            key={d.callId}
            class={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent', on && 'bg-accent')}
            title={task || undefined}
            onClick={() => {
              openTab(id, { kind: 'trace', id: d.callId });
              setPane(id, true);
            }}
          >
            {d.state === 'running' ? (
              <Loader2 size={12} class="shrink-0 animate-spin text-primary" />
            ) : d.state === 'waiting' ? (
              <span class="ring-attn size-2 shrink-0 rounded-full bg-warning" />
            ) : d.state === 'error' ? (
              <TriangleAlert size={12} class="shrink-0 text-destructive" />
            ) : (
              <Check size={12} class="shrink-0 text-success" />
            )}
            <span class="min-w-0 flex-1">
              <span class="block truncate">{kind(d.args.subagent_type)}</span>
              {task && <span class="block truncate text-[11px] text-muted-foreground">{task}</span>}
            </span>
            <span
              class={cn(
                'shrink-0 text-[11px]',
                d.state === 'waiting' ? 'text-warning' : d.state === 'error' ? 'text-destructive' : isActive(d) ? 'text-primary' : 'text-muted-foreground'
              )}
            >
              {d.state === 'waiting'
                ? copy.chat.approval.needsOk
                : d.state === 'error'
                  ? copy.common.failed
                  : isActive(d)
                    ? copy.common.working
                    : copy.common.done}
            </span>
          </button>
        );
      })}
    </div>
  );
}
