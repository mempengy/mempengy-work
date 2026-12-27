import { managingPlace, isManagingPlugins, currentPlace, hostCapabilities, invokeAtPlace } from '../api';
import { PlacePicker } from './sidebar/PlacePicker';
import { places, placeFilter } from '../state/library';
import { CloudsSettings } from './settings/clouds';
import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixTabs from '@radix-ui/react-tabs';
import {
  AlertCircle,
  ChartColumn,
  Cloud,
  Cpu,
  Database,
  KeyRound,
  Plug,
  Puzzle,
  ScrollText,
  SlidersHorizontal,
  Sparkles,
  Store,
  UserRound,
  X,
  ToggleRight
} from 'lucide-preact';
import { lazy, Suspense } from 'preact/compat';
import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { notice, personaName, pluginSection, settings, settingsOpen, settingsTab } from '@/state';
import { overlays } from '@/layout';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { DialogFrame } from './ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { chatSlots, type SettingsSlot } from '../chat-slots';
import { settingsSections, supportsHostEnvironment, type HostEnvironment } from '@/contrib-host/registry';
import { copy } from '../../../themes/active';

const Providers = lazy(() => import('./settings/providers').then((module) => ({ default: module.Providers })));
const Models = lazy(() => import('./settings/models').then((module) => ({ default: module.Models })));
const Connectors = lazy(() => import('./settings/connectors').then((module) => ({ default: module.Connectors })));
const Skills = lazy(() => import('./settings/skills').then((module) => ({ default: module.Skills })));
const Instructions = lazy(() => import('./settings/instructions').then((module) => ({ default: module.Instructions })));
const Features = lazy(() => import('./settings/experimental').then((module) => ({ default: module.Features })));
const ProfileTab = lazy(() => import('./settings/profile').then((module) => ({ default: module.ProfileTab })));
const Plugins = lazy(() => import('./settings/plugins').then((module) => ({ default: module.Plugins })));
const Data = lazy(() => import('./settings/data').then((module) => ({ default: module.Data })));
const Advanced = lazy(() => import('./settings/advanced').then((module) => ({ default: module.Advanced })));
const Usage = lazy(() => import('./settings/usage').then((module) => ({ default: module.Usage })));

const tabs = (name: string, featurePage: SettingsSlot | undefined) =>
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
    ...settingsSections()
      .filter((section) => section.group === 'personalize')
      .map((section) => ({
        id: section.id,
        group: copy.settings.tabs.groups.personalize,
        label: section.label,
        icon: section.icon,
        blurb: section.blurb(name)
      })),
    ...settingsSections()
      .filter((section) => section.group === 'system')
      .map((section) => ({ id: section.id, group: copy.settings.tabs.groups.system, label: section.label, icon: section.icon, blurb: section.blurb(name) })),
    ...(window.pengy?.surface === 'electron'
      ? [
          {
            id: 'clouds',
            group: copy.settings.tabs.groups.system,
            label: copy.sidebar.footer.cloudsSection,
            icon: Cloud,
            blurb: copy.sidebar.footer.connectHint,
            environments: ['desktop'] as const
          } as const
        ]
      : []),
    {
      id: 'data',
      group: copy.settings.tabs.groups.system,
      label: copy.settings.tabs.data.label,
      icon: Database,
      blurb: copy.settings.tabs.data.blurb(name),
      environments: ['desktop'] as const
    },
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
    ...(featurePage
      ? [
          {
            id: featurePage.id,
            group: copy.settings.tabs.groups.experimental,
            label: featurePage.label,
            icon: featurePage.icon,
            blurb: featurePage.blurb(name)
          } as const
        ]
      : []),
    ...settingsSections()
      .filter((section) => !section.group)
      .map((section) => ({
        id: section.id,
        group: copy.settings.tabs.groups.experimental,
        label: section.label,
        icon: section.icon,
        blurb: section.blurb(name)
      }))
  ] as const;

function SettingsNav({ entries, scope, onScope }: { entries: readonly ReturnType<typeof tabs>[number][]; scope: string; onScope: (id: string) => void }) {
  return (
    <nav class="flex min-h-0 w-52 shrink-0 flex-col border-r bg-sidebar p-3">
      <RadixDialog.Title class="shrink-0 px-2.5 pb-2 pt-1 text-[15px] font-semibold">{copy.settings.dialog.title}</RadixDialog.Title>
      {places.value.length > 0 && <PlacePicker managing selected={scope} onPick={(id) => onScope(id ?? '')} class="mb-2 w-full shrink-0" />}
      <div class="scroll-y min-h-0 flex-1 pr-0.5">
        <RadixTabs.List aria-label={copy.settings.dialog.sections} class="flex flex-col gap-0.5">
          {entries.map((tab, i) => (
            <Fragment key={tab.id}>
              {(i === 0 || entries[i - 1].group !== tab.group) && (
                <div class={cn('px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80', i > 0 && 'pt-3')}>{tab.group}</div>
              )}
              <RadixTabs.Trigger
                value={tab.id}
                class="relative flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground data-[state=active]:bg-card data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:shadow-card dark:data-[state=active]:bg-accent dark:data-[state=active]:shadow-none [&>svg]:opacity-75 data-[state=active]:[&>svg]:text-primary data-[state=active]:[&>svg]:opacity-100"
              >
                <tab.icon size={15} />
                {tab.label}
              </RadixTabs.Trigger>
            </Fragment>
          ))}
        </RadixTabs.List>
      </div>
      <div class="shrink-0 border-t px-2.5 pb-0.5 pt-2.5 text-[11px] text-muted-foreground">{copy.settings.dialog.escClose}</div>
    </nav>
  );
}

