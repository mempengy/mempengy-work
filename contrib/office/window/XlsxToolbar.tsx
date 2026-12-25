import { ClaimNote } from '../../../src/renderer/src/actors/ClaimNote';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  Grid2x2,
  Italic,
  Merge,
  PaintBucket,
  Redo2,
  Strikethrough,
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
import { EditorToolbar, useXlsxCommand } from '@betteroffice/xlsx-react';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../../src/renderer/src/components/ui/popover';
import { InputGroup } from '../../../src/renderer/src/components/ui/input-group';
import { Separator } from '../../../src/renderer/src/components/ui/separator';
import { Tip } from '../../../src/renderer/src/components/ui/tooltip';
import { cn } from '../../../src/renderer/src/lib/utils';
import { copy } from '../../../src/themes/active';
import { keepFocus, IconButton, Cmd } from './xlsx-buttons';
import { usePaneDom } from '../../../src/renderer/src/components/pane-view';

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

/** The formatting pill that floats over the bottom of the grid. Every button runs one editor command and reads its state from it, so only the look is ours. */
export function XlsxToolbar({ comment, artifactId }: { comment?: PaneProps['comment']; artifactId?: number }) {
  const paneDom = usePaneDom();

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
                const cell = currentCell(paneDom());

                return cell ? cellQuote(cell.sheet, cell.ref) : '';
              }}
            />
          </>
        )}
      </div>
    </Floating>
  );
}
