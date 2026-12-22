import { MoreHorizontal, Pencil, Trash2 } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '@/api';
import { docList, markSeen, sortedDocList } from '@/docs';
import { activeId } from '@/state';
import { openTab, pruneTabs, type Tab } from '@/tabs';
import { when } from '@/lib/format';
import { errorMessage } from '../../../../shared/errors';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Modal } from '../ui/dialog';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { tabMeta } from './tab-labels';
import { copy } from '../../../../themes/active';

const head = 'px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground';

interface ArtifactRowProps {
  doc: (typeof sortedDocList.value)[number];
  icon: preact.ComponentChildren;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
}

function ArtifactRow({ doc, icon, onOpen, onRename, onDelete }: ArtifactRowProps) {
  return (
    <div class="group flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent">
      <button class="flex min-w-0 flex-1 items-center gap-2 text-left" title={copy.common.open} onClick={onOpen}>
        {icon}
        <span class="min-w-0 flex-1 truncate">{doc.title}</span>
        <span class="shrink-0 text-[11px] text-muted-foreground">{when(doc.updatedAt)}</span>
      </button>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon" class="size-6 shrink-0 opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100" title={copy.common.more}>
            <MoreHorizontal size={14} />
          </Button>
        </MenuTrigger>
        <MenuContent align="end" class="w-40 min-w-0">
          <MenuItem onSelect={onRename}>
            <Pencil size={13} />
            <span>{copy.common.rename}</span>
          </MenuItem>
          <MenuItem onSelect={onDelete}>
            <Trash2 size={13} />
            <span>{copy.common.deleteAction}</span>
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

function ConfirmDelete({ open, title, onClose, onConfirm }: { open: boolean; title: string; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => !isOpen && onClose()}
      title={copy.pane.artifacts.deleteNamed(title)}
      description={copy.pane.artifacts.deleteFile}
    >
      <div class="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {copy.common.cancel}
        </Button>
        <Button variant="danger" onClick={onConfirm}>
          {copy.common.deleteAction}
        </Button>
      </div>
    </Modal>
  );
}

/** The chat's artifacts (documents, Office files and the rest): open, rename or delete them. The agent sees the same list. */
export function ArtifactsSection() {
  const id = activeId.value;
  const [renaming, setRenaming] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [error, setError] = useState('');
  const asked = useRef(''); // the name in the dialog, kept while it fades out
  const list = sortedDocList.value;
  if (!id || list.length === 0) {
    return null;
  }

  const rename = async (docId: number, title: string) => {
    const old = list.find((doc) => doc.id === docId);
    setRenaming(null);
    if (!old || title.trim() === old.title) {
      return;
    }

    try {
      const next = await api.artifacts.rename(id, docId, title);
      markSeen(docList.value.map((doc) => (doc.id === docId ? { ...doc, title: next.title } : doc)));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const remove = async (docId: number) => {
    setConfirming(null);
    try {
      await api.artifacts.delete(id, docId);
      const rest = docList.value.filter((doc) => doc.id !== docId);
      markSeen(rest);
      pruneTabs(id, new Set(rest.map((doc) => doc.id))); // closes its tab
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div class="mb-3">
      <div class={head}>{copy.pane.artifacts.title}</div>
      {error && <div class="px-2 pb-1 text-xs text-destructive">{error}</div>}
      <ConfirmDelete
        open={confirming !== null}
        title={(asked.current = list.find((doc) => doc.id === confirming)?.title ?? asked.current)}
        onClose={() => setConfirming(null)}
        onConfirm={() => confirming !== null && void remove(confirming)}
      />
      {list.map((doc) => {
        const tab = { kind: doc.kind, id: doc.id } as Tab;
        const Icon = tabMeta(tab).icon;
        if (renaming === doc.id) {
          return (
            <RenameRow
              key={doc.id}
              title={doc.title}
              icon={<Icon size={14} class="shrink-0 text-muted-foreground" />}
              onDone={(title) => void rename(doc.id, title)}
              onCancel={() => setRenaming(null)}
            />
          );
        }

        return (
          <ArtifactRow
            key={doc.id}
            doc={doc}
            icon={<Icon size={14} class="shrink-0 text-muted-foreground" />}
            onOpen={() => openTab(id, tab)}
            onRename={() => setRenaming(doc.id)}
            onDelete={() => setConfirming(doc.id)}
          />
        );
      })}
    </div>
  );
}

/** The name as a text box: Enter saves, Escape or clicking away keeps the old name. */
function RenameRow({
  title,
  icon,
  onDone,
  onCancel
}: {
  title: string;
  icon: preact.ComponentChildren;
  onDone: (title: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  return (
    <div class="flex items-center gap-2 px-2 py-1">
      {icon}
      <Input
        ref={ref}
        class="h-7"
        defaultValue={title}
        maxLength={120}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            onDone((e.currentTarget as HTMLInputElement).value);
          }

          if (e.key === 'Escape') {
            onCancel();
          }
        }}
        onBlur={onCancel}
      />
    </div>
  );
}
