import type { ArtifactVersion } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';

/** The panel of an artifact's saved versions, over the right edge of its editor. */
export function VersionHistory({ versions, onRestore, onClose }: { versions: ArtifactVersion[]; onRestore: (versionId: number) => void; onClose: () => void }) {
  return (
    <div className="absolute inset-y-0 right-0 z-20 flex w-64 flex-col border-l bg-background shadow-lg">
      <div className="flex items-center justify-between border-b px-3 py-2 text-xs font-medium">
        <span>{copy.common.history.title}</span>
        <button type="button" className="cursor-pointer text-muted-foreground hover:text-foreground" onClick={onClose}>
          {copy.common.close}
        </button>
      </div>
      <div className="scroll-y flex-1 space-y-1 p-2">
        {versions.length === 0 && <div className="p-2 text-xs text-muted-foreground">{copy.common.history.none}</div>}
        {versions.map((version) => (
          <button
            key={version.id}
            type="button"
            onClick={() => onRestore(version.id)}
            className="flex w-full cursor-pointer flex-col rounded-md px-2.5 py-2 text-left text-xs hover:bg-accent"
          >
            <span className="font-medium">{copy.common.versionN(version.version)}</span>
            <span className="text-[11px] text-muted-foreground">{new Date(version.at).toLocaleString()}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
