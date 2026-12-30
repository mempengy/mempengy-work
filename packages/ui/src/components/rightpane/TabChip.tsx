import { X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { notice } from '@/state';
import { activateTab, isArtifactTab, isContribTab, isUnread, keyOf, moveTab, type Tab } from '@/tabs';
import { featureTab } from '@/contrib-host/registry';
import { cn } from '@/lib/utils';
import { tabMeta, labelOf } from './tab-labels';
import { renameArtifact } from './rename-artifact';
import { copy } from '@mempengy/themes/active';

/** The tab being dragged, and where it would land: before the tab `over` (null: at the end). */
export interface TabDrag {
  key: string;
  over: string | null | undefined;
}

const focusSelect = (el: HTMLInputElement | null) => {
  if (el) {
    queueMicrotask(() => {
      el.focus();
      el.select();
    });
  }
};

function RenameInput({ id, tab, onDone }: { id: string | null; tab: Tab; onDone: () => void }) {
  return (
    <input
      ref={focusSelect}
      defaultValue={labelOf(tab, id)}
      maxLength={120}
      aria-label={copy.common.rename}
      className="h-6 min-w-16 max-w-36 [field-sizing:content] rounded border border-foreground/30 bg-background px-1.5 text-[13px] text-foreground caret-primary outline-none dark:border-highlight/25"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={onDone}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          onDone();
        }

        if (e.key === 'Enter') {
          const title = (e.currentTarget as HTMLInputElement).value;
          onDone();
          if (id) {
            void renameArtifact(id, (tab as { id: number }).id, title).then((err) => {
              if (err) {
                notice.value = err;
              }
            });
          }
        }
      }}
    />
  );
}

function chipClass(tab: Tab, isActive: boolean, drag: TabDrag, isLast: boolean) {
  const tabKey = keyOf(tab);
  const isDropTarget = !!drag.key && drag.key !== tabKey;

  return cn(
    'group relative z-10 flex h-8 min-w-0 shrink-0 cursor-default items-center gap-1.5 rounded-md pl-2.5 pr-1 text-[13px] transition-colors',
    isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
    tab.kind !== 'files' && tab.kind !== 'jobs' && 'max-w-[190px]',
    drag.key === tabKey && 'opacity-50',
    isDropTarget && drag.over === tabKey && 'before:absolute before:-left-0.5 before:inset-y-1 before:w-0.5 before:rounded-full before:bg-primary',
    isDropTarget && drag.over === null && isLast && 'after:absolute after:-right-0.5 after:inset-y-1 after:w-0.5 after:rounded-full after:bg-primary'
  );
}

interface TabChipProps {
  id: string | null;
  tab: Tab;
  /** The tab after this one in the strip, if there is one. */
  following: Tab | undefined;
  isActive: boolean;
  isRenaming: boolean;
  isBusy: boolean;
  drag: TabDrag;
  onDrag: (drag: TabDrag) => void;
  onRename: (key: string | null) => void;
  onClose: (tab: Tab) => void;
  onContextMenu: (tab: Tab, e: ReactMouseEvent) => void;
}

function dragHandlers({ id, tab, following, drag, onDrag }: TabChipProps) {
  const tabKey = keyOf(tab);
  const endDrag = () => onDrag({ key: '', over: undefined });

  return {
    onDragStart: (e: ReactDragEvent) => {
      e.dataTransfer?.setData('text/plain', tabKey);
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
      }

      onDrag({ key: tabKey, over: undefined });
    },
    onDragOver: (e: ReactDragEvent) => {
      if (!drag.key) {
        return;
      }

      e.preventDefault();
      const bounds = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const after = e.clientX > bounds.left + bounds.width / 2;
      const followingKey = following ? keyOf(following) : null;
      const next = after ? followingKey : tabKey;
      if (next !== drag.over) {
        onDrag({ key: drag.key, over: next });
      }
    },
    onDrop: (e: ReactDragEvent) => {
      e.preventDefault();
      if (id && drag.key && drag.over !== undefined) {
        moveTab(id, drag.key, drag.over);
      }

      endDrag();
    },
    onDragEnd: endDrag
  };
}

