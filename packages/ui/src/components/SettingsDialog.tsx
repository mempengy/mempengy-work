import { PlacePicker } from './sidebar/PlacePicker';
import { capabilitiesForPlace, places } from '../state/library';
import { hasRepositoryProjects } from '../state/project-source';
import { CloudsSettings } from './settings/clouds';
import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixTabs from '@radix-ui/react-tabs';
import {
  AlertCircle,
  ChartColumn,
  Cloud,
  Cpu,
  Database,
  GitBranch,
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
} from 'lucide-react';
import { lazy, Suspense, Fragment, useEffect, useRef, useState } from 'react';
import { overlays } from '@/layout';
import { notice, noticeText, personaName, pluginSection, settingsOpen, settingsTab } from '@/state';
import { SettingsContext, useSettingsSession } from '../state/settings-scope';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { DialogFrame } from './ui/dialog';
import { LoadingSpinner, PanelSkeleton } from './ui/loading';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { useEdgeFade } from './ui/use-edge-fade';
import { settingsSections, supportsHostEnvironment, type HostEnvironment } from '@/contrib-host/registry';
import { copy } from '@mempengy/themes/active';

const loadConnectors = () => import('./settings/connectors').then((module) => ({ default: module.Connectors }));
const loadSkills = () => import('./settings/skills').then((module) => ({ default: module.Skills }));
const loadPlugins = () => import('./settings/plugins').then((module) => ({ default: module.Plugins }));

const Providers = lazy(() => import('./settings/providers').then((module) => ({ default: module.Providers })));
const Models = lazy(() => import('./settings/models').then((module) => ({ default: module.Models })));
const Connectors = lazy(loadConnectors);
const Skills = lazy(loadSkills);
const Instructions = lazy(() => import('./settings/instructions').then((module) => ({ default: module.Instructions })));
const Features = lazy(() => import('./settings/experimental').then((module) => ({ default: module.Features })));
const ProfileTab = lazy(() => import('./settings/profile').then((module) => ({ default: module.ProfileTab })));
const Plugins = lazy(loadPlugins);
const Data = lazy(() => import('./settings/data').then((module) => ({ default: module.Data })));
const Advanced = lazy(() => import('./settings/advanced').then((module) => ({ default: module.Advanced })));
const GitConnections = lazy(() => import('./settings/git-credentials').then((module) => ({ default: module.GitCredentialsSection })));
const Usage = lazy(() => import('./settings/usage').then((module) => ({ default: module.Usage })));

/** Tracks tabs visited within the current scope so visited tabs stay mounted instead of refetching on switch. */
function useVisitedTabs(activeTab: string, scopeKey: string | null) {
  const [state, setState] = useState<{ scope: string | null; visited: Set<string> }>(() => ({
    scope: scopeKey,
    visited: new Set([activeTab])
  }));

  if (state.scope !== scopeKey) {
    const next = { scope: scopeKey, visited: new Set([activeTab]) };
    setState(next);

    return next.visited;
  }

  if (!state.visited.has(activeTab)) {
    const nextVisited = new Set(state.visited);
    nextVisited.add(activeTab);
    setState({ scope: scopeKey, visited: nextVisited });

    return nextVisited;
  }

  return state.visited;
}

