import { docsOf } from '@/docs';
import { isArtifactTab, isContribTab, type Tab } from '@/tabs';
import type { ArtifactKind } from '../../../../shared/artifact-kinds';
import { featureArtifactType } from '@/contrib-host/artifact-types';
import { featureTab } from '@/contrib-host/registry';
import { downloadA2UI } from '../A2UIEditor';
import { downloadHtml } from '../HtmlPreview';
import { copy } from '../../../../themes/active';
import { HistoryDownloadActions } from './HistoryDownloadActions';
import { usePaneView } from '@/components/pane-view';

interface CanvasActions {
  downloadLabel: string;
  historyOf: (view: ReturnType<typeof usePaneView>) => ReturnType<typeof usePaneView>['a2uiHistoryOpen'];
  download: (threadId: string | null, artifactId: number) => Promise<unknown>;
}

/** The kinds that show version history and download in the pane header. A kind not listed here has no buttons of its own. */
const CANVAS_ACTIONS: Partial<Record<ArtifactKind, CanvasActions>> = {
  a2ui: { downloadLabel: copy.pane.downloadJson, historyOf: (view) => view.a2uiHistoryOpen, download: downloadA2UI },
  html: { downloadLabel: copy.pane.downloadCanvas, historyOf: (view) => view.htmlHistoryOpen, download: downloadHtml }
};

function ArtifactActions({ active, threadId }: { active: Tab; threadId: string | null }) {
  const paneView = usePaneView();

  const FeatureActions = isArtifactTab(active) ? featureArtifactType(active.kind)?.Actions : undefined;
  if (FeatureActions && isArtifactTab(active)) {
    return <FeatureActions threadId={threadId} docId={active.id} format={docsOf(threadId).find((doc) => doc.id === active.id)?.format} />;
  }

  const actions = isArtifactTab(active) ? CANVAS_ACTIONS[active.kind] : undefined;
  if (!actions || !isArtifactTab(active)) {
    return null;
  }

  const history = actions.historyOf(paneView);

  return (
    <HistoryDownloadActions
      key={active.kind}
      downloadLabel={actions.downloadLabel}
      onHistory={() => (history.value = !history.value)}
      onDownload={() => void actions.download(threadId, active.id)}
    />
  );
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
    <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
      <FeatureActions tab={active} threadId={threadId} />
    </div>
  );
}