/** The chats whose strip is on screen, and the tabs it shows, so a tab that arrives in a strip already showing can be told from the tabs of a chat just opened. */
const strips = new Map<string, Set<string>>();

/** Marks a chat's strip as on screen while its header is. The header calls it, so a strip with no tabs yet still counts. */
export function useStripShown(id: string | null) {
  useLayoutEffect(() => {
    if (!id) {
      return;
    }

    strips.set(id, strips.get(id) ?? new Set<string>());

    return () => void strips.delete(id);
  }, [id]);
}

/** Whether this tab was opened just now in a strip that was already showing, which is when it grows into place instead of fading in. */
function useIsNewTab(id: string | null, tabKey: string): boolean {
  const isNew = useRef(!!id && !!strips.get(id) && !strips.get(id)!.has(tabKey));
  useLayoutEffect(() => {
    if (!id) {
      return;
    }

    const keys = strips.get(id) ?? new Set<string>();
    keys.add(tabKey);
    strips.set(id, keys);

    return () => void keys.delete(tabKey);
  }, [id, tabKey]);

  return isNew.current;
}

/** How the tab moves: shrinking away when closed, growing in when just opened, fading in when the strip was just shown. */
function motionClass(isLeaving: boolean, isNew: boolean): string {
  if (isLeaving) {
    return 'shrink-out';
  }

  return isNew ? 'grow-in' : 'enter-soft';
}

/** How long a closing tab takes to shrink away. Matches `shrink-out` in the style sheet. */
const LEAVE_MS = 240;

/** Closes the tab after it has shrunk away, so what sits after it glides along instead of jumping. */
function useLeave(onClose: () => void) {
  const [isLeaving, setIsLeaving] = useState(false);
  useEffect(() => {
    if (!isLeaving) {
      return;
    }

    const timer = window.setTimeout(onClose, LEAVE_MS);

    return () => window.clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- starts once, when the tab begins to leave
  }, [isLeaving]);
  const leave = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? onClose() : setIsLeaving(true));

  return { isLeaving, leave };
}

export function TabChip(props: TabChipProps) {
  const { id, tab, following, isActive, isRenaming, isBusy, drag, onRename, onClose, onContextMenu } = props;
  const tabKey = keyOf(tab);
  const isNew = useIsNewTab(id, tabKey);
  const { isLeaving, leave } = useLeave(() => onClose(tab));
  const Icon = tabMeta(tab, id).icon;
  const isPulsing = isBusy && (!isActive || (isContribTab(tab) && !!featureTab(tab.kind)?.pulsesWhenActive));

  return (
    <div
      role="tab"
      aria-selected={isActive}
      data-key={tabKey}
      tabIndex={0}
      draggable={!isRenaming}
      {...dragHandlers(props)}
      title={labelOf(tab, id)}
      className={cn(motionClass(isLeaving, isNew), chipClass(tab, isActive, drag, !following))}
      onClick={() => id && activateTab(id, tabKey)}
      onDoubleClick={() => isArtifactTab(tab) && onRename(tabKey)}
      onContextMenu={(e) => onContextMenu(tab, e)}
      onAuxClick={(e) => e.button === 1 && id && (e.preventDefault(), leave())}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && id && activateTab(id, tabKey)}
    >
      <Icon size={14} className="shrink-0" />
      {isRenaming && isArtifactTab(tab) ? (
        <RenameInput id={id} tab={tab} onDone={() => onRename(null)} />
      ) : (
        <span className="truncate">{labelOf(tab, id)}</span>
      )}
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full bg-primary transition-[width,opacity,transform] duration-300',
          isPulsing || isUnread(id, tabKey) ? 'scale-100 opacity-100' : 'w-0 scale-0 opacity-0',
          isPulsing && 'animate-pulse'
        )}
      />
      <button
        aria-label={copy.pane.closeTab}
        className={cn(
          'flex size-5 shrink-0 items-center justify-center rounded-md transition-opacity hover:bg-foreground/10',
          isActive ? 'opacity-70' : 'opacity-0 group-hover:opacity-70'
        )}
        onClick={(e) => {
          e.stopPropagation();
          leave();
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
}
