import { GitBranch, GitPullRequest, Inbox } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn, currentPlace, GitServerIcon, hasRepositoryProjects } from '@mempengy/feature-api/renderer';
import type { ReviewServerView } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { AuthDialog, type AuthDialogProps } from './AuthDialog';
import { InboxPanel } from './InboxPanel';
import { LocalCompare } from './LocalCompare';
import { RecentReviews } from './RecentReviews';
import { RemotePanel } from './RemotePanel';
import { ReviewOpener } from './ReviewOpener';
import { reviewApi, reviewConfig, reviewRepoFolder, reviewSourceTab, type HomeTab } from './state';

export interface HomeTabItem {
  value: HomeTab;
  label: string;
  providerId?: string;
}

export function visibleHomeTabs(isCloud: boolean, servers: readonly ReviewServerView[] = []): HomeTabItem[] {
  const base: HomeTabItem[] = [
    { value: 'inbox', label: copy.home.tabs.inbox },
    ...(!isCloud ? [{ value: 'git' as HomeTab, label: copy.home.tabs.git }] : []),
    ...servers.map((entry) => ({ value: entry.server.id as HomeTab, label: entry.server.label, providerId: entry.server.providerId }))
  ];

  return base;
}

export function effectiveHomeTab(tab: HomeTab, isCloud: boolean, servers: readonly ReviewServerView[] = []): HomeTab {
  if (isCloud && tab === 'git') {
    return 'inbox';
  }

  if (tab === 'inbox' || tab === 'git') {
    return tab;
  }

  return servers.some((entry) => entry.server.id === tab) ? tab : 'inbox';
}

function TabIcon({ item }: { item: HomeTabItem }) {
  if (item.value === 'inbox') {
    return <Inbox size={13} className="shrink-0" />;
  }

  if (item.value === 'git') {
    return <GitBranch size={13} className="shrink-0" />;
  }

  return <GitServerIcon providerId={item.providerId ?? ''} size={13} />;
}

/** Where a review starts: open a link, pick up what is waiting for you, or compare two revisions. */
export function ReviewHome() {
  const config = reviewConfig.value;
  const servers = config?.servers ?? [];
  const isCloud = hasRepositoryProjects(currentPlace.value);
  const tabs = visibleHomeTabs(isCloud, servers);
  const tab = effectiveHomeTab(reviewSourceTab.value, isCloud, servers);
  const activeServer = servers.find((entry) => entry.server.id === tab) ?? null;
  const [authDialog, setAuthDialog] = useState<AuthDialogProps['mode']>(null);

  useEffect(() => {
    if (isCloud && reviewSourceTab.value === 'git') {
      reviewSourceTab.value = 'inbox';
    }
  }, [isCloud]);

  useEffect(() => {
    if (isCloud || reviewRepoFolder.value) {
      return;
    }

    // Prefer the most recent local Git review folder so the Local tab opens ready instead of flashing an error on a non-git folder.
    void reviewApi.listRecentSessions('git').then((sessions) => {
      if (!reviewRepoFolder.value) {
        const latestRepo = sessions?.find((session) => session.repoPath)?.repoPath;
        if (latestRepo) {
          reviewRepoFolder.value = latestRepo;
        }
      }
    });
  }, [isCloud]);

  return (
    <div className="scroll-y min-h-0 flex-1">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-8 pb-10">
        <div className="flex shrink-0 items-center gap-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <GitPullRequest size={17} />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight">{copy.title}</h1>
            <p className="mt-0.5 text-[13px] text-muted-foreground">{isCloud ? copy.subtitleCloud : copy.subtitle}</p>
          </div>
        </div>

        <ReviewOpener />

        <nav className="flex items-center gap-1 border-b" role="tablist" aria-label={copy.title}>
          {tabs.map((item) => {
            const isActive = tab === item.value;

            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => (reviewSourceTab.value = item.value)}
                className={cn(
                  'relative inline-flex h-9 items-center gap-1.5 px-3 text-[13px] font-medium transition-colors duration-150',
                  isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <TabIcon item={item} />
                {item.label}
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-primary transition-[opacity,transform] duration-200 ease-[var(--ease)]',
                    isActive ? 'scale-x-100 opacity-100' : 'scale-x-50 opacity-0'
                  )}
                />
              </button>
            );
          })}
        </nav>

        <div key={tab} className="enter-soft space-y-5">
          {tab === 'inbox' && <InboxPanel config={config} onAuth={setAuthDialog} />}
          {!isCloud && tab === 'git' && <LocalCompare />}
          {activeServer && <RemotePanel entry={activeServer} onAuth={setAuthDialog} />}

          {(tab === 'inbox' || (!isCloud && tab === 'git')) && (
            <RecentReviews source={!isCloud && tab === 'git' ? 'git' : undefined} shouldHideLocal={isCloud} />
          )}
        </div>
      </div>

      <AuthDialog mode={authDialog} onClose={() => setAuthDialog(null)} />
    </div>
  );
}
