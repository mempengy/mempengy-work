import { useState } from 'react';
import { BUDGET_STEP_TOKENS } from '@mempengy/shared/features/huddle/common/hats';
import { ipcErrorMessage, notice, usePaneThreadId } from '@mempengy/feature-api/renderer';
import { isHuddleLive } from '../members';
import { huddleOf } from '../state';
import { formatBudget, formatUsedTokens } from '../token-labels';
import { huddleClient } from '../client';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';

/** A chat's huddle has used its budget and waits for the user. */
export function isBudgetCardShown(threadId: string | null) {
  const current = huddleOf(threadId);

  return isHuddleLive(threadId) && current?.status === 'paused' && current.budgetReached;
}

/** What to do about a used-up budget, asked where the agent's questions are. Each choice acts on one click; none is picked beforehand. */
export function BudgetCard() {
  const [isBusy, setIsBusy] = useState(false);
  const threadId = usePaneThreadId();
  const running = huddleOf(threadId);
  if (!threadId || !running) {
    return null;
  }

  const words = huddleCopy.budgetCard;
  const choices = [
    { label: words.addTokens(formatBudget(BUDGET_STEP_TOKENS)), detail: words.addTokensDetail, act: () => huddleClient.keepGoing(threadId) },
    { label: words.removeLimit, detail: words.removeLimitDetail, act: () => huddleClient.removeLimit(threadId) },
    { label: words.summarize, detail: words.summarizeDetail, act: () => huddleClient.end(threadId) }
  ];

  const choose = async (act: () => Promise<unknown>) => {
    setIsBusy(true);
    try {
      await act();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="enter mx-auto mb-2.5 max-w-3xl overflow-hidden rounded-2xl border bg-card shadow-composer" role="group" aria-label={words.title}>
      <div className="px-4 pb-3 pt-3.5">
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{words.header}</span>
        <p className="mt-1 text-[15px] font-semibold leading-snug tracking-[-0.015em] text-foreground">{words.title}</p>
        <p className="mt-1 text-xs tabular-nums text-muted-foreground">
          {words.used(formatUsedTokens(running.usedTokens), formatBudget(running.budgetTokens))}
        </p>
        <div className="-mx-1.5 mt-2.5 grid gap-0.5">
          {choices.map((choice) => (
            <button
              key={choice.label}
              type="button"
              className="rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted/55 disabled:opacity-50"
              disabled={isBusy}
              onClick={() => void choose(choice.act)}
            >
              <span className="block text-[13px] font-medium leading-snug text-foreground">{choice.label}</span>
              <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{choice.detail}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