const tabs = (name: string, placeId: string | null) =>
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
      id: 'git',
      group: copy.settings.tabs.groups.connections,
      label: copy.settings.tabs.git.label,
      icon: GitBranch,
      blurb: hasRepositoryProjects(placeId) ? copy.settings.tabs.git.blurbCloud : copy.settings.tabs.git.blurbLocal
    },
    ...(window.pengy?.surface === 'electron'
      ? [
          {
            id: 'clouds',
            group: copy.settings.tabs.groups.connections,
            label: copy.sidebar.footer.cloudsSection,
            icon: Cloud,
            blurb: copy.sidebar.footer.cloudsBlurb,
            environments: ['desktop'] as const
          } as const
        ]
      : []),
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
    ...settingsSections(placeId, capabilitiesForPlace(placeId))
      .filter((section) => section.group === 'personalize')
      .map((section) => ({
        id: section.id,
        group: copy.settings.tabs.groups.personalize,
        label: section.label,
        icon: section.icon,
        blurb: section.blurb(name)
      })),
    ...settingsSections(placeId, capabilitiesForPlace(placeId))
      .filter((section) => section.group === 'system')
      .map((section) => ({ id: section.id, group: copy.settings.tabs.groups.system, label: section.label, icon: section.icon, blurb: section.blurb(name) })),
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
    ...settingsSections(placeId, capabilitiesForPlace(placeId))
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
  const listRef = useRef<HTMLDivElement | null>(null);
  const { hasMoreBefore, measure } = useEdgeFade(listRef, 'y');

  return (
    <nav className="flex min-h-0 w-52 shrink-0 flex-col border-r bg-sidebar py-3">
      <div className="shrink-0 px-3">
        <RadixDialog.Title className="px-2.5 pb-2 pt-1 text-[15px] font-semibold">{copy.settings.dialog.title}</RadixDialog.Title>
        {places.value.length > 0 && (
          <div className="mb-2 space-y-1">
            <div className="px-2.5 text-[11px] text-muted-foreground">{copy.sidebar.footer.editingSettingsFor}</div>
            <PlacePicker managing selected={scope} onPick={(id) => onScope(id ?? '')} className="w-full" />
          </div>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-sidebar via-sidebar/80 to-transparent transition-opacity duration-200',
            hasMoreBefore ? 'opacity-100' : 'opacity-0'
          )}
        />
        <div ref={listRef} onScroll={measure} className="scroll-y min-h-0 flex-1 px-3">
          <RadixTabs.List aria-label={copy.settings.dialog.sections} className="flex flex-col gap-0.5">
            {entries.map((tab, i) => (
              <Fragment key={tab.id}>
                {(i === 0 || entries[i - 1].group !== tab.group) && (
                  <div className={cn('px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80', i > 0 && 'pt-3')}>
                    {tab.group}
                  </div>
                )}
                <RadixTabs.Trigger
                  value={tab.id}
                  className="relative flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground data-[state=active]:bg-card data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:shadow-card dark:data-[state=active]:bg-accent dark:data-[state=active]:shadow-none [&>svg]:opacity-75 data-[state=active]:[&>svg]:text-primary data-[state=active]:[&>svg]:opacity-100"
                >
                  <tab.icon size={15} />
                  {tab.label}
                </RadixTabs.Trigger>
              </Fragment>
            ))}
          </RadixTabs.List>
        </div>
      </div>
      <div className="mx-3 shrink-0 border-t px-2.5 pb-0.5 pt-2.5 text-[11px] text-muted-foreground">{copy.settings.dialog.escClose}</div>
    </nav>
  );
}

const PANEL_CLASS = 'outline-none data-[state=active]:animate-[fade-in_0.16s_var(--ease)] data-[state=inactive]:hidden';

const CORE_SETTINGS_PANELS = [
  ['providers', Providers],
  ['models', Models],
  ['usage', Usage],
  ['profile', ProfileTab],
  ['git', GitConnections],
  ['clouds', CloudsSettings],
  ['features', Features],
  ['instructions', Instructions],
  ['data', Data],
  ['advanced', Advanced]
] as const;

function SettingsPanels({ placeId, activeTab }: { placeId: string | null; activeTab: string }) {
  const visited = useVisitedTabs(activeTab, placeId);

  return (
    <>
      {CORE_SETTINGS_PANELS.map(([id, Panel]) =>
        visited.has(id) ? (
          <RadixTabs.Content key={id} value={id} forceMount className={PANEL_CLASS}>
            <Panel />
          </RadixTabs.Content>
        ) : null
      )}
      {settingsSections(placeId, capabilitiesForPlace(placeId)).map((section) =>
        visited.has(section.id) ? (
          <RadixTabs.Content key={section.id} value={section.id} forceMount className={PANEL_CLASS}>
            <section.Component />
          </RadixTabs.Content>
        ) : null
      )}
    </>
  );
}

