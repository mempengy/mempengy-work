import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixTabs from '@radix-ui/react-tabs';
import {
  AlertCircle,
  ChartColumn,
  Cpu,
  Database,
  KeyRound,
  Plug,
  Brain,
  Puzzle,
  ScrollText,
  SlidersHorizontal,
  Sparkles,
  Store,
  UserRound,
  Users,
  X,
  MonitorSmartphone,
  ToggleRight
} from 'lucide-preact';
import { Fragment } from 'preact';
import { useEffect } from 'preact/hooks';
import { notice, pluginSection, settings, settingsOpen, settingsTab } from '@/state';
import { overlays } from '@/layout';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { DialogFrame } from './ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { Providers } from './settings/providers';
import { Models } from './settings/models';
import { Connectors } from './settings/connectors';
import { Skills } from './settings/skills';
import { Instructions } from './settings/instructions';
import { Hats } from '../huddle/components/Hats';
import { HuddleLimits } from '../huddle/components/HuddleLimits';
import { Features } from './settings/experimental';
import { ProfileTab } from './settings/profile';
import { Memory } from './settings/memory';
import { Plugins } from './settings/plugins';
import { Data } from './settings/data';
import { Advanced } from './settings/advanced';
import { ComputerUseSettings } from './settings/computer';
import { Usage } from './settings/usage';
import { personaName } from '../state';
import { settingsSections } from '@/contrib-host/registry';
import { copy } from '../../../themes/active';

const tabs = (name: string, huddle: boolean) =>
  [
    {
      id: 'providers',
      group: copy.settings.tabs.groups.models,
      label: copy.settings.tabs.providers.label,
      icon: KeyRound,
      blurb: copy.settings.tabs.providers.blurb
    },
    { id: 'models', group: copy.settings.tabs.groups.models, label: copy.settings.tabs.models.label, icon: Cpu, blurb: copy.settings.tabs.models.blurb(name) },
    { id: 'usage', group: copy.settings.tabs.groups.models, label: copy.settings.tabs.usage.label, icon: ChartColumn, blurb: copy.settings.tabs.usage.blurb },
    {
      id: 'profile',
      group: copy.settings.tabs.groups.personalize,
      label: copy.settings.tabs.profile.label,
      icon: UserRound,
      blurb: copy.settings.tabs.profile.blurb(name)
    },
    {
      id: 'instructions',
      group: copy.settings.tabs.groups.personalize,
      label: copy.settings.tabs.instructions.label,
      icon: ScrollText,
      blurb: copy.settings.tabs.instructions.blurb(name)
    },
    {
      id: 'memory',
      group: copy.settings.tabs.groups.personalize,
      label: copy.settings.tabs.memory.label,
      icon: Brain,
      blurb: copy.settings.tabs.memory.blurb(name)
    },
    {
      id: 'computer',
      group: copy.settings.tabs.groups.system,
      label: copy.settings.tabs.computer.label,
      icon: MonitorSmartphone,
      blurb: copy.settings.tabs.computer.blurb(name)
    },
    { id: 'data', group: copy.settings.tabs.groups.system, label: copy.settings.tabs.data.label, icon: Database, blurb: copy.settings.tabs.data.blurb(name) },
    {
      id: 'advanced',
      group: copy.settings.tabs.groups.system,
      label: copy.settings.tabs.advanced.label,
      icon: SlidersHorizontal,
      blurb: copy.settings.tabs.advanced.blurb(name)
    },
    {
      id: 'features',
      group: copy.settings.tabs.groups.experimental,
      label: copy.settings.tabs.features.label,
      icon: ToggleRight,
      blurb: copy.settings.tabs.features.blurb
    },
    ...(huddle
      ? [
          {
            id: 'huddle',
            group: copy.settings.tabs.groups.experimental,
            label: copy.settings.tabs.huddle.label,
            icon: Users,
            blurb: copy.settings.tabs.huddle.blurb(name)
          } as const
        ]
      : []),
    ...settingsSections().map((section) => ({
      id: section.id,
      group: copy.settings.tabs.groups.experimental,
      label: section.label,
      icon: section.icon,
      blurb: section.blurb(name)
    }))
  ] as const;

