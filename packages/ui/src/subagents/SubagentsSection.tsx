import { Loader2, Square, TriangleAlert, Check } from 'lucide-react';

import { TaskGroup, TaskListRow } from '@/components/rightpane/task-list-parts';
import { cn } from '@/lib/utils';
import { delegationsOf, isActive, type Delegation } from '@/background';
import { copy } from '@mempengy/themes/active';
import { usePaneThreadId } from '@/pane-context';

const kind = (type: unknown) => (typeof type === 'string' && type && type !== 'general-purpose' ? type : 'subagent');

function DelegationIcon({ state }: { state: Delegation['state'] }) {
  if (state === 'running') {
    return <Loader2 size={12} className="shrink-0 animate-spin text-primary" />;
  }

  if (state === 'waiting') {
    return <span className="ring-attn size-2 shrink-0 rounded-full bg-warning" />;
  }

  if (state === 'stopped') {
    return <Square size={11} className="shrink-0 text-muted-foreground" />;
  }

  return state === 'error' ? <TriangleAlert size={12} className="shrink-0 text-destructive" /> : <Check size={12} className="shrink-0 text-success" />;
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

  if (delegation.state === 'stopped') {
    return copy.common.stopped;
  }

  return isActive(delegation) ? copy.common.working : copy.common.done;
}

/** The sub-agents the chat delegated work to, with what each was asked. */
export function SubagentsSection({ selectedId, onSelect }: { selectedId: string | null; onSelect: (callId: string) => void }) {
  const list = delegationsOf(usePaneThreadId());
  if (!list.length) {
    return null;
  }

  return (
    <TaskGroup title={copy.pane.subagents.title}>
      {list.map((delegation) => {
        const task = String(delegation.args.description ?? '').trim();

        return (
          <TaskListRow
            key={delegation.callId}
            icon={<DelegationIcon state={delegation.state} />}
            name={task || kind(delegation.args.subagent_type)}
            title={`${kind(delegation.args.subagent_type)} · ${statusLabel(delegation)}`}
            detail={delegation.state === 'waiting' && <span className={cn('shrink-0 text-xs', statusTone(delegation))}>{statusLabel(delegation)}</span>}
            isSelected={selectedId === delegation.callId}
            onSelect={() => onSelect(delegation.callId)}
          />
        );
      })}
    </TaskGroup>
  );
}
