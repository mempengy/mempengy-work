import { BUDGET_CHOICES, DEPTH_LIMIT_CHOICES, HATCH_LIMIT_CHOICES, THREAD_LIMIT_CHOICES, UNLIMITED_BUDGET } from '@mempengy/shared/features/huddle/common/hats';
import { cn, tokens, useSettingsScope } from '@mempengy/feature-api/renderer';
import { PARALLEL_AGENTS_RANGE } from '@mempengy/shared/feature-api/shared';
import { huddleSettingsNow, updateHuddleSettings } from '../settings';
import { Switch } from '@mempengy/ui/components/ui/switch';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';

/** The huddle's limits: what it may spend, how many agents work at once, and how long they may go on with each other. */
export function HuddleLimits() {
  const { placeId } = useSettingsScope();

  return (
    <div className="space-y-3">
      <HuddleBudget />
      <ParallelAgents />
      <NumberLimit
        title={huddleCopy.budget.thread}
        detail={huddleCopy.budget.threadDetail}
        current={huddleSettingsNow(placeId).threadLimit}
        choices={THREAD_LIMIT_CHOICES}
        onChoose={(threadLimit) => void updateHuddleSettings({ threadLimit }, placeId)}
      />
      <NumberLimit
        title={huddleCopy.budget.depth}
        detail={huddleCopy.budget.depthDetail}
        current={huddleSettingsNow(placeId).depthLimit}
        choices={DEPTH_LIMIT_CHOICES}
        onChoose={(depthLimit) => void updateHuddleSettings({ depthLimit }, placeId)}
      />
      <HatchExperts />
    </div>
  );
}

/** How many tokens a huddle may use, counting every member, before it pauses and asks. */
function HuddleBudget() {
  const { placeId } = useSettingsScope();
  const { budget } = huddleSettingsNow(placeId);
  const choices = [...new Set([...BUDGET_CHOICES, ...(budget === UNLIMITED_BUDGET ? [] : [budget])])].sort((left, right) => left - right);

  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h4 className="text-[13px] font-medium">{huddleCopy.budget.title}</h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{huddleCopy.budget.detail}</p>
        </div>
        <div role="radiogroup" aria-label={huddleCopy.budget.label} className="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
          {choices.map((choice) => (
            <button
              key={choice}
              role="radio"
              aria-checked={budget === choice}
              className={cn(
                'h-7 min-w-11 rounded-md px-2.5 text-xs tabular-nums transition-[color,background-color,box-shadow]',
                budget === choice
                  ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              onClick={() => void updateHuddleSettings({ budget: choice }, placeId)}
            >
              {tokens(choice)}
            </button>
          ))}
          <button
            role="radio"
            aria-checked={budget === UNLIMITED_BUDGET}
            className={cn(
              'h-7 rounded-md px-2.5 text-xs transition-[color,background-color,box-shadow]',
              budget === UNLIMITED_BUDGET
                ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none'
                : 'text-muted-foreground hover:text-foreground'
            )}
            onClick={() => void updateHuddleSettings({ budget: UNLIMITED_BUDGET }, placeId)}
          >
            {huddleCopy.budget.unlimited}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The most agents that run at the same time; the rest wait their turn. */
function ParallelAgents() {
  const { settings, updateSettings } = useSettingsScope();
  const current = settings.value!.maxParallelAgents;
  const choices = Array.from({ length: PARALLEL_AGENTS_RANGE.max - PARALLEL_AGENTS_RANGE.min + 1 }, (_, i) => PARALLEL_AGENTS_RANGE.min + i);

  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h4 className="text-[13px] font-medium">{huddleCopy.budget.parallel}</h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{huddleCopy.budget.parallelDetail}</p>
        </div>
        <div role="radiogroup" aria-label={huddleCopy.budget.parallel} className="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
          {choices.map((choice) => (
            <button
              key={choice}
              role="radio"
              aria-checked={current === choice}
              className={cn(
                'h-7 min-w-7 rounded-md px-2 text-xs tabular-nums transition-[color,background-color,box-shadow]',
                current === choice
                  ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              onClick={() => void updateSettings({ maxParallelAgents: choice })}
            >
              {choice}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

interface NumberLimitProps {
  title: string;
  detail: string;
  current: number;
  choices: number[];
  onChoose: (choice: number) => void;
}

/** One limit picked from a few numbers. A saved number that is not among them is offered too. */
function NumberLimit({ title, detail, current, choices, onChoose }: NumberLimitProps) {
  const offered = [...new Set([...choices, current])].sort((left, right) => left - right);

  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h4 className="text-[13px] font-medium">{title}</h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{detail}</p>
        </div>
        <div role="radiogroup" aria-label={title} className="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
          {offered.map((choice) => (
            <button
              key={choice}
              role="radio"
              aria-checked={current === choice}
              className={cn(
                'h-7 min-w-7 rounded-md px-2 text-xs tabular-nums transition-[color,background-color,box-shadow]',
                current === choice
                  ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              onClick={() => onChoose(choice)}
            >
              {choice}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Whether the facilitator may define experts of its own for a chat, and how many. */
function HatchExperts() {
  const { placeId } = useSettingsScope();
  const current = huddleSettingsNow(placeId);
  const limit = current.hatchLimit;
  const choices = [...new Set([...HATCH_LIMIT_CHOICES, limit])].sort((left, right) => left - right);

  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h4 className="text-[13px] font-medium">{huddleCopy.budget.hatch}</h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{huddleCopy.budget.hatchDetail}</p>
        </div>
        <Switch on={current.canHatch} onChange={(canHatch) => void updateHuddleSettings({ canHatch }, placeId)} label={huddleCopy.budget.hatch} />
      </div>
      {current.canHatch && (
        <div className="mt-3 flex items-center gap-4 border-t pt-3">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{huddleCopy.budget.mostHatched}</p>
          <div role="radiogroup" aria-label={huddleCopy.budget.mostHatched} className="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
            {choices.map((choice) => (
              <button
                key={choice}
                role="radio"
                aria-checked={limit === choice}
                className={cn(
                  'h-7 min-w-7 rounded-md px-2 text-xs tabular-nums transition-[color,background-color,box-shadow]',
                  limit === choice
                    ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => void updateHuddleSettings({ hatchLimit: choice }, placeId)}
              >
                {choice}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
