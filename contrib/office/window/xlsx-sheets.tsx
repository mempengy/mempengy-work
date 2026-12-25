import { useEffect, useState } from 'preact/hooks';
import { Check, List, Pencil, Plus, Trash2, TriangleAlert, X } from 'lucide-preact';
import { runCommand } from './run-command';
import { useXlsxCommand, useXlsxCommands } from '@betteroffice/xlsx-react';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../../src/renderer/src/components/ui/popover';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../../../src/renderer/src/components/ui/menu';
import { Tip } from '../../../src/renderer/src/components/ui/tooltip';
import { cn } from '../../../src/renderer/src/lib/utils';
import { copy } from '../../../src/themes/active';
import { keepFocus, IconButton } from './xlsx-buttons';
import { usePaneDom } from '../../../src/renderer/src/components/pane-view';
import { goToSheet, TABS, useSheets, type Sheet } from './sheet-tabs';

/** The sheet tabs under the grid, and what is said about a refused edit. */

/** The editor's own tab strip stays (it still holds the height and takes the clicks) but is hidden: ours replaces it, so the tabs can be dragged. */
export const SHEET_CSS = `[role='application'][aria-label='Spreadsheet editor'] ${TABS} { height: 40px; visibility: hidden; }`;

export const focusOnMount = (el: HTMLInputElement | null) => {
  if (el) {
    queueMicrotask(() => el.focus());
  }
};

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Other parts of the toolbar say things through the snackbar with this event. */
export const NOTICE = 'pengy-xlsx-notice';

export const REFUSAL = "[data-testid='xlsx-input-refusal']";