export function SettingsDialog() {
  const open = settingsOpen.value;
  const { session, isLoading, applyScope } = useSettingsSession(open);
  useEffect(() => {
    if (!open) {
      return;
    }

    overlays.value++;

    return () => void overlays.value--;
  }, [open]);
  if (!session?.settings.value) {
    return null;
  }

  const scope = session.placeId ?? '';
  const TABS = tabs(session.personaName(), session.placeId).filter((entry) =>
    supportsHostEnvironment((entry as { environments?: readonly HostEnvironment[] }).environments, Boolean(scope))
  );
  const tab = TABS.find((tab) => tab.id === settingsTab.value) ?? TABS[0];

  return (
    <SettingsContext.Provider value={session}>
      <RadixDialog.Root open={open} onOpenChange={(isOpen) => (settingsOpen.value = isOpen)}>
        <DialogFrame aria-describedby={undefined} className="h-[640px] max-h-[90vh] w-[880px] max-w-[94vw] flex-row">
          <RadixTabs.Root
            orientation="vertical"
            value={tab.id}
            onValueChange={(value) => {
              settingsTab.value = value as typeof tab.id;

              return (notice.value = null);
            }}
            className="flex min-h-0 w-full"
          >
            <SettingsNav entries={TABS} scope={scope} onScope={applyScope} />
            <div className="flex min-w-0 flex-1 flex-col">
              <header className="flex items-start gap-3 border-b px-6 py-4">
                <div className="flex-1">
                  <h2 className="text-[15px] font-semibold">{tab.label}</h2>
                  <p className="mt-0.5 text-[13px] text-muted-foreground">{tab.blurb}</p>
                </div>
                <RadixDialog.Close asChild>
                  <Button variant="ghost" size="icon" aria-label={copy.settings.dialog.close}>
                    <X size={15} />
                  </Button>
                </RadixDialog.Close>
              </header>
              <div className="scroll-y min-h-0 flex-1 select-text px-6 py-5 [scrollbar-gutter:stable]">
                {notice.value && (
                  <div role="alert" className="mb-3 flex items-start gap-2 rounded-md bg-danger/10 px-3 py-2 text-xs text-danger">
                    <AlertCircle size={14} className="mt-px shrink-0" />
                    <span className="flex-1 break-words">{noticeText(notice.value)}</span>
                    <button className="shrink-0 opacity-70 hover:opacity-100" aria-label={copy.settings.dialog.dismiss} onClick={() => (notice.value = null)}>
                      <X size={13} />
                    </button>
                  </div>
                )}
                <Suspense fallback={<PanelSkeleton cards={4} columns={1} />}>
                  {isLoading ? <PanelSkeleton cards={4} columns={1} /> : <SettingsPanels key={scope} placeId={session.placeId} activeTab={tab.id} />}
                </Suspense>
              </div>
            </div>
          </RadixTabs.Root>
        </DialogFrame>
      </RadixDialog.Root>
    </SettingsContext.Provider>
  );
}

type PluginSection = 'discover' | 'installed' | 'connectors' | 'skills';

