import { FileText, LayoutGrid, Monitor, Workflow } from 'lucide-preact';

import { useDocs } from '@/docs';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import { cn } from '@/lib/utils';
import { officeMeta } from './rightpane/office-meta';
import type { ArtifactKind } from '../../../shared/ipc';
import { copy } from '../../../themes/active';
import { usePaneThreadId } from '@/pane-context';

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

export function kindIcon(kind: ArtifactKind, OfficeIcon: ReturnType<typeof officeMeta>['icon'], size = 13) {
  switch (kind) {
    case 'flow':
      return <Workflow size={size} />;
    case 'a2ui':
      return <LayoutGrid size={size} />;
    case 'html':
      return <Monitor size={size} />;
    case 'office':
      return <OfficeIcon size={size} />;
    default:
      return <FileText size={size} />;
  }
}

/** A link to an artifact in a message, drawn like the one in a document. */
export function ArtifactLink({ artifactId, kind: fallbackKind, title: fallbackTitle }: { artifactId: number; kind: ArtifactKind; title?: string }) {
  const threadId = usePaneThreadId();
  const docs = useDocs();
  const artifact = docs.find((candidate) => candidate.id === artifactId);
  const kind = artifact?.kind ?? fallbackKind;
  const title = artifact?.title || fallbackTitle || `${kindNoun(kind, artifact?.format)} #${artifactId || '?'}`;
  const OfficeIcon = officeMeta(artifact?.format).icon;
  const missing = !artifact && docs.length > 0;
  const icon = kindIcon(kind, OfficeIcon);

  const open = () => {
    if (threadId && artifactId && !missing) {
      openTab(threadId, { kind, id: artifactId });
      setPane(threadId, true);
    }
  };

  const disabled = !threadId || !artifactId || missing;
  const tip = missing ? copy.editor.link.missing(artifactId) : copy.editor.link.open(title);

  const [firstCharacter, ...otherCharacters] = title;

  // A span, not a button: a button is one box, so a long title could not wrap with the text around it.
  return (
    <span
      role="link"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      contentEditable={false}
      title={tip}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          open();
        }
      }}
      class={cn('pengy-chip', missing && 'pengy-chip-missing')}
    >
      {/* Holds the icon on the same line as the start of the title. */}
      <span class="whitespace-nowrap">
        {icon}
        {firstCharacter}
      </span>
      {otherCharacters.join('')}
    </span>
  );
}
