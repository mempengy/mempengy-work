import { ClaimNote } from '../../huddle/components/ClaimNote';
import { useEffect, useState } from 'preact/hooks';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  Check,
  Grid2x2,
  Italic,
  List,
  Merge,
  PaintBucket,
  Pencil,
  Plus,
  Redo2,
  Strikethrough,
  Trash2,
  TriangleAlert,
  X,
  Type,
  Undo2,
  WrapText
} from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { Floating } from './Floating';
import { CommentButton } from './CommentButton';
import { cellQuote, currentCell } from './cell-ref';
import type { PaneProps } from './types';
import { runCommand } from './run-command';
import { EditorToolbar, useXlsxCommand, useXlsxCommands, type XlsxCommandId } from '@betteroffice/xlsx-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { InputGroup } from '@/components/ui/input-group';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { Separator } from '@/components/ui/separator';
import { Tip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { copy } from '../../../../themes/active';

const COLORS = ['#111111', '#6B6B6B', '#C0392B', '#E67E22', '#D4A017', '#2E8B57', '#2F6FED', '#8E44AD'];
const FILLS = ['#FFFFFF', '#F1EFEA', '#FDE9E7', '#FDF0E1', '#FBF3D0', '#E4F3EA', '#E3EEFB', '#EFE6F7'];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 24, 36];
const FORMATS = [
  ['automatic', copy.editor.sheet.format.automatic],
  ['number', copy.editor.sheet.format.number],
  ['percent', copy.editor.sheet.format.percent],
  ['currency', copy.editor.sheet.format.currency],
  ['date', copy.editor.sheet.format.date],
  ['time', copy.editor.sheet.format.time],
  ['scientific', copy.editor.sheet.format.scientific],
  ['plainText', copy.editor.sheet.format.plain]
] as const;

/** A click on a button must not move focus out of the grid, or the selection is lost. */
const keepFocus = (e: Event) => e.preventDefault();

function IconButton({
  label,
  onClick,
  disabled,
  active,
  children
}: {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  children: ComponentChildren;
}) {
  return (
    <Tip label={label}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={onClick}
        class={cn('size-9', active && 'bg-accent text-foreground')}
      >
        {children}
      </Button>
    </Tip>
  );
}

/** A button wired to one editor command: enabled and pressed state come from the editor, so it follows the selection. */
function Cmd({
  id,
  label,
  icon,
  active
}: {
  id: 'undo' | 'redo' | 'bold' | 'italic' | 'strikethrough';
  label: string;
  icon: ComponentChildren;
  active?: boolean;
}) {
  const command = useXlsxCommand(id as XlsxCommandId);

  return (
    <IconButton
      label={command.shortcut ? `${label} (${command.shortcut})` : label}
      disabled={!command.state.enabled}
      active={active ?? command.state.active === true}
      onClick={() => void runCommand(command.execute(null as never))}
    >
      {icon}
    </IconButton>
  );
}

const Swatch = ({ color, label, selected, onClick }: { color: string; label: string; selected?: boolean; onClick: () => void }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    onMouseDown={keepFocus}
    onClick={onClick}
    class={cn('size-6 cursor-pointer rounded-md border border-scrim/15 p-0', selected && 'ring-2 ring-ring ring-offset-1')}
    style={{ background: color }}
  />
);

function ColorPicker({
  id,
  label,
  icon,
  colors,
  fallback
}: {
  id: 'textColor' | 'fillColor';
  label: string;
  icon: ComponentChildren;
  colors: string[];
  fallback: string;
}) {
  const command = useXlsxCommand(id);
  const cur = (command.state.value ?? '').toString().toLowerCase();

  return (
    <Popover>
      <Tip label={label}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" disabled={!command.state.enabled} onMouseDown={keepFocus} aria-label={label} class="size-9">
            <span class="flex flex-col items-center gap-px">
              {icon}
              <span class="h-0.5 w-4 rounded" style={{ background: cur || fallback }} />
            </span>
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-auto p-2" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="flex flex-wrap gap-1.5" style={{ width: 4 * 30 }}>
          {colors.map((col) => (
            <Swatch key={col} color={col} label={col} selected={cur === col.toLowerCase()} onClick={() => void runCommand(command.execute({ color: col }))} />
          ))}
        </div>
        <label class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          {copy.editor.office.custom}
          <input type="color" value={cur || fallback} onChange={(e) => void runCommand(command.execute({ color: (e.target as HTMLInputElement).value }))} />
        </label>
      </PopoverContent>
    </Popover>
  );
}

