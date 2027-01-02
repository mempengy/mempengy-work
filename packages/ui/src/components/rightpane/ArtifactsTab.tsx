import { LayoutGrid, MoreHorizontal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/api';
import { docsOf, markSeen, sortByUpdate } from '@/docs';
import { openTab, pruneTabs, type Tab } from '@/tabs';
import { ago } from '@/lib/format';
import { actorName } from '@/state';
import type { ArtifactSummary } from '@mempengy/shared/ipc';
import { errorMessage } from '@mempengy/shared/errors';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { artifactTypeOf } from '../artifact-types';
import { tabMeta } from './tab-labels';
import { createArtifact, newItems } from './new-artifact';
import { copy } from '@mempengy/themes/active';

function NewArtifacts({ threadId }: { threadId: string }) {
  return (
    <div className="mb-5">
      <div className="mb-2 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{copy.common.new}</div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(135px,1fr))] gap-2">
        {newItems().map((item) => (
          <button
            key={item.what}
            className="flex min-w-0 items-center gap-2 rounded-lg border bg-card px-3 py-2.5 text-left text-[12px] transition-colors hover:bg-accent focus-visible:outline-none"
            onClick={() => void createArtifact(threadId, item.what)}
          >
            <item.icon size={15} className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

interface ArtifactCardProps {
  threadId: string;
  artifact: ArtifactSummary;
  onDelete: () => void;
}

function ArtifactCard({ threadId, artifact, onDelete }: ArtifactCardProps) {
  const tab = { kind: artifact.kind, id: artifact.id } as Tab;
  const Icon = tabMeta(tab, threadId).icon;

  return (
    <div className="group relative min-h-36 rounded-xl border bg-card transition-colors hover:border-primary/40 hover:bg-accent/50">
      <button
        className="flex min-h-36 w-full flex-col p-3 pr-10 text-left focus-visible:outline-none"
        title={copy.pane.artifacts.open(artifact.title)}
        onClick={() => openTab(threadId, tab)}
      >
        <div className="flex w-full items-center gap-2">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:text-foreground">
            <Icon size={17} />
          </span>
          <span className="min-w-0 flex-1 truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            {artifactTypeOf(artifact.kind).listNoun(artifact.format)}
          </span>
        </div>
        <span className="mt-4 line-clamp-2 min-h-10 w-full break-words text-[13px] font-medium text-foreground">{artifact.title}</span>
        <span className="mt-auto w-full truncate pt-3 text-[11px] text-muted-foreground">
          {copy.pane.artifacts.edited(ago(artifact.updatedAt), artifact.author && ` · ${actorName(artifact.author, artifact.authorName)}`)}
        </span>
      </button>
      <Menu>
        <MenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-2 top-2 size-7 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
            title={copy.pane.artifacts.actions}
            aria-label={copy.pane.artifacts.actionsFor(artifact.title)}
          >
            <MoreHorizontal size={15} />
          </Button>
        </MenuTrigger>
        <MenuContent align="end" className="w-36 min-w-0">
          <MenuItem onSelect={onDelete}>
            <Trash2 size={13} />
            <span>{copy.common.deleteAction}</span>
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

export function ArtifactsTab({ threadId }: { threadId: string }) {
  const docs = docsOf(threadId);
  const artifacts = sortByUpdate(docs);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [error, setError] = useState('');

  const remove = async (id: number) => {
    setConfirming(null);
    try {
      await api.artifacts.delete(threadId, id);
      const rest = docs.filter((artifact) => artifact.id !== id);
      markSeen(threadId, rest);
      pruneTabs(threadId, new Set(rest.map((artifact) => artifact.id)));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="scroll-y h-full p-4">
      <Modal
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={copy.pane.artifacts.deleteNamed(artifacts.find((artifact) => artifact.id === confirming)?.title ?? copy.pane.artifacts.fallbackName)}
        description={copy.pane.artifacts.deleteArtifact}
      >
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirming(null)}>
            {copy.common.cancel}
          </Button>
          <Button variant="danger" onClick={() => confirming !== null && void remove(confirming)}>
            {copy.common.deleteAction}
          </Button>
        </div>
      </Modal>
      {error && <div className="mb-3 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-destructive">{error}</div>}
      <NewArtifacts threadId={threadId} />
      {artifacts.length ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
          {artifacts.map((artifact) => (
            <ArtifactCard key={artifact.id} threadId={threadId} artifact={artifact} onDelete={() => setConfirming(artifact.id)} />
          ))}
        </div>
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
          <LayoutGrid size={24} className="text-muted-foreground/60" />
          <div className="text-[13px] font-medium">{copy.pane.artifacts.none}</div>
          <div className="text-xs text-muted-foreground">{copy.pane.artifacts.noneDetail}</div>
        </div>
      )}
    </div>
  );
}