export function SettingsDialog() {
  const current = settings.value;
  const open = settingsOpen.value;
  useEffect(() => {
    if (!open) {
      return;
    }

    overlays.value++; // hides the native browser view, which would paint over the dialog
    notice.value = null;

    return () => void overlays.value--;
  }, [open]);
  if (!current) {
    return null;
  }

  const TABS = tabs(personaName(), current.huddleEnabled);
  const tab = TABS.find((tab) => tab.id === settingsTab.value) ?? TABS[0];

  return (
    <RadixDialog.Root open={open} onOpenChange={(isOpen) => (settingsOpen.value = isOpen)}>
      <DialogFrame aria-describedby={undefined} class="h-[640px] max-h-[90vh] w-[880px] max-w-[94vw] flex-row">
        <RadixTabs.Root
          orientation="vertical"
          value={tab.id}
          onValueChange={(value) => {
            settingsTab.value = value as typeof tab.id;

            return (notice.value = null);
          }}
          class="flex min-h-0 w-full"
        >
          <nav class="flex w-52 shrink-0 flex-col gap-0.5 border-r bg-sidebar p-3">
            <RadixDialog.Title class="px-2.5 pb-3 pt-1 text-[15px] font-semibold">{copy.settings.dialog.title}</RadixDialog.Title>
            <RadixTabs.List aria-label={copy.settings.dialog.sections} class="flex flex-col gap-0.5">
              {TABS.map((tab, i) => (
                <Fragment key={tab.id}>
                  {(i === 0 || TABS[i - 1].group !== tab.group) && (
                    <div class={cn('px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80', i > 0 && 'pt-3')}>{tab.group}</div>
                  )}
                  <RadixTabs.Trigger
                    value={tab.id}
                    class="relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground data-[state=active]:bg-card data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:shadow-card dark:data-[state=active]:bg-accent dark:data-[state=active]:shadow-none [&>svg]:opacity-75 data-[state=active]:[&>svg]:text-primary data-[state=active]:[&>svg]:opacity-100"
                  >
                    <tab.icon size={15} />
                    {tab.label}
                  </RadixTabs.Trigger>
                </Fragment>
              ))}
            </RadixTabs.List>
            <div class="mt-auto px-2.5 pb-1 text-[11px] text-muted-foreground">{copy.settings.dialog.escClose}</div>
          </nav>
          <div class="flex min-w-0 flex-1 flex-col">
            <header class="flex items-start gap-3 border-b px-6 py-4">
              <div class="flex-1">
                <h2 class="text-[15px] font-semibold">{tab.label}</h2>
                <p class="mt-0.5 text-[13px] text-muted-foreground">{tab.blurb}</p>
              </div>
              <RadixDialog.Close asChild>
                <Button variant="ghost" size="icon" aria-label={copy.settings.dialog.close}>
                  <X size={15} />
                </Button>
              </RadixDialog.Close>
            </header>
            <div class="scroll-y min-h-0 flex-1 select-text px-6 py-5">
              {notice.value && (
                <div role="alert" class="mb-3 flex items-start gap-2 rounded-md bg-danger/10 px-3 py-2 text-xs text-danger">
                  <AlertCircle size={14} class="mt-px shrink-0" />
                  <span class="flex-1 break-words">{notice.value}</span>
                  <button class="shrink-0 opacity-70 hover:opacity-100" aria-label={copy.settings.dialog.dismiss} onClick={() => (notice.value = null)}>
                    <X size={13} />
                  </button>
                </div>
              )}
              <RadixTabs.Content value="providers" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <Providers />
              </RadixTabs.Content>
              <RadixTabs.Content value="models" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <Models />
              </RadixTabs.Content>
              <RadixTabs.Content value="usage" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <Usage />
              </RadixTabs.Content>
              <RadixTabs.Content value="memory" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <Memory />
              </RadixTabs.Content>
              <RadixTabs.Content value="profile" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <ProfileTab />
              </RadixTabs.Content>
              <RadixTabs.Content value="features" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <Features />
              </RadixTabs.Content>
              {current.huddleEnabled && (
                <RadixTabs.Content value="huddle" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                  <Hats header={<HuddleLimits />} />
                </RadixTabs.Content>
              )}
              {settingsSections().map((section) => (
                <RadixTabs.Content key={section.id} value={section.id} class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                  <section.Component />
                </RadixTabs.Content>
              ))}
              <RadixTabs.Content value="instructions" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <Instructions />
              </RadixTabs.Content>
              <RadixTabs.Content value="computer" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <ComputerUseSettings />
              </RadixTabs.Content>
              <RadixTabs.Content value="data" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <Data />
              </RadixTabs.Content>
              <RadixTabs.Content value="advanced" class="outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]">
                <Advanced />
              </RadixTabs.Content>
            </div>
          </div>
        </RadixTabs.Root>
      </DialogFrame>
    </RadixDialog.Root>
  );
}

