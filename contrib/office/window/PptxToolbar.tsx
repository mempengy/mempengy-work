import { ClaimNote } from '../../../src/renderer/src/actors/ClaimNote';
import { usePinState } from './pin-state';
import {
  Trash2,
  Shapes,
  ChevronDown,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Circle,
  Image as ImageIcon,
  Italic,
  PaintBucket,
  Plus,
  Square,
  Type,
  Underline,
  Palette,
  Undo2,
  Redo2,
  MessageSquarePlus
} from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { usePptxCommand, type PptxCommandId } from '@betteroffice/pptx-react';
import { runCommand } from './run-command';
import type { PaneProps } from './types';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../../src/renderer/src/components/ui/popover';
import { Separator } from '../../../src/renderer/src/components/ui/separator';
import { Tip } from '../../../src/renderer/src/components/ui/tooltip';
import { cn } from '../../../src/renderer/src/lib/utils';
import { copy } from '../../../src/themes/active';

/** Colours offered for a slide background; anything else comes from the colour field. `null` goes back to the deck's own. */
export const BACKGROUNDS: { name: string; rgb: string | null }[] = [
  { name: copy.editor.slides.background.deck, rgb: null },
  { name: copy.editor.slides.background.white, rgb: 'FFFFFF' },
  { name: copy.editor.slides.background.warmGray, rgb: 'F1EFEA' },
  { name: copy.editor.slides.background.sand, rgb: 'F5EBDD' },
  { name: copy.editor.slides.background.sky, rgb: 'E3EEFB' },
  { name: copy.editor.slides.background.mint, rgb: 'E4F3EA' },
  { name: copy.editor.slides.background.charcoal, rgb: '26262B' }
];
const TEXT_COLORS = ['#111111', '#6B6B6B', '#C0392B', '#E67E22', '#D4A017', '#2E8B57', '#2F6FED', '#8E44AD'];
const SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 36, 44, 60, 72];

/** Keeps the editor's text selection: a click on a button must not move focus out of the slide. */
const keepFocus = (e: Event) => e.preventDefault();

type IconBtn = { label: string; onClick?: () => void; disabled?: boolean; active?: boolean; children: ComponentChildren };

