import * as D from '@radix-ui/react-dialog'
import * as T from '@radix-ui/react-tabs'
import { AlertCircle, ChartColumn, Cpu, Database, KeyRound, Plug, Brain, Puzzle, ScrollText, SlidersHorizontal, Sparkles, Store, UserRound, Users, X, MonitorSmartphone, ToggleRight } from 'lucide-preact'
import { Fragment } from 'preact'
import { useEffect } from 'preact/hooks'
import { notice, pluginSection, settings, settingsOpen, settingsTab } from '@/state'
import { overlays } from '@/layout'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { DialogFrame } from './ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'
import { Providers } from './settings/providers'
import { Models } from './settings/models'
import { Connectors } from './settings/connectors'
import { Skills } from './settings/skills'
import { Instructions } from './settings/instructions'
import { Hats } from '../huddle/components/HatsSettings'
import { HuddleLimits } from '../huddle/components/HuddleBudget'
import { Features } from './settings/experimental'
import { ProfileTab } from './settings/profile'
import { Memory } from './settings/memory'
import { Plugins } from './settings/plugins'
import { Data } from './settings/data'
import { Advanced } from './settings/advanced'
import { ComputerUseSettings } from './settings/computer'
import { Usage } from './settings/usage'
import { personaName } from '../state'

const tabs = (name: string, huddle: boolean) => [
  { id: 'providers', group: 'Models', label: 'Providers', icon: KeyRound, blurb: 'Connect the services that supply models. Your keys stay on this Mac.' },
  { id: 'models', group: 'Models', label: 'Models', icon: Cpu, blurb: `Choose which model ${name} uses by default.` },
  { id: 'usage', group: 'Models', label: 'Usage', icon: ChartColumn, blurb: 'How many tokens you used each day, counted on this computer.' },
  { id: 'profile', group: 'Personalize', label: 'Profile', icon: UserRound, blurb: `Give ${name} a name and a voice, and tell it what to call you.` },
  { id: 'instructions', group: 'Personalize', label: 'Instructions', icon: ScrollText, blurb: `Tell ${name} how you like to work. It follows this in every chat.` },
  { id: 'memory', group: 'Personalize', label: 'Memory', icon: Brain, blurb: `What ${name} remembers about you. Delete anything you’d rather it forgot.` },
  { id: 'computer', group: 'System', label: 'Computer use', icon: MonitorSmartphone, blurb: `Let ${name} work in other apps on this Mac.` },
  { id: 'data', group: 'System', label: 'Data', icon: Database, blurb: `What ${name} keeps on this Mac, and how to start fresh.` },
  { id: 'advanced', group: 'System', label: 'Advanced', icon: SlidersHorizontal, blurb: `Safety, web search and how much ${name} can hold in mind.` },
  { id: 'features', group: 'Experimental', label: 'Features', icon: ToggleRight, blurb: 'Try features that are still taking shape. Each one is off until you turn it on.' },
  ...(huddle ? [{ id: 'huddle', group: 'Experimental', label: 'Huddle', icon: Users, blurb: `The experts ${name} brings into Huddle, and how much a Huddle session may spend.` } as const] : [])
] as const

