import { History, Download, MessageSquare } from 'lucide-preact';
import { docList } from '@/docs';
import { isContribTab, type Tab } from '@/tabs';
import { featureTab } from '@/contrib-host/registry';
import { commentsOpen, openCount } from '../doc-comments';
import { downloadFlow } from '../downloads';
import { flowHistoryOpen } from '../editor-state';
import { a2uiHistoryOpen, downloadA2UI } from '../A2UIEditor';
import { downloadHtml, htmlHistoryOpen } from '../HtmlPreview';
import { Button } from '../ui/button';
import { copy } from '../../../../themes/active';

function OpenCommentCount() {
  if (openCount.value <= 0) {
    return null;
  }

  return (
    <span class="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] text-primary-foreground">
      {openCount.value}
    </span>
  );
}

function OfficeActions() {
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

function ArtifactActions({ active }: { active: Tab }) {
  if (active.kind === 'office') {
    const format = docList.value.find((doc) => doc.id === active.id)?.format ?? '';

    return ['xlsx', 'pptx'].includes(format) ? <OfficeActions /> : null;
  }

  if (active.kind === 'flow') {
    return (
      <HistoryDownloadActions
        key="flow"
        downloadLabel={copy.pane.downloadJson}
        onHistory={() => (flowHistoryOpen.value = !flowHistoryOpen.value)}
        onDownload={() => void downloadFlow(active.id)}
      />
    );
  }

  if (active.kind === 'a2ui') {
    return (
      <HistoryDownloadActions
        key="a2ui"
        downloadLabel={copy.pane.downloadJson}
        onHistory={() => (a2uiHistoryOpen.value = !a2uiHistoryOpen.value)}
        onDownload={() => void downloadA2UI(active.id)}
      />
    );
  }

  if (active.kind === 'html') {
    return (
      <HistoryDownloadActions
        key="html"
        downloadLabel={copy.pane.downloadCanvas}
        onHistory={() => (htmlHistoryOpen.value = !htmlHistoryOpen.value)}
        onDownload={() => void downloadHtml(active.id)}
      />
    );
  }

  return null;
}

/** The buttons at the right of the pane header, for whatever the active tab holds. */
export function PaneActions({ active, threadId }: { active: Tab | null; threadId: string | null }) {
  if (!active) {
    return null;
  }

  if (!isContribTab(active)) {
    return <ArtifactActions active={active} />;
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
