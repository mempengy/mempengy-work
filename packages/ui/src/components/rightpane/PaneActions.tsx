import { docsOf } from '@/docs';
import { isArtifactTab, isContribTab, type Tab } from '@/tabs';
import { featureArtifactType } from '@/contrib-host/artifact-types';
import { featureTab } from '@/contrib-host/registry';

function ArtifactActions({ active, threadId }: { active: Tab; threadId: string | null }) {
  const FeatureActions = isArtifactTab(active) ? featureArtifactType(active.kind)?.Actions : undefined;
  if (!FeatureActions || !isArtifactTab(active)) {
    return null;
  }

  return <FeatureActions threadId={threadId} docId={active.id} format={docsOf(threadId).find((doc) => doc.id === active.id)?.format} />;
}

/** The buttons at the right of the pane header, for whatever the active tab holds. */
export function PaneActions({ active, threadId }: { active: Tab | null; threadId: string | null }) {
  if (!active) {
    return null;
  }

  if (!isContribTab(active)) {
    return <ArtifactActions active={active} threadId={threadId} />;
  }

  const FeatureActions = featureTab(active.kind)?.Actions;
  if (!FeatureActions) {
    return null;
  }

  return (
    <div className="no-drag ml-auto flex shrink-0 items-center gap-0.5">
      <FeatureActions tab={active} threadId={threadId} />
    </div>
  );
}
