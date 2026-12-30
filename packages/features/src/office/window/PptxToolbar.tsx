import { ClaimNote, cn } from '@mempengy/feature-api/renderer';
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
} from 'lucide-react';
import type { ReactNode, SyntheticEvent } from 'react';
import { usePptxCommand, type PptxCommandId } from '@betteroffice/pptx-react';
import { runCommand } from './run-command';
import type { PaneProps } from './types';
import { Button } from '@mempengy/ui/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@mempengy/ui/components/ui/popover';
import { Separator } from '@mempengy/ui/components/ui/separator';
import { Tip } from '@mempengy/ui/components/ui/tooltip';
import { copy } from '@mempengy/shared/feature-api/shared';
import { copy as officeCopy } from '@mempengy/shared/features/office/copy';

/** Colours offered for a slide background; anything else comes from the colour field. `null` goes back to the deck's own. */
export const BACKGROUNDS: { name: string; rgb: string | null }[] = [
  { name: officeCopy.slides.background.deck, rgb: null },
  { name: officeCopy.slides.background.white, rgb: 'FFFFFF' },
  { name: officeCopy.slides.background.warmGray, rgb: 'F1EFEA' },
  { name: officeCopy.slides.background.sand, rgb: 'F5EBDD' },
  { name: officeCopy.slides.background.sky, rgb: 'E3EEFB' },
  { name: officeCopy.slides.background.mint, rgb: 'E4F3EA' },
  { name: officeCopy.slides.background.charcoal, rgb: '26262B' }
];
const TEXT_COLORS = ['#111111', '#6B6B6B', '#C0392B', '#E67E22', '#D4A017', '#2E8B57', '#2F6FED', '#8E44AD'];
const SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 36, 44, 60, 72];

/** Keeps the editor's text selection: a click on a button must not move focus out of the slide. */
const keepFocus = (e: SyntheticEvent) => e.preventDefault();

