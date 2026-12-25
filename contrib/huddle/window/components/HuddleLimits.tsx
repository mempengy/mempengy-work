import { BUDGET_CHOICES, DEPTH_LIMIT_CHOICES, HATCH_LIMIT_CHOICES, THREAD_LIMIT_CHOICES, UNLIMITED_BUDGET } from '../../common/hats';
import { settings, updateSettings } from '@/state';
import { PARALLEL_AGENTS_RANGE } from '../../../../src/shared/parallel-agents';
import { huddleSettingsNow, updateHuddleSettings } from '../settings';
import { cn } from '@/lib/utils';
import { tokens } from '../../../../src/renderer/src/components/settings/advanced';
import { Switch } from '../../../../src/renderer/src/components/ui/switch';
import { copy } from '../../../../src/themes/active';

/** The huddle's limits: what it may spend, how many agents work at once, and how long they may go on with each other. */
export function HuddleLimits() {
  return (
    <div class="space-y-3">
      <HuddleBudget />
      <ParallelAgents />
      <NumberLimit
        title={copy.huddle.budget.thread}
        detail={copy.huddle.budget.threadDetail}
        current={huddleSettingsNow().threadLimit}
        choices={THREAD_LIMIT_CHOICES}
        onChoose={(threadLimit) => void updateHuddleSettings({ threadLimit })}
      />
      <NumberLimit
        title={copy.huddle.budget.depth}
        detail={copy.huddle.budget.depthDetail}
        current={huddleSettingsNow().depthLimit}
        choices={DEPTH_LIMIT_CHOICES}
        onChoose={(depthLimit) => void updateHuddleSettings({ depthLimit })}
      />
      <HatchExperts />
    </div>
  );
}

/** How many tokens a huddle may use, counting every member, before it pauses and asks. */
function HuddleBudget() {
  const { budget } = huddleSettingsNow();
  const choices = [...new Set([...BUDGET_CHOICES, ...(budget === UNLIMITED_BUDGET ? [] : [budget])])].sort((left, right) => left - right);

  return (
    <div class="rounded-xl border bg-card p-4">
      <div class="flex items-start gap-4">
        <div class="min-w-0 flex-1">
          <h4 class="text-[13px] font-medium">{copy.huddle.budget.title}</h4>
          <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{copy.huddle.budget.detail}</p>
        </div>
        <div role="radiogroup" aria-label={copy.huddle.budget.label} class="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
          {choices.map((choice) => (
            <button
              key={choice}
              role="radio"
              aria-checked={budget === choice}
              class={cn(
                'h-7 min-w-11 rounded-md px-2.5 text-xs tabular-nums transition-[color,background-color,box-shadow]',
                budget === choice
                  ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              onClick={() => void updateHuddleSettings({ budget: choice })}
            >
              {tokens(choice)}
            </button>
          ))}
          <button
            role="radio"
            aria-checked={budget === UNLIMITED_BUDGET}
            class={cn(
              'h-7 rounded-md px-2.5 text-xs transition-[color,background-color,box-shadow]',
              budget === UNLIMITED_BUDGET
                ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none'
                : 'text-muted-foreground hover:text-foreground'
            )}
            onClick={() => void updateHuddleSettings({ budget: UNLIMITED_BUDGET })}
          >
            {copy.huddle.budget.unlimited}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The most agents that run at the same time; the rest wait their turn. */
function ParallelAgents() {
  const current = settings.value!.maxParallelAgents;
  const choices = Array.from({ length: PARALLEL_AGENTS_RANGE.max - PARALLEL_AGENTS_RANGE.min + 1 }, (_, i) => PARALLEL_AGENTS_RANGE.min + i);

  return (
    <div class="rounded-xl border bg-card p-4">
      <div class="flex items-start gap-4">
        <div class="min-w-0 flex-1">
          <h4 class="text-[13px] font-medium">{copy.huddle.budget.parallel}</h4>
          <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{copy.huddle.budget.parallelDetail}</p>
        </div>
        <div role="radiogroup" aria-label={copy.huddle.budget.parallel} class="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
          {choices.map((choice) => (
            <button
              key={choice}
              role="radio"
              aria-checked={current === choice}
              class={cn(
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
    <div class="rounded-xl border bg-card p-4">
      <div class="flex items-start gap-4">
        <div class="min-w-0 flex-1">
          <h4 class="text-[13px] font-medium">{title}</h4>
          <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{detail}</p>
        </div>
        <div role="radiogroup" aria-label={title} class="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
          {offered.map((choice) => (
            <button
              key={choice}
              role="radio"
              aria-checked={current === choice}
              class={cn(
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
  const current = huddleSettingsNow();
  const limit = current.hatchLimit;
  const choices = [...new Set([...HATCH_LIMIT_CHOICES, limit])].sort((left, right) => left - right);

  return (
    <div class="rounded-xl border bg-card p-4">
      <div class="flex items-start gap-4">
        <div class="min-w-0 flex-1">
          <h4 class="text-[13px] font-medium">{copy.huddle.budget.hatch}</h4>
          <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{copy.huddle.budget.hatchDetail}</p>
        </div>
        <Switch on={current.canHatch} onChange={(canHatch) => void updateHuddleSettings({ canHatch })} label={copy.huddle.budget.hatch} />
      </div>
      {current.canHatch && (
        <div class="mt-3 flex items-center gap-4 border-t pt-3">
          <p class="min-w-0 flex-1 text-xs text-muted-foreground">{copy.huddle.budget.mostHatched}</p>
          <div role="radiogroup" aria-label={copy.huddle.budget.mostHatched} class="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
            {choices.map((choice) => (
              <button
                key={choice}
                role="radio"
                aria-checked={limit === choice}
                class={cn(
                  'h-7 min-w-7 rounded-md px-2 text-xs tabular-nums transition-[color,background-color,box-shadow]',
                  limit === choice
                    ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => void updateHuddleSettings({ hatchLimit: choice })}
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
