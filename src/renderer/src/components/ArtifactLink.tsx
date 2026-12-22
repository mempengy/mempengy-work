import { ArrowUpRight, FileText, LayoutGrid, Monitor, Workflow } from 'lucide-preact';
import { activeId } from '@/state';
import { docList } from '@/docs';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import { officeMeta } from './rightpane/office-meta';
import type { ArtifactKind } from '../../../shared/ipc';
import { copy } from '../../../themes/active';

function kindNoun(kind: ArtifactKind, format: Parameters<typeof officeMeta>[0]): string {
  switch (kind) {
    case 'flow':
      return copy.editor.kind.flow;
    case 'a2ui':
      return copy.editor.kind.visual;
    case 'html':
      return copy.editor.kind.canvas;
    case 'office':
      return officeMeta(format).noun;
    default:
      return copy.editor.kind.document;
  }
}

function kindIcon(kind: ArtifactKind, OfficeIcon: ReturnType<typeof officeMeta>['icon']) {
  switch (kind) {
    case 'flow':
      return <Workflow size={13} />;
    case 'a2ui':
      return <LayoutGrid size={13} />;
    case 'html':
      return <Monitor size={13} />;
    case 'office':
      return <OfficeIcon size={13} />;
    default:
      return <FileText size={13} />;
  }
}

/** Compact chat-body link to an artifact. Document-editor links keep their richer preview cards. */
export function ArtifactLink({ artifactId, kind: fallbackKind, title: fallbackTitle }: { artifactId: number; kind: ArtifactKind; title?: string }) {
  const threadId = activeId.value;
  const artifact = docList.value.find((candidate) => candidate.id === artifactId);
  const kind = artifact?.kind ?? fallbackKind;
  const title = artifact?.title || fallbackTitle || `${kindNoun(kind, artifact?.format)} #${artifactId || '?'}`;
  const OfficeIcon = officeMeta(artifact?.format).icon;
  const missing = !artifact && docList.value.length > 0;
  const icon = kindIcon(kind, OfficeIcon);

  const open = () => {
    if (threadId && artifactId && !missing) {
      openTab(threadId, { kind, id: artifactId });
      setPane(threadId, true);
    }
  };

  const disabled = !threadId || !artifactId || missing;
  const tip = missing ? copy.editor.link.missing(artifactId) : copy.editor.link.open(title);

  return (
    <button
      type="button"
      contentEditable={false}
      disabled={disabled}
      title={tip}
      onClick={open}
      class="my-1 inline-flex max-w-full items-center gap-1 rounded-md px-1 py-0.5 text-[13px] text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:bg-primary/5 hover:decoration-primary disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span class="shrink-0">{icon}</span>
      <span class="truncate">{title}</span>
      <ArrowUpRight size={12} class="shrink-0 opacity-60" />
    </button>
  );
}
