import { useDocs } from '@/docs';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import { cn } from '@/lib/utils';
import { ArtifactIcon, artifactTypeOf } from './artifact-types';
import type { ArtifactKind } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { usePaneThreadId } from '@/pane-context';

/** A link to an artifact in a message, drawn like the one in a document. */
export function ArtifactLink({ artifactId, kind: fallbackKind, title: fallbackTitle }: { artifactId: number; kind: ArtifactKind; title?: string }) {
  const threadId = usePaneThreadId();
  const docs = useDocs();
  const artifact = docs.find((candidate) => candidate.id === artifactId);
  const kind = artifact?.kind ?? fallbackKind;
  const title = artifact?.title || fallbackTitle || `${artifactTypeOf(kind).noun(artifact?.format)} #${artifactId || '?'}`;
  const missing = !artifact && docs.length > 0;
  const icon = <ArtifactIcon kind={kind} format={artifact?.format} />;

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
      className={cn('pengy-chip', missing && 'pengy-chip-missing')}
    >
      {/* Holds the icon on the same line as the start of the title. */}
      <span className="whitespace-nowrap">
        {icon}
        {firstCharacter}
      </span>
      {otherCharacters.join('')}
    </span>
  );
}