/** The editor prints a refused edit (a bad sheet name, say) as a line of text under the grid. Hide that line and say it in a snackbar that can be dismissed, and goes by itself. */
export function XlsxSnackbar() {
  const paneDom = usePaneDom();
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let last = '';
    const read = () => {
      const text = paneDom().querySelector(REFUSAL)?.textContent?.trim() ?? '';
      if (text && text !== last) {
        setMsg(text);
      }

      last = text;
    };

    const mo = new MutationObserver(read);
    const root = paneDom();
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    const notice = (e: Event) => setMsg((e as CustomEvent<string>).detail);
    root.addEventListener(NOTICE, notice);

    return () => {
      mo.disconnect();
      root.removeEventListener(NOTICE, notice);
    };
  }, [paneDom]);
  useEffect(() => {
    if (!msg) {
      return;
    }

    const timer = setTimeout(() => setMsg(null), 6000);

    return () => clearTimeout(timer);
  }, [msg]);

  return (
    <>
      <style>{`${REFUSAL} { display: none !important; }`}</style>
      {msg && (
        <div class="pointer-events-none absolute inset-x-0 bottom-[112px] z-50 flex justify-center px-3">
          <div
            role="status"
            class="pointer-events-auto flex max-w-full animate-[fade-up_0.22s_var(--ease)] items-center gap-2 rounded-lg border border-notice/50 bg-notice-surface py-1.5 pl-3 pr-1.5 text-[13px] text-notice-foreground shadow-lg"
          >
            <TriangleAlert size={16} class="shrink-0 text-notice-icon" />
            <span>{msg}</span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={copy.common.dismiss}
              onMouseDown={keepFocus}
              onClick={() => setMsg(null)}
              class="size-7 shrink-0 hover:bg-notice/20"
            >
              <X size={14} />
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

export const say = (root: ParentNode, notice: string) => (root as Node).dispatchEvent(new CustomEvent(NOTICE, { detail: notice }));

/** Renaming, deleting and moving a sheet. The editor's commands act on the active one, so each selects it first. */
export function useSheetActions() {
  const paneDom = usePaneDom();
  const store = useXlsxCommands();

  /** A refused name (empty, taken, bad characters) is said in the snackbar. */
  const rename = async (index: number, typed: string, old: string) => {
    const name = typed.trim();
    if (name === old) {
      return;
    }

    goToSheet(paneDom(), index);
    await sleep(40);
    const result = await store.execute('renameSheet', { name }).catch(() => null);
    if (result && !result.ok) {
      say(paneDom(), copy.editor.sheet.badName);
    }
  };

  const remove = async (index: number) => {
    goToSheet(paneDom(), index);
    await sleep(40);
    const result = await store.execute('deleteSheet', null as never).catch(() => null);
    if (result && !result.ok) {
      say(paneDom(), copy.editor.sheet.needOne);
    }
  };

  /** The editor only moves the active sheet one step at a time, so select it and step. */
  const move = async (from: number, to: number) => {
    if (from === to) {
      return;
    }

    goToSheet(paneDom(), from);
    await sleep(40);
    const direction = to > from ? 'right' : 'left';
    for (let remaining = Math.abs(to - from); remaining > 0; remaining--) {
      if (!(await runCommand(store.execute('moveSheet', { direction })))) {
        return;
      }

      await sleep(20);
    }
  };

  return { rename, remove, move };
}

/** A button that lists the sheets in a popover. */
export function SheetList({ sheets }: { sheets: Sheet[] }) {
  const paneDom = usePaneDom();

  return (
    <Popover>
      <Tip label={copy.editor.sheet.allSheets}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={copy.editor.sheet.allSheets} onMouseDown={keepFocus} class="size-9">
            <List size={18} />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-52 p-1" align="start" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid max-h-72 gap-0.5 overflow-auto">
          {sheets.map((sheet) => (
            <Button
              key={sheet.index}
              variant="ghost"
              size="sm"
              onMouseDown={keepFocus}
              onClick={() => goToSheet(paneDom(), sheet.index)}
              class={cn('justify-start gap-2', sheet.active && 'bg-accent text-foreground')}
            >
              <Check size={14} class={sheet.active ? 'opacity-100' : 'opacity-0'} />
              {sheet.name}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function RenameField({ name, onRename, onCancel }: { name: string; onRename: (typed: string) => void; onCancel: () => void }) {
  return (
    <input
      ref={focusOnMount}
      defaultValue={name}
      aria-label={copy.editor.sheet.sheetName}
      onFocus={(e) => (e.target as HTMLInputElement).select()}
      onBlur={onCancel}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          onRename((e.target as HTMLInputElement).value);
        }

        if (e.key === 'Escape') {
          onCancel();
        }
      }}
      class="h-8 w-32 shrink-0 rounded-md border bg-card px-2 text-[13px] outline-none ring-2 ring-ring"
    />
  );
}

/** Where a tab is being dragged from, and what it is over. */
export interface Drag {
  from: number;
  over: number | null;
}

/** Drag and drop of the tabs, to reorder them. */
export function useTabDrag(onMove: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragProps = (index: number) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer!.effectAllowed = 'move';
      setDrag({ from: index, over: null });
    },
    onDragOver: (e: DragEvent) => {
      if (drag) {
        e.preventDefault();
        if (drag.over !== index) {
          setDrag({ ...drag, over: index });
        }
      }
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const from = drag?.from;
      setDrag(null);
      if (from !== undefined) {
        onMove(from, index);
      }
    },
    onDragEnd: () => setDrag(null)
  });

  return { drag, dragProps };
}

export interface SheetTabProps {
  sheet: Sheet;
  drag: Drag | null;
  dragProps: ReturnType<ReturnType<typeof useTabDrag>['dragProps']>;
  onSelect: () => void;
  onRename: () => void;
  onMenu: (left: number, top: number) => void;
}

export function SheetTab({ sheet, drag, dragProps, onSelect, onRename, onMenu }: SheetTabProps) {
  const paneDom = usePaneDom();

  const isDragged = drag?.from === sheet.index;
  const isDropTarget = !!drag && drag.over === sheet.index && !isDragged;

  return (
    <button
      type="button"
      {...dragProps}
      title={copy.editor.sheet.renameHint}
      onMouseDown={keepFocus}
      onClick={onSelect}
      onContextMenu={(e) => {
        e.preventDefault();
        goToSheet(paneDom(), sheet.index);
        onMenu(e.clientX, e.clientY);
      }}
      onDblClick={() => {
        goToSheet(paneDom(), sheet.index);
        onRename();
      }}
      class={cn(
        'shrink-0 cursor-pointer rounded-md px-3 py-1.5 text-[13px] text-foreground transition-colors hover:bg-accent/60',
        sheet.active && 'bg-accent font-semibold',
        isDragged && 'opacity-40',
        isDropTarget && 'ring-2 ring-ring'
      )}
    >
      {sheet.name}
    </button>
  );
}

export interface TabMenuProps {
  menu: { index: number; x: number; y: number } | null;
  onClose: () => void;
  onRename: (index: number) => void;
  onRemove: (index: number) => void;
}

export function TabMenu({ menu, onClose, onRename, onRemove }: TabMenuProps) {
  return (
    <Menu open={menu !== null} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <MenuTrigger asChild>
        <span aria-hidden style={{ position: 'fixed', left: menu?.x ?? 0, top: menu?.y ?? 0, width: 1, height: 1, pointerEvents: 'none' }} />
      </MenuTrigger>
      <MenuContent class="min-w-40" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <MenuItem onSelect={() => menu && onRename(menu.index)}>
          <Pencil size={14} />
          {copy.common.rename}
        </MenuItem>
        <MenuItem onSelect={() => menu && onRemove(menu.index)} class="text-destructive">
          <Trash2 size={14} />
          {copy.common.deleteAction}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/** Bottom left, as in the reference: a button for a new sheet and one that lists the sheets in a popover. */
export function XlsxSheetControls() {
  const paneDom = usePaneDom();
  const add = useXlsxCommand('insertSheet');
  const sheets = useSheets();
  const { rename, remove, move } = useSheetActions();
  const { drag, dragProps } = useTabDrag((from, to) => void move(from, to));
  const [renaming, setRenaming] = useState<number | null>(null);
  const [menu, setMenu] = useState<TabMenuProps['menu']>(null);

  return (
    <div class="absolute bottom-0 left-0 right-0 z-40 flex h-10 items-center gap-0.5 border-t border-border bg-card pl-1.5 pr-2">
      <style>{SHEET_CSS}</style>
      <IconButton label={copy.editor.sheet.newSheet} disabled={!add.state.enabled} onClick={() => void runCommand(add.execute(null as never))}>
        <Plus size={18} />
      </IconButton>
      <SheetList sheets={sheets} />
      <div class="ml-1 flex min-w-0 items-center gap-0.5 overflow-x-auto" role="presentation">
        {sheets.map((sheet) =>
          renaming === sheet.index ? (
            <RenameField
              key={sheet.index}
              name={sheet.name}
              onRename={(typed) => {
                setRenaming(null);
                void rename(sheet.index, typed, sheet.name);
              }}
              onCancel={() => setRenaming(null)}
            />
          ) : (
            <SheetTab
              key={sheet.index}
              sheet={sheet}
              drag={drag}
              dragProps={dragProps(sheet.index)}
              onSelect={() => {
                setRenaming(null);
                goToSheet(paneDom(), sheet.index);
              }}
              onRename={() => setRenaming(sheet.index)}
              onMenu={(left, top) => setMenu({ index: sheet.index, x: left, y: top })}
            />
          )
        )}
      </div>
      <TabMenu menu={menu} onClose={() => setMenu(null)} onRename={setRenaming} onRemove={(index) => void remove(index)} />
    </div>
  );
}