function FontSize() {
  const size = useXlsxCommand('fontSize');

  return (
    <Popover>
      <Tip label={copy.editor.office.fontSize}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={!size.state.enabled}
            onMouseDown={keepFocus}
            aria-label={copy.editor.office.fontSize}
            class="h-9 gap-0.5 px-1.5 tabular-nums text-foreground"
          >
            {size.state.value ?? '–'}
            <ChevronDown size={13} class="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-20 p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid max-h-60 gap-0.5 overflow-auto">
          {SIZES.map((fontSize) => (
            <Button
              key={fontSize}
              variant="ghost"
              size="sm"
              onMouseDown={keepFocus}
              onClick={() => void runCommand(size.execute({ points: fontSize }))}
              class={cn('justify-start', size.state.value === fontSize && 'bg-accent text-foreground')}
            >
              {fontSize}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Align() {
  const command = useXlsxCommand('horizontalAlignment');
  const items = [
    ['left', copy.editor.office.alignLeft, AlignLeft],
    ['center', copy.editor.office.center, AlignCenter],
    ['right', copy.editor.office.alignRight, AlignRight]
  ] as const;
  const Current = (items.find(([value]) => value === command.state.value) ?? items[0])[2];

  return (
    <Popover>
      <Tip label={copy.editor.office.alignment}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={!command.state.enabled}
            onMouseDown={keepFocus}
            aria-label={copy.editor.office.alignment}
            class="size-9"
          >
            <Current size={18} />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-auto p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="flex gap-0.5">
          {items.map(([value, label, Icon]) => (
            <IconButton key={value} label={label} active={command.state.value === value} onClick={() => void runCommand(command.execute({ value }))}>
              <Icon size={18} />
            </IconButton>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Wrap() {
  const command = useXlsxCommand('textWrapping');
  const on = command.state.value === 'wrap';

  return (
    <IconButton
      label={copy.editor.sheet.wrap}
      disabled={!command.state.enabled}
      active={on}
      onClick={() => void runCommand(command.execute({ value: on ? 'overflow' : 'wrap' }))}
    >
      <WrapText size={18} />
    </IconButton>
  );
}

function Format() {
  const command = useXlsxCommand('numberFormat');
  const kind = command.state.value?.kind;

  return (
    <Popover>
      <Tip label={copy.editor.sheet.numberFormat}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={!command.state.enabled}
            onMouseDown={keepFocus}
            aria-label={copy.editor.sheet.numberFormat}
            class="h-9 gap-1 px-2 text-foreground"
          >
            <span class="tabular-nums">123</span>
            <ChevronDown size={13} class="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-40 p-1" align="start" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid gap-0.5">
          {FORMATS.map(([value, label]) => (
            <Button
              key={value}
              variant="ghost"
              size="sm"
              onMouseDown={keepFocus}
              onClick={() => void runCommand(command.execute({ value }))}
              class={cn('justify-start', kind === value && 'bg-accent text-foreground')}
            >
              {label}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Borders() {
  const command = useXlsxCommand('borderPreset');
  const items = [
    ['all', copy.editor.sheet.borders.all],
    ['outer', copy.editor.sheet.borders.outer],
    ['inner', copy.editor.sheet.borders.inner],
    ['top', copy.editor.sheet.borders.top],
    ['bottom', copy.editor.sheet.borders.bottom],
    ['left', copy.editor.sheet.borders.left],
    ['right', copy.editor.sheet.borders.right],
    ['none', copy.editor.sheet.borders.none]
  ] as const;

  return (
    <Popover>
      <Tip label={copy.editor.sheet.borders.title}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={!command.state.enabled}
            onMouseDown={keepFocus}
            aria-label={copy.editor.sheet.borders.title}
            class="size-9"
          >
            <Grid2x2 size={18} />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-36 p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid gap-0.5">
          {items.map(([value, label]) => (
            <Button
              key={value}
              variant="ghost"
              size="sm"
              onMouseDown={keepFocus}
              onClick={() => void runCommand(command.execute({ value }))}
              class="justify-start"
            >
              {label}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function MergeCells() {
  const command = useXlsxCommand('merge');
  const items = [
    ['all', copy.editor.sheet.merge.all],
    ['horizontal', copy.editor.sheet.merge.horizontal],
    ['vertical', copy.editor.sheet.merge.vertical],
    ['unmerge', copy.editor.sheet.merge.unmerge]
  ] as const;

  return (
    <Popover>
      <Tip label={copy.editor.sheet.merge.title}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={!command.state.enabled}
            onMouseDown={keepFocus}
            aria-label={copy.editor.sheet.merge.title}
            class="size-9"
          >
            <Merge size={18} />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-48 p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="grid gap-0.5">
          {items.map(([value, label]) => (
            <Button
              key={value}
              variant="ghost"
              size="sm"
              onMouseDown={keepFocus}
              onClick={() => void runCommand(command.execute({ value }))}
              class="justify-start"
            >
              {label}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const Sep = () => <Separator orientation="vertical" class="mx-1.5 h-6" />;

/** Flat, borderless formula bar: the editor's own inputs, stripped of their boxes and stretched to the edge of the pane. */
const FORMULA_CSS = `
.pengy-formula [data-testid='xlsx-editor-toolbar'] { flex: 1 1 auto !important; min-width: 0; }
.pengy-formula [role='group'][aria-label='Formula bar'] { flex: 1 1 auto !important; min-width: 0 !important; gap: 2px !important; }
.pengy-formula input { border: 0 !important; background: transparent !important; box-shadow: none !important; outline: none !important; height: 32px !important; color: inherit !important; }
.pengy-formula input[data-testid='xlsx-name-box'] { width: 64px !important; border-radius: 6px !important; }
.pengy-formula input[data-testid='xlsx-formula-input'] { flex: 1 1 0 !important; min-width: 0 !important; }
.pengy-formula input::placeholder { color: var(--muted-foreground); }`;

/** The formula bar, docked on top: name box, fx and the input, running to the right edge of the pane. */
export function XlsxFormulaBar() {
  return (
    <div class="pengy-formula flex h-11 flex-none items-center border-b border-border bg-card px-2">
      <style>{FORMULA_CSS}</style>
      <InputGroup class="w-full flex-1">
        <EditorToolbar mode="commands">
          <EditorToolbar.FormulaBar />
        </EditorToolbar>
      </InputGroup>
    </div>
  );
}

const TABS = "[role='tablist'][aria-label='Sheets']";
type Sheet = { index: number; name: string; active: boolean };

/** The editor draws its own sheet tabs and offers no list of them, so read them back from there. */
function useSheets(): Sheet[] {
  const [sheets, set] = useState<Sheet[]>([]);
  useEffect(() => {
    let raf = 0;
    let last = '';
    const read = () => {
      raf = 0;
      const next = [...document.querySelectorAll<HTMLElement>(`${TABS} [role='tab']`)].map((tab, i) => ({
        index: Number(tab.dataset['sheetIndex'] ?? i),
        name: tab.textContent ?? '',
        active: tab.getAttribute('aria-selected') === 'true'
      }));
      const key = JSON.stringify(next);
      if (key !== last) {
        last = key;
        set(next);
      }
    };

    read();
    // The editor swaps its whole tab list when the workbook changes, so watch the page, not one list.
    const mo = new MutationObserver(() => {
      if (!raf) {
        raf = requestAnimationFrame(read);
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'], characterData: true });

    return () => {
      mo.disconnect();
      if (raf) {
        cancelAnimationFrame(raf);
      }
    };
  }, []);

  return sheets;
}

/** The editor's own tab strip stays (it still holds the height and takes the clicks) but is hidden: ours replaces it, so the tabs can be dragged. */
const SHEET_CSS = `[role='application'][aria-label='Spreadsheet editor'] ${TABS} { height: 40px; visibility: hidden; }`;

const focusOnMount = (el: HTMLInputElement | null) => {
  if (el) {
    queueMicrotask(() => el.focus());
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Other parts of the toolbar say things through the snackbar with this event. */
const NOTICE = 'pengy-xlsx-notice';
const REFUSAL = "[data-testid='xlsx-input-refusal']";

/** The editor prints a refused edit (a bad sheet name, say) as a line of text under the grid. Hide that line and say it in a snackbar that can be dismissed, and goes by itself. */
export function XlsxSnackbar() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let last = '';
    const read = () => {
      const text = document.querySelector(REFUSAL)?.textContent?.trim() ?? '';
      if (text && text !== last) {
        setMsg(text);
      }

      last = text;
    };

    const mo = new MutationObserver(read);
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    const notice = (e: Event) => setMsg((e as CustomEvent<string>).detail);
    window.addEventListener(NOTICE, notice);

    return () => {
      mo.disconnect();
      window.removeEventListener(NOTICE, notice);
    };
  }, []);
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

/** Bottom left, as in the reference: a button for a new sheet and one that lists the sheets in a popover. */
export function XlsxSheetControls() {
  const add = useXlsxCommand('insertSheet');
  const store = useXlsxCommands();
  const sheets = useSheets();
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ index: number; x: number; y: number } | null>(null);
  const go = (i: number) => document.querySelector<HTMLElement>(`${TABS} [data-sheet-index='${i}']`)?.click();
  /** Renames a sheet: the command acts on the active one, so select it first. A refused name (empty, taken, bad characters) is said in the snackbar. */
  const rename = async (i: number, typed: string, old: string) => {
    setRenaming(null);
    const name = typed.trim();
    if (name === old) {
      return;
    }

    go(i);
    await sleep(40);
    const result = await store.execute('renameSheet', { name }).catch(() => null);
    if (result && !result.ok) {
      window.dispatchEvent(new CustomEvent(NOTICE, { detail: copy.editor.sheet.badName }));
    }
  };

  const remove = async (i: number) => {
    go(i);
    await sleep(40);
    const result = await store.execute('deleteSheet', null as never).catch(() => null);
    if (result && !result.ok) {
      window.dispatchEvent(new CustomEvent(NOTICE, { detail: copy.editor.sheet.needOne }));
    }
  };

  /** Moves a sheet to a new place: the editor only moves the active sheet one step at a time, so select it and step. */
  const move = async (from: number, to: number) => {
    if (from === to) {
      return;
    }

    go(from);
    await sleep(40);
    const dir = to > from ? 'right' : 'left';
    for (let remaining = Math.abs(to - from); remaining > 0; remaining--) {
      if (!(await runCommand(store.execute('moveSheet', { direction: dir })))) {
        return;
      }

      await sleep(20);
    }
  };

  return (
    <div class="absolute bottom-0 left-0 right-0 z-40 flex h-10 items-center gap-0.5 border-t border-border bg-card pl-1.5 pr-2">
      <style>{SHEET_CSS}</style>
      <IconButton label={copy.editor.sheet.newSheet} disabled={!add.state.enabled} onClick={() => void runCommand(add.execute(null as never))}>
        <Plus size={18} />
      </IconButton>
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
            {sheets.map((sh) => (
              <Button
                key={sh.index}
                variant="ghost"
                size="sm"
                onMouseDown={keepFocus}
                onClick={() => go(sh.index)}
                class={cn('justify-start gap-2', sh.active && 'bg-accent text-foreground')}
              >
                <Check size={14} class={sh.active ? 'opacity-100' : 'opacity-0'} />
                {sh.name}
              </Button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <div class="ml-1 flex min-w-0 items-center gap-0.5 overflow-x-auto" role="presentation">
        {sheets.map((sh) =>
          renaming === sh.index ? (
            <input
              key={sh.index}
              ref={focusOnMount}
              defaultValue={sh.name}
              aria-label={copy.editor.sheet.sheetName}
              onFocus={(e) => (e.target as HTMLInputElement).select()}
              onBlur={() => setRenaming(null)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  void rename(sh.index, (e.target as HTMLInputElement).value, sh.name);
                }

                if (e.key === 'Escape') {
                  setRenaming(null);
                }
              }}
              class="h-8 w-32 shrink-0 rounded-md border bg-card px-2 text-[13px] outline-none ring-2 ring-ring"
            />
          ) : (
            <button
              key={sh.index}
              type="button"
              draggable
              title={copy.editor.sheet.renameHint}
              onMouseDown={keepFocus}
              onClick={() => {
                setRenaming(null);
                go(sh.index);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                go(sh.index);
                setMenu({ index: sh.index, x: e.clientX, y: e.clientY });
              }}
              onDblClick={() => {
                go(sh.index);
                setRenaming(sh.index);
              }}
              onDragStart={(e) => {
                e.dataTransfer!.effectAllowed = 'move';
                setDrag({ from: sh.index, over: null });
              }}
              onDragOver={(e) => {
                if (drag) {
                  e.preventDefault();
                  if (drag.over !== sh.index) {
                    setDrag({ ...drag, over: sh.index });
                  }
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from = drag?.from;
                setDrag(null);
                if (from !== undefined) {
                  void move(from, sh.index);
                }
              }}
              onDragEnd={() => setDrag(null)}
              class={cn(
                'shrink-0 cursor-pointer rounded-md px-3 py-1.5 text-[13px] text-foreground transition-colors hover:bg-accent/60',
                sh.active && 'bg-accent font-semibold',
                drag?.from === sh.index && 'opacity-40',
                drag && drag.over === sh.index && drag.from !== sh.index && 'ring-2 ring-ring'
              )}
            >
              {sh.name}
            </button>
          )
        )}
      </div>
      <Menu open={menu !== null} onOpenChange={(isOpen) => !isOpen && setMenu(null)}>
        <MenuTrigger asChild>
          <span aria-hidden style={{ position: 'fixed', left: menu?.x ?? 0, top: menu?.y ?? 0, width: 1, height: 1, pointerEvents: 'none' }} />
        </MenuTrigger>
        <MenuContent class="min-w-40" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
          <MenuItem onSelect={() => menu && setRenaming(menu.index)}>
            <Pencil size={14} />
            {copy.common.rename}
          </MenuItem>
          <MenuItem onSelect={() => menu && void remove(menu.index)} class="text-destructive">
            <Trash2 size={14} />
            {copy.common.deleteAction}
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

/** The formatting pill that floats over the bottom of the grid. Every button runs one editor command and reads its state from it, so only the look is ours. */
export function XlsxToolbar({ comment, artifactId }: { comment?: PaneProps['comment']; artifactId?: number }) {
  return (
    <Floating bottom={52} plain>
      <div class="flex max-w-full items-center gap-0.5 overflow-x-auto whitespace-nowrap px-1" role="toolbar" aria-label={copy.editor.sheet.label}>
        {artifactId !== undefined && <ClaimNote artifactId={artifactId} class="ml-2 flex items-center gap-1" />}
        <Cmd id="undo" label={copy.common.undo} icon={<Undo2 size={18} />} />
        <Cmd id="redo" label={copy.common.redo} icon={<Redo2 size={18} />} />
        <Sep />
        <Cmd id="bold" label={copy.editor.format.bold} icon={<Bold size={18} />} />
        <Cmd id="italic" label={copy.editor.format.italic} icon={<Italic size={18} />} />
        <Cmd id="strikethrough" label={copy.editor.format.strike} icon={<Strikethrough size={18} />} />
        <FontSize />
        <Align />
        <Wrap />
        <Sep />
        <ColorPicker id="textColor" label={copy.editor.office.textColor} icon={<Type size={18} />} colors={COLORS} fallback="#111111" />
        <ColorPicker id="fillColor" label={copy.editor.sheet.fillColor} icon={<PaintBucket size={18} />} colors={FILLS} fallback="#ffffff" />
        <Borders />
        <MergeCells />
        <Sep />
        <Format />
        {comment && (
          <>
            <Sep />
            <CommentButton
              comment={comment}
              label={copy.editor.sheet.comment}
              current={() => {
                const cell = currentCell();

                return cell ? cellQuote(cell.sheet, cell.ref) : '';
              }}
            />
          </>
        )}
      </div>
    </Floating>
  );
}
