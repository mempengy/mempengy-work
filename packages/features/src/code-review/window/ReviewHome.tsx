import { GitBranch, GitPullRequest, Inbox } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn, currentPlace, hasRepositoryProjects } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { AuthDialog, type AuthDialogProps } from './AuthDialog';
import { GitHubPanel } from './GitHubPanel';
import { GitLabPanel } from './GitLabPanel';
import { InboxPanel } from './InboxPanel';
import { LocalCompare } from './LocalCompare';
import { RecentReviews } from './RecentReviews';
import { ReviewOpener } from './ReviewOpener';
import { reviewApi, reviewConfig, reviewRepoFolder, reviewSourceTab, type HomeTab } from './state';

function GitHubIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="shrink-0">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function GitLabIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="shrink-0">
      <path d="M15.97 9.058a.55.55 0 0 0-.2-.63l-1.92-1.39-1.45-4.46a.28.28 0 0 0-.53 0l-1.45 4.46H5.58L4.13 2.578a.28.28 0 0 0-.53 0l-1.45 4.46-1.92 1.39a.55.55 0 0 0-.2.63l7.65 5.56a.55.55 0 0 0 .64 0l7.65-5.56Z" />
    </svg>
  );
}

const TABS: ReadonlyArray<{ value: HomeTab; label: string }> = [
  { value: 'inbox', label: copy.home.tabs.inbox },
  { value: 'git', label: copy.home.tabs.git },
  { value: 'github', label: copy.home.tabs.github },
  { value: 'gitlab', label: copy.home.tabs.gitlab }
];

export function visibleHomeTabs(isCloud: boolean): ReadonlyArray<{ value: HomeTab; label: string }> {
  return isCloud ? TABS.filter((item) => item.value !== 'git') : TABS;
}

export function effectiveHomeTab(tab: HomeTab, isCloud: boolean): HomeTab {
  return isCloud && tab === 'git' ? 'inbox' : tab;
}

function TabIcon({ value }: { value: HomeTab }) {
  if (value === 'inbox') {
    return <Inbox size={13} className="shrink-0" />;
  }

  if (value === 'git') {
    return <GitBranch size={13} className="shrink-0" />;
  }

  return value === 'github' ? <GitHubIcon /> : <GitLabIcon />;
}

/** Where a review starts: open a link, pick up what is waiting for you, or compare two revisions. */
export function ReviewHome() {
  const config = reviewConfig.value;
  const isCloud = hasRepositoryProjects(currentPlace.value);
  const tabs = visibleHomeTabs(isCloud);
  const tab = effectiveHomeTab(reviewSourceTab.value, isCloud);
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
                <TabIcon value={item.value} />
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
          {tab === 'github' && <GitHubPanel config={config} onAuth={setAuthDialog} />}
          {tab === 'gitlab' && <GitLabPanel config={config} onAuth={setAuthDialog} />}

          {(tab === 'inbox' || (!isCloud && tab === 'git')) && (
            <RecentReviews source={!isCloud && tab === 'git' ? 'git' : undefined} shouldHideLocal={isCloud} />
          )}
        </div>
      </div>

      <AuthDialog mode={authDialog} onClose={() => setAuthDialog(null)} />
    </div>
  );
}
