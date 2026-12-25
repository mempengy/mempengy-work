import { GitBranch, Inbox } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { copy } from '../copy';
import { AuthDialog, type AuthDialogProps } from './AuthDialog';
import { listCodeFolders } from './codeFolders';
import { GitHubPanel } from './GitHubPanel';
import { GitLabPanel } from './GitLabPanel';
import { InboxPanel } from './InboxPanel';
import { LocalCompare } from './LocalCompare';
import { RecentReviews } from './RecentReviews';
import { ReviewOpener } from './ReviewOpener';
import { reviewConfig, reviewRepoFolder, reviewSourceTab, type HomeTab } from './state';

const TABS: ReadonlyArray<{ value: HomeTab; label: string }> = [
  { value: 'inbox', label: copy.home.tabs.inbox },
  { value: 'git', label: copy.home.tabs.git },
  { value: 'github', label: copy.home.tabs.github },
  { value: 'gitlab', label: copy.home.tabs.gitlab }
];

/** Where a review starts: open a link, pick up what is waiting for you, or compare two revisions. */
export function ReviewHome() {
  const config = reviewConfig.value;
  const tab = reviewSourceTab.value;
  const [authDialog, setAuthDialog] = useState<AuthDialogProps['mode']>(null);

  useEffect(() => {
    if (!reviewRepoFolder.value) {
      reviewRepoFolder.value = listCodeFolders()[0] ?? '';
    }
  }, []);

  return (
    <div class="scroll-y min-h-0 flex-1">
      <div class="mx-auto flex w-full max-w-4xl flex-col gap-5 px-8 pb-10">
        <div>
          <h1 class="text-lg font-semibold tracking-tight">{copy.title}</h1>
          <p class="mt-0.5 text-[13px] text-muted-foreground">{copy.subtitle}</p>
        </div>

        <ReviewOpener />

        <Tabs value={tab} onValueChange={(next) => (reviewSourceTab.value = next as HomeTab)}>
          <TabsList>
            {TABS.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.value === 'inbox' && <Inbox size={13} />}
                {item.value === 'git' && <GitBranch size={13} />}
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        {tab === 'inbox' && <InboxPanel config={config} onAuth={setAuthDialog} />}
        {tab === 'git' && <LocalCompare />}
        {tab === 'github' && <GitHubPanel config={config} onAuth={setAuthDialog} />}
        {tab === 'gitlab' && <GitLabPanel config={config} onAuth={setAuthDialog} />}

        {(tab === 'inbox' || tab === 'git') && <RecentReviews source={tab === 'git' ? 'git' : undefined} />}
      </div>

      <AuthDialog mode={authDialog} onClose={() => setAuthDialog(null)} />
    </div>
  );
}