const PANEL_CLASS = 'outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)]';

function SettingsPanels({ featurePage }: { featurePage: SettingsSlot | undefined }) {
  return (
    <>
      <RadixTabs.Content value="providers" class={PANEL_CLASS}>
        <Providers />
      </RadixTabs.Content>
      <RadixTabs.Content value="models" class={PANEL_CLASS}>
        <Models />
      </RadixTabs.Content>
      <RadixTabs.Content value="usage" class={PANEL_CLASS}>
        <Usage />
      </RadixTabs.Content>
      <RadixTabs.Content value="profile" class={PANEL_CLASS}>
        <ProfileTab />
      </RadixTabs.Content>
      <RadixTabs.Content value="clouds" class={PANEL_CLASS}>
        <CloudsSettings />
      </RadixTabs.Content>
      <RadixTabs.Content value="features" class={PANEL_CLASS}>
        <Features />
      </RadixTabs.Content>
      {featurePage && (
        <RadixTabs.Content value={featurePage.id} class={PANEL_CLASS}>
          <featurePage.Component />
        </RadixTabs.Content>
      )}
      {settingsSections().map((section) => (
        <RadixTabs.Content key={section.id} value={section.id} class={PANEL_CLASS}>
          <section.Component />
        </RadixTabs.Content>
      ))}
      <RadixTabs.Content value="instructions" class={PANEL_CLASS}>
        <Instructions />
      </RadixTabs.Content>
      <RadixTabs.Content value="data" class={PANEL_CLASS}>
        <Data />
      </RadixTabs.Content>
      <RadixTabs.Content value="advanced" class={PANEL_CLASS}>
        <Advanced />
      </RadixTabs.Content>
    </>
  );
}

export function SettingsDialog() {
  const current = settings.value;
  const open = settingsOpen.value;
  const [scope, setScope] = useState('');

  const applyScope = (nextScope: string) => {
    setScope(nextScope);
    const placeId = nextScope || null;
    currentPlace.value = placeId;
    hostCapabilities.value = placeId ? (places.peek().find((host) => host.id === placeId)?.capabilities ?? []) : null;
    void invokeAtPlace(placeId, 'settings:get')
      .then((result) => {
        if (currentPlace.peek() === placeId) {
          settings.value = placeId ? { ...result, onboarded: true } : result;
        }
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    if (!open) {
      return;
    }

    const previousPlace = currentPlace.peek();
    const previousCapabilities = hostCapabilities.peek();
    const initialScope = previousPlace ?? placeFilter.peek() ?? '';
    overlays.value++; // hides the native view, which would paint over the dialog
    notice.value = null;
    setScope(initialScope);
    const initialPlace = initialScope || null;
    if (initialPlace !== previousPlace) {
      currentPlace.value = initialPlace;
      hostCapabilities.value = initialPlace ? (places.peek().find((host) => host.id === initialPlace)?.capabilities ?? []) : null;
      void invokeAtPlace(initialPlace, 'settings:get')
        .then((result) => {
          if (currentPlace.peek() === initialPlace) {
            settings.value = initialPlace ? { ...result, onboarded: true } : result;
          }
        })
        .catch(() => undefined);
    }

    return () => {
      overlays.value--;
      if (currentPlace.peek() !== previousPlace) {
        currentPlace.value = previousPlace;
        hostCapabilities.value = previousCapabilities;
        void invokeAtPlace(previousPlace, 'settings:get')
          .then((result) => {
            if (currentPlace.peek() === previousPlace) {
              settings.value = previousPlace ? { ...result, onboarded: true } : result;
            }
          })
          .catch(() => undefined);
      }
    };
  }, [open]);
  if (!current) {
    return null;
  }

  const featurePage = chatSlots.settings?.isShown() ? chatSlots.settings : undefined;
  const isCloudScope = Boolean(scope);
  const TABS = tabs(personaName(), featurePage).filter((entry) =>
    supportsHostEnvironment((entry as { environments?: readonly HostEnvironment[] }).environments, isCloudScope)
  );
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
          <SettingsNav entries={TABS} scope={scope} onScope={applyScope} />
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
              <Suspense fallback={copy.common.loading}>
                <SettingsPanels key={scope} featurePage={featurePage} />
              </Suspense>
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
  useEffect(() => {
    managingPlace.value = currentPlace.peek() ?? '';
    isManagingPlugins.value = true;

    return () => void (isManagingPlugins.value = false);
  }, []);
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
          <div class="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-3">
              <div class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                <Puzzle size={17} />
              </div>
              <div class="min-w-0">
                <h1 class="text-lg font-semibold tracking-tight">{copy.settings.plugins.title}</h1>
                <p class="mt-0.5 text-[13px] text-muted-foreground">{copy.settings.plugins.subtitle}</p>
              </div>
            </div>
            <PlacePicker managing selected={managingPlace.value} onPick={(id) => (managingPlace.value = id)} class="shrink-0" />
          </div>
          <Tabs key={managingPlace.value} value={section} onValueChange={(value) => (pluginSection.value = value as PluginSection)} class="flex flex-col">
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