type IconBtn = { label: string; onClick?: () => void; disabled?: boolean; active?: boolean; children: ReactNode };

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
        className={cn('size-9', active && 'bg-accent text-foreground')}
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
  icon: ReactNode;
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
      <Tip label={officeCopy.editor.fontSize}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={!size.state.enabled}
            onMouseDown={keepFocus}
            aria-label={officeCopy.editor.fontSize}
            className="h-9 gap-0.5 px-1.5 tabular-nums text-foreground"
          >
            {size.state.value ?? '–'}
            <ChevronDown size={13} className="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent className="w-20 p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="grid max-h-60 gap-0.5 overflow-auto">
          {SIZES.map((fontSize) => (
            <Button
              key={fontSize}
              variant="ghost"
              size="sm"
              onMouseDown={keepFocus}
              onClick={() => void runCommand(size.execute({ points: fontSize }))}
              className={cn('justify-start', size.state.value === fontSize && 'bg-accent text-foreground')}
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
    className={cn('size-6 cursor-pointer rounded-md border border-scrim/15 p-0', selected && 'ring-2 ring-ring ring-offset-1')}
    style={{ background: color ?? 'repeating-linear-gradient(45deg,#fff 0 4px,#e5e7eb 4px 8px)' }}
  />
);

function TextColor() {
  const command = usePptxCommand('textColor');
  const cur = (command.state.value ?? '').toString().toLowerCase();

  return (
    <Popover>
      <Tip label={officeCopy.editor.textColor}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={!command.state.enabled}
            onMouseDown={keepFocus}
            aria-label={officeCopy.editor.textColor}
            className="size-9"
          >
            <span className="flex flex-col items-center gap-px">
              <Palette size={18} />
              <span className="h-0.5 w-4 rounded" style={{ background: cur || 'currentColor' }} />
            </span>
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent className="w-auto p-2" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="flex flex-wrap gap-1.5" style={{ width: 4 * 30 }}>
          {TEXT_COLORS.map((col) => (
            <Swatch key={col} color={col} label={col} selected={cur === col.toLowerCase()} onClick={() => void runCommand(command.execute({ color: col }))} />
          ))}
        </div>
        <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          {officeCopy.editor.custom}
          <input type="color" value={cur || '#111111'} onChange={(e) => void runCommand(command.execute({ color: (e.target as HTMLInputElement).value }))} />
        </label>
      </PopoverContent>
    </Popover>
  );
}

function Align() {
  const command = usePptxCommand('alignment');
  const items = [
    ['l', officeCopy.editor.alignLeft, AlignLeft],
    ['ctr', officeCopy.editor.center, AlignCenter],
    ['r', officeCopy.editor.alignRight, AlignRight],
    ['just', officeCopy.editor.justify, AlignJustify]
  ] as const;
  const Current = (items.find(([value]) => value === command.state.value) ?? items[0])[2];

  return (
    <Popover>
      <Tip label={officeCopy.editor.alignment}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={!command.state.enabled}
            onMouseDown={keepFocus}
            aria-label={officeCopy.editor.alignment}
            className="size-9"
          >
            <Current size={18} />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent className="w-auto p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="flex gap-0.5">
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
    ['textBox', officeCopy.slides.textBox, Type],
    ['shape:rect', officeCopy.slides.rectangle, Square],
    ['shape:ellipse', officeCopy.slides.ellipse, Circle]
  ] as const;
  const armed = items.some(([value]) => command.state.value === value);

  return (
    <Popover>
      <Tip label={officeCopy.slides.insert}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            onMouseDown={keepFocus}
            aria-label={officeCopy.slides.insert}
            className={cn('h-9 gap-0.5 px-1.5', armed && 'bg-accent text-foreground')}
          >
            <Shapes size={18} />
            <ChevronDown size={13} className="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent className="w-auto p-1" align="center" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="flex gap-0.5">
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
          <IconButton label={officeCopy.slides.image} disabled={!img.state.enabled} onClick={() => void runCommand(img.execute())}>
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
    <div className="flex items-center">
      <IconButton label={officeCopy.slides.newSlide} disabled={!command.state.enabled} onClick={() => void runCommand(command.execute({}))}>
        <Plus size={18} />
      </IconButton>
      <Popover>
        <Tip label={officeCopy.slides.newLayout}>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={!command.state.enabled}
              onMouseDown={keepFocus}
              aria-label={officeCopy.slides.newLayout}
              className="h-9 w-6 px-0"
            >
              <ChevronDown size={14} />
            </Button>
          </PopoverTrigger>
        </Tip>
        <PopoverContent className="w-48" align="start" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
          <div className="grid max-h-72 gap-0.5 overflow-auto">
            {layouts.map((option) => (
              <Button
                key={option.label}
                variant="ghost"
                size="sm"
                disabled={!option.state.enabled}
                onMouseDown={keepFocus}
                onClick={() => void runCommand(command.execute(option.args))}
                className={cn('justify-start', option.state.active === true && 'bg-accent text-foreground')}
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
      <Tip label={officeCopy.slides.slideBackground}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" onMouseDown={keepFocus} aria-label={officeCopy.slides.slideBackground} className="size-9">
            <PaintBucket size={18} />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent className="w-auto p-2" align="end" side="top" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="mb-1.5 text-xs text-muted-foreground">{officeCopy.slides.slideBackground}</div>
        <div className="flex flex-wrap gap-1.5" style={{ width: 4 * 30 }}>
          {BACKGROUNDS.map((background) => (
            <Swatch key={background.name} color={background.rgb && `#${background.rgb}`} label={background.name} onClick={() => apply(background.rgb)} />
          ))}
        </div>
        <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          {officeCopy.editor.custom}
          <input type="color" defaultValue="#f1efea" onChange={(e) => apply((e.target as HTMLInputElement).value.slice(1).toUpperCase())} />
        </label>
      </PopoverContent>
    </Popover>
  );
}

const Sep = () => <Separator orientation="vertical" className="mx-1.5 h-6" />;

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
    <div className="flex items-center gap-0.5 whitespace-nowrap px-1 py-0" role="toolbar" aria-label={officeCopy.slides.presentation}>
      {artifactId !== undefined && <ClaimNote artifactId={artifactId} className="ml-2 flex items-center gap-1" />}
      <Cmd id="undo" label={copy.common.undo} icon={<Undo2 size={18} />} />
      <Cmd id="redo" label={copy.common.redo} icon={<Redo2 size={18} />} />
      <Sep />
      <AddSlide />
      <Cmd id="deleteSlide" label={officeCopy.slides.deleteSlide} icon={<Trash2 size={18} />} />
      <Sep />
      <FontSize />
      <Cmd id="bold" label={copy.editor.format.bold} icon={<Bold size={18} />} />
      <Cmd id="italic" label={copy.editor.format.italic} icon={<Italic size={18} />} />
      <Cmd id="underline" label={officeCopy.underline} icon={<Underline size={18} />} />
      <TextColor />
      <Align />
      <Sep />
      <Insert />
      <Sep />
      <Background apply={setBackground} />
      {comment && (
        <>
          <Sep />
          <IconButton label={officeCopy.slides.comment} active={isPlacingPin.value} onClick={togglePlacing}>
            <MessageSquarePlus size={18} />
          </IconButton>
        </>
      )}
    </div>
  );
}
