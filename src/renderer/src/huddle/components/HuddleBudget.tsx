import { BUDGET_CHOICES, PARALLEL_AGENTS_RANGE } from '../../../../shared/huddle/hats'
import { settings, updateSettings } from '@/state'
import { cn } from '@/lib/utils'
import { tokens } from '../../components/settings/advanced'

/** How many tokens a huddle may use, counting every member, before it pauses and asks. */
/** The huddle's limits: what it may spend, and how many agents work at once. */
export function HuddleLimits() {
  return (
    <div class="space-y-3">
      <HuddleBudget />
      <ParallelAgents />
    </div>
  )
}

function HuddleBudget() {
  const budget = settings.value!.huddleBudget
  const choices = [...new Set([...BUDGET_CHOICES, budget])].sort((a, b) => a - b)
  return (
    <div class="rounded-xl border bg-card p-4">
      <div class="flex items-start gap-4">
        <div class="min-w-0 flex-1">
          <h4 class="text-[13px] font-medium">Token budget per huddle</h4>
          <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">A huddle pauses and asks before it passes this many tokens, counting every member. Applies to huddles you start from now on.</p>
        </div>
        <div role="radiogroup" aria-label="Huddle token budget" class="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
          {choices.map((n) => (
            <button
              key={n}
              role="radio"
              aria-checked={budget === n}
              class={cn('h-7 min-w-11 rounded-md px-2.5 text-xs tabular-nums transition-all', budget === n ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none' : 'text-muted-foreground hover:text-foreground')}
              onClick={() => void updateSettings({ huddleBudget: n })}
            >
              {tokens(n)}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/** The most agents that run at the same time; the rest wait their turn. */
function ParallelAgents() {
  const n = settings.value!.maxParallelAgents
  const choices = Array.from({ length: PARALLEL_AGENTS_RANGE.max - PARALLEL_AGENTS_RANGE.min + 1 }, (_, i) => PARALLEL_AGENTS_RANGE.min + i)
  return (
    <div class="rounded-xl border bg-card p-4">
      <div class="flex items-start gap-4">
        <div class="min-w-0 flex-1">
          <h4 class="text-[13px] font-medium">Maximum parallel agents</h4>
          <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">No more than this many experts work at the same time. The others wait for a free place. Fewer is gentler on rate limits and cost.</p>
        </div>
        <div role="radiogroup" aria-label="Maximum parallel agents" class="inline-flex shrink-0 rounded-lg bg-muted p-0.5">
          {choices.map((c) => (
            <button
              key={c}
              role="radio"
              aria-checked={n === c}
              class={cn('h-7 min-w-7 rounded-md px-2 text-xs tabular-nums transition-all', n === c ? 'bg-card font-medium text-foreground shadow-card dark:bg-accent dark:shadow-none' : 'text-muted-foreground hover:text-foreground')}
              onClick={() => void updateSettings({ maxParallelAgents: c })}
            >
              {c}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