function IconButton({ label, onClick, disabled, active, children }: IconBtn) {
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

/** A button wired to one editor command: its enabled and pressed state come from the editor, so it follows the selection. */
function Cmd<CommandId extends PptxCommandId>({
  id,
  args,
  label,
  icon,
  active
}: {
  id: CommandId;
  args?: Parameters<typeof usePptxCommand<CommandId>>[1];
  label: string;
  icon: ComponentChildren;
  active?: (value: unknown) => boolean;
}) {
  const command = usePptxCommand(id, args);
  const on = active ? active(command.state.value) : command.state.active === true;

  return (
    <IconButton
      label={command.shortcut ? `${label} (${command.shortcut})` : label}
      disabled={!command.state.enabled}
      active={on}
      onClick={() => void runCommand(command.execute())}
    >
      {icon}
    </IconButton>
  );
}

function FontSize() {
  const size = usePptxCommand('fontSize');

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

const Swatch = ({ color, label, selected, onClick }: { color: string | null; label: string; selected?: boolean; onClick: () => void }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    onMouseDown={keepFocus}
    onClick={onClick}
    class={cn('size-6 cursor-pointer rounded-md border border-scrim/15 p-0', selected && 'ring-2 ring-ring ring-offset-1')}
    style={{ background: color ?? 'repeating-linear-gradient(45deg,#fff 0 4px,#e5e7eb 4px 8px)' }}
  />
);

function TextColor() {
  const command = usePptxCommand('textColor');
  const cur = (command.state.value ?? '').toString().toLowerCase();

  return (
    <Popover>
      <Tip label={copy.editor.office.textColor}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={!command.state.enabled}
            onMouseDown={keepFocus}
            aria-label={copy.editor.office.textColor}
            class="size-9"
          >
            <span class="flex flex-col items-center gap-px">
              <Palette size={18} />
              <span class="h-0.5 w-4 rounded" style={{ background: cur || 'currentColor' }} />
            </span>
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-auto p-2" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="flex flex-wrap gap-1.5" style={{ width: 4 * 30 }}>
          {TEXT_COLORS.map((col) => (
            <Swatch key={col} color={col} label={col} selected={cur === col.toLowerCase()} onClick={() => void runCommand(command.execute({ color: col }))} />
          ))}
        </div>
        <label class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          {copy.editor.office.custom}
          <input type="color" value={cur || '#111111'} onChange={(e) => void runCommand(command.execute({ color: (e.target as HTMLInputElement).value }))} />
        </label>
      </PopoverContent>
    </Popover>
  );
}

function Align() {
  const command = usePptxCommand('alignment');
  const items = [
    ['l', copy.editor.office.alignLeft, AlignLeft],
    ['ctr', copy.editor.office.center, AlignCenter],
    ['r', copy.editor.office.alignRight, AlignRight],
    ['just', copy.editor.office.justify, AlignJustify]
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

function Insert() {
  const command = usePptxCommand('tool');
  const img = usePptxCommand('insertImage');
  const items = [
    ['textBox', copy.editor.slides.textBox, Type],
    ['shape:rect', copy.editor.slides.rectangle, Square],
    ['shape:ellipse', copy.editor.slides.ellipse, Circle]
  ] as const;
  const armed = items.some(([value]) => command.state.value === value);

  return (
    <Popover>
      <Tip label={copy.editor.slides.insert}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            onMouseDown={keepFocus}
            aria-label={copy.editor.slides.insert}
            class={cn('h-9 gap-0.5 px-1.5', armed && 'bg-accent text-foreground')}
          >
            <Shapes size={18} />
            <ChevronDown size={13} class="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-auto p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="flex gap-0.5">
          {items.map(([value, label, Icon]) => (
            <IconButton
              key={value}
              label={label}
              disabled={!command.state.enabled}
              active={command.state.value === value}
              onClick={() => void runCommand(command.execute({ value: command.state.value === value ? 'select' : value }))}
            >
              <Icon size={18} />
            </IconButton>
          ))}
          <IconButton label={copy.editor.slides.image} disabled={!img.state.enabled} onClick={() => void runCommand(img.execute())}>
            <ImageIcon size={18} />
          </IconButton>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AddSlide() {
  const command = usePptxCommand('insertSlide');
  const layouts = (command.state.options ?? []).filter((option) => option.label !== 'DEFAULT');

  return (
    <div class="flex items-center">
      <IconButton label={copy.editor.slides.newSlide} disabled={!command.state.enabled} onClick={() => void runCommand(command.execute({}))}>
        <Plus size={18} />
      </IconButton>
      <Popover>
        <Tip label={copy.editor.slides.newLayout}>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={!command.state.enabled}
              onMouseDown={keepFocus}
              aria-label={copy.editor.slides.newLayout}
              class="h-9 w-6 px-0"
            >
              <ChevronDown size={14} />
            </Button>
          </PopoverTrigger>
        </Tip>
        <PopoverContent class="w-48" align="start" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
          <div class="grid max-h-72 gap-0.5 overflow-auto">
            {layouts.map((option) => (
              <Button
                key={option.label}
                variant="ghost"
                size="sm"
                disabled={!option.state.enabled}
                onMouseDown={keepFocus}
                onClick={() => void runCommand(command.execute(option.args))}
                class={cn('justify-start', option.state.active === true && 'bg-accent text-foreground')}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Background({ apply }: { apply: (rgb: string | null) => void }) {
  return (
    <Popover>
      <Tip label={copy.editor.slides.slideBackground}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" onMouseDown={keepFocus} aria-label={copy.editor.slides.slideBackground} class="size-9">
            <PaintBucket size={18} />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-auto p-2" align="end" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div class="mb-1.5 text-xs text-muted-foreground">{copy.editor.slides.slideBackground}</div>
        <div class="flex flex-wrap gap-1.5" style={{ width: 4 * 30 }}>
          {BACKGROUNDS.map((background) => (
            <Swatch key={background.name} color={background.rgb && `#${background.rgb}`} label={background.name} onClick={() => apply(background.rgb)} />
          ))}
        </div>
        <label class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          {copy.editor.office.custom}
          <input type="color" defaultValue="#f1efea" onChange={(e) => apply((e.target as HTMLInputElement).value.slice(1).toUpperCase())} />
        </label>
      </PopoverContent>
    </Popover>
  );
}

const Sep = () => <Separator orientation="vertical" class="mx-1.5 h-6" />;

/** The presentation toolbar, built from the app's own components. The editor still does the work: every button runs one of its commands and reads its state from it, so only the look is ours. */
export function PptxToolbar({
  setBackground,
  comment,
  artifactId
}: {
  setBackground: (rgb: string | null) => void;
  comment?: PaneProps['comment'];
  artifactId?: number;
}) {
  const { isPlacingPin, togglePlacing } = usePinState();

  return (
    <div class="flex items-center gap-0.5 whitespace-nowrap px-1 py-0" role="toolbar" aria-label={copy.editor.slides.presentation}>
      {artifactId !== undefined && <ClaimNote artifactId={artifactId} class="ml-2 flex items-center gap-1" />}
      <Cmd id="undo" label={copy.common.undo} icon={<Undo2 size={18} />} />
      <Cmd id="redo" label={copy.common.redo} icon={<Redo2 size={18} />} />
      <Sep />
      <AddSlide />
      <Cmd id="deleteSlide" label={copy.editor.slides.deleteSlide} icon={<Trash2 size={18} />} />
      <Sep />
      <FontSize />
      <Cmd id="bold" label={copy.editor.format.bold} icon={<Bold size={18} />} />
      <Cmd id="italic" label={copy.editor.format.italic} icon={<Italic size={18} />} />
      <Cmd id="underline" label={copy.editor.format.underline} icon={<Underline size={18} />} />
      <TextColor />
      <Align />
      <Sep />
      <Insert />
      <Sep />
      <Background apply={setBackground} />
      {comment && (
        <>
          <Sep />
          <IconButton label={copy.editor.slides.comment} active={isPlacingPin.value} onClick={togglePlacing}>
            <MessageSquarePlus size={18} />
          </IconButton>
        </>
      )}
    </div>
  );
}
