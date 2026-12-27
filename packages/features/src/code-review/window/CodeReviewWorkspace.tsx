import { useEffect } from 'preact/hooks';
import { DiffWorkspace } from './DiffWorkspace';
import { ReviewHome } from './ReviewHome';
import { activeReview, ensureReviewEventsConnected, refreshConfig } from './state';

export function CodeReviewWorkspace({ dark: _dark }: { dark: boolean }) {
  useEffect(() => {
    ensureReviewEventsConnected();
    void refreshConfig();
  }, []);

  const current = activeReview.value;

  return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      {current ? (
        <DiffWorkspace review={current} />
      ) : (
        <>
          <div class="drag h-12 shrink-0" />
          <ReviewHome />
        </>
      )}
    </main>
  );
}

export default CodeReviewWorkspace;
