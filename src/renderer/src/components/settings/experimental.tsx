import { FlaskConical, Network, Users } from 'lucide-preact'
import { settings, updateSettings } from '@/state'
import { Switch } from '../ui/switch'
import { personaName } from '../../state'

const FEATURES = [
  { key: 'huddleEnabled', icon: Users, title: 'Huddle', body: (name: string) => `Let ${name} bring a team of experts into a chat. They work on your request together, in parallel. Uses noticeably more tokens than a normal reply.` },
  { key: 'codegraphEnabled', icon: Network, title: 'CodeGraph', body: () => 'Index your project into a code graph so the agent can answer "how does X work" and "what breaks if I change Y" in one step. Writes a .codegraph folder (ignored by git) into each project.' }
] as const

/** Switches for features that are still taking shape. Each one that is on gets its own page under Experimental. */
export function Features() {
  const s = settings.value!
  return (
    <div class="space-y-4">
      <div class="flex items-start gap-2.5 rounded-lg bg-muted/60 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
        <FlaskConical size={14} class="mt-0.5 shrink-0 text-primary" />
        <span>These features are experimental. They may change, behave unexpectedly, or go away. They stay off until you turn them on.</span>
      </div>
      <div class="divide-y rounded-xl border bg-card">
        {FEATURES.map((f) => (
          <div key={f.key} class="flex items-center gap-3.5 px-4 py-3.5">
            <div class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><f.icon size={17} /></div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 text-[13px] font-medium">
                {f.title}
                <span class="rounded-full bg-muted px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Experimental</span>
              </div>
              <div class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{f.body(personaName())}</div>
            </div>
            <Switch on={s[f.key]} onChange={(v) => void updateSettings({ [f.key]: v })} label={`Enable ${f.title}`} />
          </div>
        ))}
      </div>
    </div>
  )
}
