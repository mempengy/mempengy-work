import { useEffect, useState } from 'react';
import { settings, threadById } from '@/state';
import { api } from '@/api';
import { copy } from '@mempengy/themes/active';
import { formatModelRef, modelLabel } from '@mempengy/shared/model-ref';
import type { UsageReport } from '@mempengy/shared/ipc';
import { ORCHESTRATOR_ROLES, type Orchestrator } from '@mempengy/shared/ipc/settings';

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
  const isOrchestrated = orchestrator?.isOn && threadById(threadId)?.mode === 'code';
  if (!models.length) {
    return null;
  }

  return (
    <div className="border-t px-4 py-3 text-xs">
      <div className="mb-1.5 font-medium">{copy.chat.context.spent}</div>
      {models.map((row) => {
        const ref = formatModelRef({ provider: row.provider, id: row.model });
        const role = isOrchestrated ? roleOf(orchestrator, ref) : undefined;

        return (
          <div key={ref} className="flex items-baseline gap-2 py-0.5 text-muted-foreground">
            {role && <span className="shrink-0 text-foreground">{role}</span>}
            <span className="min-w-0 flex-1 truncate">{modelLabel(settings.value?.models ?? [], ref)}</span>
            <span className="shrink-0 tabular-nums">{short(row.input + row.cached + row.output)}</span>
          </div>
        );
      })}
    </div>
  );
}
