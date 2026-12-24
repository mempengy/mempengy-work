import { History, Download, ListTree, MessageSquare, Search } from 'lucide-preact';
import { docList } from '@/docs';
import { isContribTab, type Tab } from '@/tabs';
import { featureTab } from '@/contrib-host/registry';
import { cn } from '@/lib/utils';
import { ModeMenu } from '../artifact-editor/ModeMenu';
import { commentsOpen, commentsShown, openCount, toggleComments } from '../doc-comments';
import { downloadArtifact, downloadFlow } from '../downloads';
import { docFindOpen, flowHistoryOpen, historyOpen, outlineHidden, outlineListed, outlineOpen, outlineRail } from '../editor-state';
import { a2uiHistoryOpen, downloadA2UI } from '../A2UIEditor';
import { downloadHtml, htmlHistoryOpen } from '../HtmlPreview';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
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

function DocActions({ docId }: { docId: number }) {
  const isOutlineShown = outlineListed.value && (outlineRail.value ? !outlineHidden.value : outlineOpen.value);

  return (
    <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
      <ModeMenu docId={docId} />
      <Tip label={copy.pane.find} side="bottom">
        <Button
          variant="ghost"
          size="icon"
          data-popover="find"
          class={cn(docFindOpen.value && 'bg-accent text-foreground')}
          aria-label={copy.pane.find}
          aria-pressed={docFindOpen.value}
          onClick={() => (docFindOpen.value = !docFindOpen.value)}
        >
          <Search size={14} />
        </Button>
      </Tip>
      {/* Always there, so the header does not shift as a document's headings load. */}
      <Button
        variant="ghost"
        size="icon"
        data-popover="outline"
        class={cn(isOutlineShown && 'bg-accent text-foreground')}
        title={outlineListed.value ? copy.pane.contents : copy.pane.contentsNeeds}
        aria-label={copy.pane.contents}
        aria-pressed={isOutlineShown}
        disabled={!outlineListed.value}
        onClick={() => (outlineRail.value ? (outlineHidden.value = !outlineHidden.value) : (outlineOpen.value = !outlineOpen.value))}
      >
        <ListTree size={14} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class={cn('relative', commentsShown.value && 'bg-accent text-foreground')}
        title={copy.pane.comments}
        aria-label={copy.pane.comments}
        aria-pressed={commentsShown.value}
        onClick={toggleComments}
      >
        <MessageSquare size={14} />
        <OpenCommentCount />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        data-popover="history"
        class={cn(historyOpen.value && 'bg-accent text-foreground')}
        title={copy.common.history.title}
        aria-label={copy.common.history.title}
        aria-pressed={historyOpen.value}
        onClick={() => (historyOpen.value = !historyOpen.value)}
      >
        <History size={14} />
      </Button>
      <Button variant="ghost" size="icon" title={copy.pane.downloadMarkdown} aria-label={copy.pane.downloadMarkdown} onClick={() => void downloadArtifact()}>
        <Download size={14} />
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

  if (active.kind === 'doc') {
    return <DocActions docId={active.id} />;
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