export function SettingsDialog() {
  const s = settings.value
  const open = settingsOpen.value
  useEffect(() => {
    if (!open) return
    overlays.value++ // hides the native browser view, which would paint over the dialog
    notice.value = null
    return () => void overlays.value--
  }, [open])
  if (!s) return null
  const TABS = tabs(personaName(), s.huddleEnabled)
  const tab = TABS.find((t) => t.id === settingsTab.value) ?? TABS[0]
  return (
    <D.Root open={open} onOpenChange={(o) => (settingsOpen.value = o)}>
      <DialogFrame aria-describedby={undefined} class="h-[640px] max-h-[90vh] w-[880px] max-w-[94vw] flex-row">
          <T.Root orientation="vertical" value={tab.id} onValueChange={(v) => ((settingsTab.value = v as typeof tab.id), (notice.value = null))} class="flex min-h-0 w-full">
            <nav class="flex w-52 shrink-0 flex-col gap-0.5 border-r bg-sidebar p-3">
              <D.Title class="px-2.5 pb-3 pt-1 text-[15px] font-semibold">Settings</D.Title>
              <T.List aria-label="Settings sections" class="flex flex-col gap-0.5">
                {TABS.map((t, i) => (
                  <Fragment key={t.id}>
                    {(i === 0 || TABS[i - 1].group !== t.group) && <div class={cn('px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80', i > 0 && 'pt-3')}>{t.group}</div>}
                    <T.Trigger value={t.id} class="relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground data-[state=active]:bg-card data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:shadow-card dark:data-[state=active]:bg-accent dark:data-[state=active]:shadow-none [&>svg]:opacity-75 data-[state=active]:[&>svg]:text-primary data-[state=active]:[&>svg]:opacity-100">
                      <t.icon size={15} />
                      {t.label}
                    </T.Trigger>
                  </Fragment>
                ))}
              </T.List>
              <div class="mt-auto px-2.5 pb-1 text-[11px] text-muted-foreground">Esc to close</div>
            </nav>
            <div class="flex min-w-0 flex-1 flex-col">
              <header class="flex items-start gap-3 border-b px-6 py-4">
                <div class="flex-1">
                  <h2 class="text-[15px] font-semibold">{tab.label}</h2>
                  <p class="mt-0.5 text-[13px] text-muted-foreground">{tab.blurb}</p>
                </div>
                <D.Close asChild>
                  <Button variant="ghost" size="icon" aria-label="Close settings">
                    <X size={15} />
                  </Button>
                </D.Close>
              </header>
              <div class="scroll-y min-h-0 flex-1 select-text px-6 py-5">
                {notice.value && (
                  <div role="alert" class="mb-3 flex items-start gap-2 rounded-md bg-danger/10 px-3 py-2 text-xs text-danger">
                    <AlertCircle size={14} class="mt-px shrink-0" />
                    <span class="flex-1 break-words">{notice.value}</span>
                    <button class="shrink-0 opacity-70 hover:opacity-100" aria-label="Dismiss" onClick={() => (notice.value = null)}>
                      <X size={13} />
                    </button>
                  </div>
                )}
                <T.Content value="providers" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Providers /></T.Content>
                <T.Content value="models" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Models /></T.Content>
                <T.Content value="usage" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Usage /></T.Content>
                <T.Content value="memory" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Memory /></T.Content>
                <T.Content value="profile" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><ProfileTab /></T.Content>
                <T.Content value="features" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Features /></T.Content>
                {s.huddleEnabled && <T.Content value="huddle" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Hats header={<HuddleLimits />} /></T.Content>}
                <T.Content value="instructions" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Instructions /></T.Content>
                <T.Content value="computer" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><ComputerUseSettings /></T.Content>
                <T.Content value="data" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Data /></T.Content>
                <T.Content value="advanced" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]"><Advanced /></T.Content>
              </div>
            </div>
          </T.Root>
        </DialogFrame>
    </D.Root>
  )
}

type PluginSection = 'discover' | 'installed' | 'connectors' | 'skills'

export function PluginsWorkspace() {
  const section = pluginSection.value
  const sections = [
    { id: 'discover', label: 'Discover', icon: Store, description: 'Find plugins from your marketplaces. Review what each one contains before installing.' },
    { id: 'installed', label: 'Installed', icon: Puzzle, description: 'Manage plugin bundles and the skills and connectors they provide.' },
    { id: 'connectors', label: 'Connectors', icon: Plug, description: `Connect tools and services for ${personaName()} to use in your chats.` },
    { id: 'skills', label: 'Skills', icon: Sparkles, description: `Reusable instructions that ${personaName()} can apply when a task matches.` }
  ] as const
  if (!settings.value) return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      <div class="drag h-12 shrink-0" />
      <div class="grid min-h-0 flex-1 place-items-center text-xs text-muted-foreground">Loading plugins…</div>
    </main>
  )
  return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      <div class="drag h-12 shrink-0" />
      <div class="scroll-y min-h-0 flex-1">
        <div class="mx-auto flex min-h-full w-full max-w-5xl flex-col px-8">
          <div class="mb-4 flex shrink-0 items-center gap-3">
            <div class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Puzzle size={17} /></div>
            <div>
              <h1 class="text-lg font-semibold tracking-tight">Plugins</h1>
              <p class="mt-0.5 text-[13px] text-muted-foreground">Discover and manage skills, connectors, and plugin bundles.</p>
            </div>
          </div>
          <Tabs value={section} onValueChange={(value) => (pluginSection.value = value as PluginSection)} class="flex flex-col">
            <TabsList aria-label="Plugin sections" class="w-fit shrink-0">
              {sections.map((s) => (
                <TabsTrigger key={s.id} value={s.id}>
                  <s.icon size={14} /> {s.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {sections.map((s) => (
              <TabsContent key={s.id} value={s.id} class="mt-0 pb-8 pt-3.5">
                {s.id === 'discover' || s.id === 'installed' ? (
                  <Plugins tab={s.id} description={s.description} onTabChange={(tab) => (pluginSection.value = tab)} />
                ) : (
                  <>
                    <p class="mb-4 text-[13px] text-muted-foreground">{s.description}</p>
                    {s.id === 'connectors' ? <Connectors /> : <Skills />}
                  </>
                )}
              </TabsContent>
            ))}
          </Tabs>
        </div>
      </div>
    </main>
  )
}
