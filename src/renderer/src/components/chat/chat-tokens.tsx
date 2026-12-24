import { useEffect, useState } from 'preact/hooks';
import { settings, threads } from '@/state';
import { api } from '@/api';
import { copy } from '../../../../themes/active';
import { formatModelRef, modelLabel } from '../../../../shared/model-ref';
import type { UsageReport } from '../../../../shared/ipc';
import { ORCHESTRATOR_ROLES, type Orchestrator } from '../../../../shared/ipc/settings';

const short = (count: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(count);

/** The role a model has, when exactly one role uses it. A role with no model of its own runs on Design's. */
function roleOf(orchestrator: Orchestrator, model: string) {
  const roles = ORCHESTRATOR_ROLES.filter((role) => (orchestrator[role] || orchestrator.design) === model);

  return roles.length === 1 ? copy.chat.context.roles[roles[0]] : undefined;
}

/** What this chat has used, by model. It is read when the menu opens. */
export function ChatTokens({ threadId }: { threadId: string }) {
  const [models, setModels] = useState<UsageReport['models']>([]);
  useEffect(() => {
    void api.usage.chat(threadId).then(setModels);
  }, [threadId]);

  const orchestrator = settings.value?.orchestrator;
  const isOrchestrated = orchestrator?.isOn && threads.value.find((thread) => thread.id === threadId)?.mode === 'code';
  if (!models.length) {
    return null;
  }

  return (
    <div class="border-t px-4 py-3 text-xs">
      <div class="mb-1.5 font-medium">{copy.chat.context.spent}</div>
      {models.map((row) => {
        const ref = formatModelRef({ provider: row.provider, id: row.model });
        const role = isOrchestrated ? roleOf(orchestrator, ref) : undefined;

        return (
          <div key={ref} class="flex items-baseline gap-2 py-0.5 text-muted-foreground">
            {role && <span class="shrink-0 text-foreground">{role}</span>}
            <span class="min-w-0 flex-1 truncate">{modelLabel(settings.value?.models ?? [], ref)}</span>
            <span class="shrink-0 tabular-nums">{short(row.input + row.cached + row.output)}</span>
          </div>
        );
      })}
    </div>
  );
}
