import { actorName } from '@/state';
import { copy } from '@mempengy/themes/active';
import type { ArtifactSession } from './artifact-session';
import { Button } from './ui/button';

/** Says when an artifact's text is not saved: a save failed, or it changed meanwhile and the user has to choose. */
export function SaveNotice({ session }: { session: ArtifactSession | null }) {
  const { theirs, error } = session?.state.value ?? {};
  if (theirs) {
    return (
      <div className="flex shrink-0 items-center gap-2 border-b bg-notice/10 px-3 py-1.5 text-xs">
        <span className="flex-1">{copy.editor.save.changed(actorName(theirs.actor))}</span>
        <Button size="sm" variant="outline" onClick={() => void session?.keepMine()}>
          {copy.editor.save.keepMine}
        </Button>
        <Button size="sm" variant="outline" onClick={() => session?.takeTheirs()}>
          {copy.editor.save.takeTheirs}
        </Button>
      </div>
    );
  }

  if (error) {
    return <div className="shrink-0 border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">{copy.editor.save.failed(error)}</div>;
  }

  return null;
}