type PluginSection = 'discover' | 'installed' | 'connectors' | 'skills';

export function PluginsWorkspace() {
  const section = pluginSection.value;
  const sections = [
    { id: 'discover', label: copy.settings.plugins.discover.label, icon: Store, description: copy.settings.plugins.discover.blurb },
    { id: 'installed', label: copy.settings.plugins.installed.label, icon: Puzzle, description: copy.settings.plugins.installed.blurb },
    { id: 'connectors', label: copy.settings.plugins.connectors.label, icon: Plug, description: copy.settings.plugins.connectors.blurb(personaName()) },
    { id: 'skills', label: copy.settings.plugins.skills.label, icon: Sparkles, description: copy.settings.plugins.skills.blurb(personaName()) }
  ] as const;
  if (!settings.value) {
    return (
      <main class="flex min-w-0 flex-1 flex-col bg-background">
        <div class="drag h-12 shrink-0" />
        <div class="grid min-h-0 flex-1 place-items-center text-xs text-muted-foreground">{copy.settings.plugins.loading}</div>
      </main>
    );
  }

  return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      <div class="drag h-12 shrink-0" />
      <div class="scroll-y min-h-0 flex-1">
        <div class="mx-auto flex min-h-full w-full max-w-5xl flex-col px-8">
          <div class="mb-4 flex shrink-0 items-center gap-3">
            <div class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Puzzle size={17} />
            </div>
            <div>
              <h1 class="text-lg font-semibold tracking-tight">{copy.settings.plugins.title}</h1>
              <p class="mt-0.5 text-[13px] text-muted-foreground">{copy.settings.plugins.subtitle}</p>
            </div>
          </div>
          <Tabs value={section} onValueChange={(value) => (pluginSection.value = value as PluginSection)} class="flex flex-col">
            <TabsList aria-label={copy.settings.plugins.sections} class="w-fit shrink-0">
              {sections.map((section) => (
                <TabsTrigger key={section.id} value={section.id}>
                  <section.icon size={14} /> {section.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {sections.map((section) => (
              <TabsContent key={section.id} value={section.id} class="mt-0 pb-8 pt-3.5">
                {section.id === 'discover' || section.id === 'installed' ? (
                  <Plugins tab={section.id} description={section.description} onTabChange={(tab) => (pluginSection.value = tab)} />
                ) : (
                  <>
                    <p class="mb-4 text-[13px] text-muted-foreground">{section.description}</p>
                    {section.id === 'connectors' ? <Connectors /> : <Skills />}
                  </>
                )}
              </TabsContent>
            ))}
          </Tabs>
        </div>
      </div>
    </main>
  );
}