function PluginsTabPanels({ section, placeId, descriptions }: { section: PluginSection; placeId: string | null; descriptions: Record<PluginSection, string> }) {
  const visited = useVisitedTabs(section, placeId);
  const isPluginsActive = section === 'discover' || section === 'installed';
  const hasVisitedPlugins = visited.has('discover') || visited.has('installed');

  return (
    <Suspense
      fallback={
        <div className="pb-8 pt-3.5">
          <PanelSkeleton hasToolbar cards={6} />
        </div>
      }
    >
      {hasVisitedPlugins && (
        <div role="tabpanel" hidden={!isPluginsActive} className={cn('pb-8 pt-3.5', isPluginsActive && 'animate-[fade-in_0.16s_var(--ease)]')}>
          <Plugins
            tab={section === 'installed' ? 'installed' : 'discover'}
            description={isPluginsActive ? descriptions[section] : undefined}
            onTabChange={(tab) => (pluginSection.value = tab)}
          />
        </div>
      )}
      {visited.has('connectors') && (
        <div role="tabpanel" hidden={section !== 'connectors'} className={cn('pb-8 pt-3.5', section === 'connectors' && 'animate-[fade-in_0.16s_var(--ease)]')}>
          <p className="mb-4 text-[13px] text-muted-foreground">{descriptions.connectors}</p>
          <Connectors />
        </div>
      )}
      {visited.has('skills') && (
        <div role="tabpanel" hidden={section !== 'skills'} className={cn('pb-8 pt-3.5', section === 'skills' && 'animate-[fade-in_0.16s_var(--ease)]')}>
          <p className="mb-4 text-[13px] text-muted-foreground">{descriptions.skills}</p>
          <Skills />
        </div>
      )}
    </Suspense>
  );
}

export function PluginsWorkspace() {
  const section = pluginSection.value;
  const { session, applyScope, isLoading } = useSettingsSession(true, false);

  // Prefetch the tab chunks once Plugins opens so switching tabs never waits on a dynamic import.
  useEffect(() => {
    void loadPlugins();
    void loadConnectors();
    void loadSkills();
  }, []);

  const name = session?.personaName() ?? personaName();
  const descriptions: Record<PluginSection, string> = {
    discover: copy.settings.plugins.discover.blurb,
    installed: copy.settings.plugins.installed.blurb,
    connectors: copy.settings.plugins.connectors.blurb(name),
    skills: copy.settings.plugins.skills.blurb(name)
  };
  const sections = [
    { id: 'discover', label: copy.settings.plugins.discover.label, icon: Store },
    { id: 'installed', label: copy.settings.plugins.installed.label, icon: Puzzle },
    { id: 'connectors', label: copy.settings.plugins.connectors.label, icon: Plug },
    { id: 'skills', label: copy.settings.plugins.skills.label, icon: Sparkles }
  ] as const;

  if (!session?.settings.value || isLoading) {
    return (
      <main className="flex min-w-0 flex-1 flex-col bg-background">
        <div className="drag h-12 shrink-0" />
        <div className="grid min-h-0 flex-1 place-items-center">
          <LoadingSpinner label={copy.settings.plugins.loading} />
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-background">
      <div className="drag h-12 shrink-0" />
      <div className="scroll-y min-h-0 flex-1 [scrollbar-gutter:stable]">
        <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col px-8">
          <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                <Puzzle size={17} />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg font-semibold tracking-tight">{copy.settings.plugins.title}</h1>
                <p className="mt-0.5 text-[13px] text-muted-foreground">{copy.settings.plugins.subtitle}</p>
              </div>
            </div>
            <PlacePicker managing selected={session.placeId} onPick={(id) => void applyScope(id ?? '')} className="shrink-0" />
          </div>
          <SettingsContext.Provider value={session}>
            <Tabs key={session.placeId} value={section} onValueChange={(value) => (pluginSection.value = value as PluginSection)} className="flex flex-col">
              <TabsList aria-label={copy.settings.plugins.sections} className="w-fit shrink-0">
                {sections.map((entry) => (
                  <TabsTrigger key={entry.id} value={entry.id}>
                    <entry.icon size={14} /> {entry.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              <PluginsTabPanels key={session.placeId} section={section} placeId={session.placeId} descriptions={descriptions} />
            </Tabs>
          </SettingsContext.Provider>
        </div>
      </div>
    </main>
  );
}
