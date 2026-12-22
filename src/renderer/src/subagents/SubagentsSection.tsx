import { Loader2, TriangleAlert, Check } from 'lucide-preact';
import { activeId } from '@/state';
import { openTab, layoutOf } from '@/tabs';
import { setPane } from '@/layout';
import { cn } from '@/lib/utils';
import { delegationsOf, isActive, type Delegation } from '@/background';
import { copy } from '../../../themes/active';

const kind = (type: unknown) => (typeof type === 'string' && type && type !== 'general-purpose' ? type : 'subagent');

function DelegationIcon({ state }: { state: Delegation['state'] }) {
  if (state === 'running') {
    return <Loader2 size={12} class="shrink-0 animate-spin text-primary" />;
  }

  if (state === 'waiting') {
    return <span class="ring-attn size-2 shrink-0 rounded-full bg-warning" />;
  }

  return state === 'error' ? <TriangleAlert size={12} class="shrink-0 text-destructive" /> : <Check size={12} class="shrink-0 text-success" />;
}

function statusTone(delegation: Delegation): string {
  if (delegation.state === 'waiting') {
    return 'text-warning';
  }

  if (delegation.state === 'error') {
    return 'text-destructive';
  }

  return isActive(delegation) ? 'text-primary' : 'text-muted-foreground';
}

function statusLabel(delegation: Delegation): string {
  if (delegation.state === 'waiting') {
    return copy.chat.approval.needsOk;
  }

  if (delegation.state === 'error') {
    return copy.common.failed;
  }

  return isActive(delegation) ? copy.common.working : copy.common.done;
}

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
      {list.map((delegation) => {
        const on = layoutOf(id).active === `trace:${delegation.callId}`;
        const task = String(delegation.args.description ?? '').trim();

        return (
          <button
            key={delegation.callId}
            class={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent', on && 'bg-accent')}
            title={task || undefined}
            onClick={() => {
              openTab(id, { kind: 'trace', id: delegation.callId });
              setPane(id, true);
            }}
          >
            <DelegationIcon state={delegation.state} />
            <span class="min-w-0 flex-1">
              <span class="block truncate">{kind(delegation.args.subagent_type)}</span>
              {task && <span class="block truncate text-[11px] text-muted-foreground">{task}</span>}
            </span>
            <span class={cn('shrink-0 text-[11px]', statusTone(delegation))}>{statusLabel(delegation)}</span>
          </button>
        );
      })}
    </div>
  );
}
