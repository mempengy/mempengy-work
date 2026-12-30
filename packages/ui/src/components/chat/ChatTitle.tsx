import { GripVertical, Pencil } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { api } from '@/api';
import { renderSurface } from '@/surface';
import { usePaneContext } from '@/pane-context';
import { renameThread } from '@/state';
import { currentWindowId, isThreadDragging, readPaneState, suppressNativeDragImage } from '@/state/pane-workspace';
import { cn } from '@/lib/utils';
import { getDragEndPoint, PANE_DRAG_MIME, serializePaneDrag } from '@mempengy/shared/pane-drag';
import { copy } from '@mempengy/themes/active';
import type { ThreadRow } from '@mempengy/shared/ipc';

function useTitleRename(id: string | null, thread: ThreadRow | undefined, title: string) {
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(title);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleRenameDone = useRef(false);
  useEffect(() => {
    setRenamingTitle(false);
  }, [id]);
  useEffect(() => {
    if (!renamingTitle) {
      return;
    }

    titleRenameDone.current = false;
    setTitleDraft(title);
    titleInputRef.current?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (titleInputRef.current && !titleInputRef.current.contains(e.target as Node)) {
        commitTitleRename(titleInputRef.current.value);
      }
    };

    addEventListener('pointerdown', onPointerDown, true);

    return () => removeEventListener('pointerdown', onPointerDown, true);
    // oxlint-disable-next-line react/exhaustive-deps -- listeners are added per rename session; adding the functions would re-add them every render
  }, [renamingTitle]);
  const commitTitleRename = (value: string) => {
    if (titleRenameDone.current) {
      return;
    }

    titleRenameDone.current = true;
    setRenamingTitle(false);
    if (thread) {
      void renameThread(thread.id, value);
    }
  };

  const cancelTitleRename = () => {
    if (titleRenameDone.current) {
      return;
    }

    titleRenameDone.current = true;
    setRenamingTitle(false);
  };

  const startRename = () => {
    setTitleDraft(title);

    return setRenamingTitle(true);
  };

  return { renamingTitle, titleDraft, setTitleDraft, titleInputRef, startRename, commitTitleRename, cancelTitleRename };
}

/** The chat's title, draggable to split/move/tear out into a window, and edited in place from the pencil beside it. */
export function ChatTitle({ id, thread, title }: { id: string | null; thread: ThreadRow | undefined; title: string }) {
  const pane = usePaneContext();
  // The title fades only when it changes within the same chat (a written title replaces the first one), not when switching chats.
  const lastTitle = useRef({ id, title });
  const titleChanged = lastTitle.current.id === id && lastTitle.current.title !== title;
  lastTitle.current = { id, title };
  const { renamingTitle, titleDraft, setTitleDraft, titleInputRef, startRename, commitTitleRename, cancelTitleRename } = useTitleRename(id, thread, title);

  const handleDragStart = (e: ReactDragEvent) => {
    if (!e.dataTransfer) {
      return;
    }

    const payload = serializePaneDrag({
      threadId: id,
      sourceWindowId: currentWindowId.value,
      sourcePaneId: pane?.paneId ?? null,
      sourceType: 'pane',
      isCopy: e.altKey,
      paneState: pane ? readPaneState(pane.paneId) : undefined
    });
    e.dataTransfer.setData(PANE_DRAG_MIME, payload);
    e.dataTransfer.effectAllowed = e.altKey ? 'copy' : 'copyMove';
    suppressNativeDragImage(e.dataTransfer);
    isThreadDragging.value = true;
    if (renderSurface() === 'electron') {
      void api.windows.setDragActive(true, title);
    }
  };

  const handleDragEnd = (e: ReactDragEvent) => {
    isThreadDragging.value = false;
    if (renderSurface() === 'electron') {
      void api.windows.setDragActive(false);
      void api.windows.tearOut({
        dropPoint: getDragEndPoint(e),
        threadId: id,
        sourcePaneId: pane?.paneId ?? null,
        isCopy: e.altKey,
        paneState: pane ? readPaneState(pane.paneId) : undefined
      });
    }
  };

  return (
    <>
      {renamingTitle && thread ? (
        <span className="no-drag -mx-1.5 inline-grid h-7 min-w-[88px] items-center rounded-md bg-accent/50 text-[14px] leading-7 font-medium">
          <span aria-hidden className="invisible col-start-1 row-start-1 truncate whitespace-pre px-1.5">
            {titleDraft || ' '}
          </span>
          <input
            ref={titleInputRef}
            value={titleDraft}
            onChange={(e) => setTitleDraft((e.currentTarget as HTMLInputElement).value)}
            className="col-start-1 row-start-1 h-7 w-full min-w-0 bg-transparent px-1.5 text-[14px] leading-7 font-medium caret-primary outline-none"
            maxLength={120}
            aria-label={copy.chat.header.titleLabel}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitTitleRename((e.currentTarget as HTMLInputElement).value);
              }

              if (e.key === 'Escape') {
                e.preventDefault();
                cancelTitleRename();
              }
            }}
            onBlur={(e) => commitTitleRename((e.currentTarget as HTMLInputElement).value)}
          />
        </span>
      ) : (
        <>
          <span
            key={title}
            draggable
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            title={copy.chat.header.dragTitle}
            className={cn(
              'no-drag group -ml-1 flex min-w-[88px] cursor-grab items-center gap-0.5 truncate rounded-md px-1 py-0.5 font-medium transition-colors hover:bg-accent/50 active:cursor-grabbing',
              titleChanged && 'enter-soft'
            )}
          >
            <GripVertical size={12} className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-70" />
            <span className="truncate">{title}</span>
          </span>
          {thread && (
            <button
              type="button"
              title={copy.chat.header.rename}
              aria-label={copy.chat.header.rename}
              onClick={startRename}
              className="no-drag -ml-1 grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
            >
              <Pencil size={12} />
            </button>
          )}
        </>
      )}
    </>
  );
}
