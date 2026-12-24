import { History, Download, MessageSquare } from 'lucide-preact';
import { docsOf } from '@/docs';
import { isArtifactTab, isContribTab, type Tab } from '@/tabs';
import type { ArtifactKind } from '../../../../shared/artifact-kinds';
import { featureTab } from '@/contrib-host/registry';
import { OpenCommentCount } from '../comments/OpenCommentCount';
import { downloadFlow } from '../downloads';
import { downloadA2UI } from '../A2UIEditor';
import { downloadHtml } from '../HtmlPreview';
import { Button } from '../ui/button';
import { copy } from '../../../../themes/active';
import { useCommentsStore, usePaneView } from '@/components/pane-view';

function OfficeActions() {
  const { commentsOpen } = useCommentsStore();

  return (
    <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon"
        class="relative"
        title={copy.pane.comments}
        aria-label={copy.pane.comments}
        onClick={() => (commentsOpen.value = !commentsOpen.value)}
      >
        <MessageSquare size={14} />
        <OpenCommentCount />
      </Button>
    </div>
  );
}

interface HistoryDownloadProps {
  downloadLabel: string;
  onHistory: () => void;
  onDownload: () => void;
}

/** The two buttons of the canvas kinds: version history and download. */
function HistoryDownloadActions({ downloadLabel, onHistory, onDownload }: HistoryDownloadProps) {
  return (
    <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
      <Button variant="ghost" size="icon" title={copy.common.history.title} aria-label={copy.common.history.title} onClick={onHistory}>
        <History size={14} />
      </Button>
      <Button variant="ghost" size="icon" title={downloadLabel} aria-label={downloadLabel} onClick={onDownload}>
        <Download size={14} />
      </Button>
    </div>
  );
}

interface CanvasActions {
  downloadLabel: string;
  historyOf: (view: ReturnType<typeof usePaneView>) => ReturnType<typeof usePaneView>['flowHistoryOpen'];
  download: (threadId: string | null, artifactId: number) => Promise<unknown>;
}

/** The kinds that show version history and download in the pane header. A kind not listed here has no buttons of its own. */
const CANVAS_ACTIONS: Partial<Record<ArtifactKind, CanvasActions>> = {
  flow: { downloadLabel: copy.pane.downloadJson, historyOf: (view) => view.flowHistoryOpen, download: downloadFlow },
  a2ui: { downloadLabel: copy.pane.downloadJson, historyOf: (view) => view.a2uiHistoryOpen, download: downloadA2UI },
  html: { downloadLabel: copy.pane.downloadCanvas, historyOf: (view) => view.htmlHistoryOpen, download: downloadHtml }
};

function ArtifactActions({ active, threadId }: { active: Tab; threadId: string | null }) {
  const paneView = usePaneView();

  if (active.kind === 'office') {
    const format = docsOf(threadId).find((doc) => doc.id === active.id)?.format ?? '';

    // A presentation has a header of its own, with its comments there.
    return format === 'xlsx' ? <OfficeActions /> : null;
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
