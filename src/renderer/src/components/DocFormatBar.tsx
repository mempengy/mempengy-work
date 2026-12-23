import { FormattingToolbar, useBlockNoteEditor, useSelectedBlocks, type FormattingToolbarProps } from '@blocknote/react';
import { Bold, Check, ChevronDown, Code, Italic, Link, Strikethrough, Unlink } from 'lucide-preact';
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { cn } from '@/lib/utils';
import type { Room } from './doc-comments';
import { useDismiss } from './ui/use-dismiss';
import { copy } from '../../../themes/active';

// Only what a document keeps when saved as Markdown: underline, colour and alignment would be lost.
const STYLES = [
  { style: 'bold', label: copy.editor.format.bold, icon: Bold },
  { style: 'italic', label: copy.editor.format.italic, icon: Italic },
  { style: 'strike', label: copy.editor.format.strike, icon: Strikethrough },
  { style: 'code', label: copy.editor.format.code, icon: Code }
] as const;

const TYPES: { label: string; type: string; props?: { level: number } }[] = [
  { label: copy.editor.format.text, type: 'paragraph' },
  { label: copy.editor.format.h1, type: 'heading', props: { level: 1 } },
  { label: copy.editor.format.h2, type: 'heading', props: { level: 2 } },
  { label: copy.editor.format.h3, type: 'heading', props: { level: 3 } },
  { label: copy.editor.format.bullets, type: 'bulletListItem' },
  { label: copy.editor.format.numbers, type: 'numberedListItem' },
  { label: copy.editor.format.checklist, type: 'checkListItem' },
  { label: copy.editor.format.quote, type: 'quote' }
];

const button = 'flex h-7 min-w-7 items-center justify-center rounded-md transition-colors hover:bg-accent';

interface Block {
  id: string;
  type: string;
  content?: unknown;
  props: object;
}

/** What the bar asks of the editor. The editor's own type depends on the whole block schema. */
interface FormatEditor {
  document: Block[];
  getSelection(): { blocks: Block[] } | undefined;
  getTextCursorPosition(): { block: Block };
  getActiveStyles(): object;
  getSelectedLinkUrl(): string | undefined;
  focus(): void;
  createLink(url: string): void;
  deleteLink(): void;
  toggleStyles(styles: Record<string, boolean>): void;
  // `never`: the real parameter is a union over every block type, which a plain type name cannot satisfy.
  updateBlock(block: Block, update: never): unknown;
}

const levelOf = (block: Block) => (block.props as { level?: number }).level;

type BlockType = (typeof TYPES)[number];

/** Where a menu hangs off the bar. */
interface Placement {
  class: string;
  'data-state': string;
  'data-side': string;
}

function StyleButtons({ editor, onChange }: { editor: FormatEditor; onChange: () => void }) {
  const active = editor.getActiveStyles() as Record<string, unknown>;

  return (
    <>
      {STYLES.map(({ style, label, icon: Icon }) => (
        <button
          key={style}
          class={cn(button, !!active[style] && 'bg-accent text-primary')}
          title={label}
          aria-label={label}
          aria-pressed={!!active[style]}
          onClick={() => {
            editor.toggleStyles({ [style]: true });
            onChange();
          }}
        >
          <Icon size={14} />
        </button>
      ))}
    </>
  );
}

function TypeMenu({ placement, current, onPick }: { placement: Placement; current: BlockType | undefined; onPick: (type: BlockType) => void }) {
  return (
    <div data-popover="block-type" {...placement}>
      <div class="grid grid-cols-2 gap-0.5">
        {TYPES.map((type) => (
          <button key={type.label} class={cn(button, 'justify-between gap-2 px-2')} onClick={() => onPick(type)}>
            {type.label} {type === current && <Check size={12} />}
          </button>
        ))}
      </div>
    </div>
  );
}

interface LinkFieldProps {
  placement: Placement;
  editor: FormatEditor;
  url: string;
  field: RefObject<HTMLInputElement | null>;
  onUrl: (url: string) => void;
  onClose: () => void;
  /** Closes the field and gives focus back to the document. */
  onDone: () => void;
}

function LinkField({ placement, editor, url, field, onUrl, onClose, onDone }: LinkFieldProps) {
  const unlink = () => {
    editor.focus();
    editor.deleteLink();
    onClose();
  };

  const link = () => {
    const to = url.trim();
    editor.focus();
    if (to) {
      editor.createLink(/^[a-z][a-z0-9+.-]*:/i.test(to) ? to : `https://${to}`);
    }

    onClose();
  };

  return (
    <div {...placement}>
      <div class="flex h-8 items-center gap-2 rounded-md border border-transparent bg-muted pl-2.5 pr-[3px] transition-colors focus-within:border-foreground/20 focus-within:bg-background">
        <Link size={13} class="shrink-0 text-muted-foreground" aria-hidden />
        <input
          ref={field}
          value={url}
          placeholder={copy.editor.format.pasteLink}
          aria-label={copy.editor.format.linkAddress}
          class="h-full min-w-0 flex-1 bg-transparent text-[13px] font-normal caret-primary outline-none placeholder:text-muted-foreground"
          onInput={(e) => onUrl((e.target as HTMLInputElement).value)}
          onBlur={onClose}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape') {
              return;
            }

            // Focus goes back to the document while the key is still down, where it would overwrite the selection.
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Enter') {
              link();
            } else {
              onDone();
            }
          }}
        />
        {editor.getSelectedLinkUrl() && (
          <button
            class="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            title={copy.editor.format.removeLink}
            aria-label={copy.editor.format.removeLink}
            onClick={unlink}
          >
            <Unlink size={13} />
          </button>
        )}
        <button
          class="h-6 shrink-0 rounded-sm bg-primary px-2.5 text-primary-foreground hover:opacity-90 disabled:bg-transparent disabled:text-muted-foreground/60"
          disabled={!url.trim()}
          onClick={link}
        >
          {copy.editor.format.apply}
        </button>
      </div>
    </div>
  );
}

interface BarRowProps {
  editor: FormatEditor;
  current: BlockType | undefined;
  menu: 'type' | 'link' | null;
  onType: () => void;
  onLink: () => void;
  onStyle: () => void;
}

/** The buttons: block type, text styles, link. */
function BarRow({ editor, current, menu, onType, onLink, onStyle }: BarRowProps) {
  return (
    <div class="-mx-1 mb-1 flex items-center justify-center gap-0.5 border-b px-1 pb-1">
      {current && (
        <button
          data-popover="block-type"
          class={cn(button, 'w-[116px] justify-between gap-1 px-2', menu === 'type' && 'bg-accent')}
          aria-expanded={menu === 'type'}
          onClick={onType}
        >
          <span class="truncate">{current.label}</span> <ChevronDown size={12} class={cn('shrink-0 transition-transform', menu === 'type' && 'rotate-180')} />
        </button>
      )}
      <StyleButtons editor={editor} onChange={onStyle} />
      <button
        class={cn(button, (menu === 'link' || editor.getSelectedLinkUrl()) && 'bg-accent text-primary')}
        title={copy.editor.format.link}
        aria-label={copy.editor.format.link}
        aria-expanded={menu === 'link'}
        onClick={onLink}
      >
        <Link size={14} />
      </button>
    </div>
  );
}

/** The title names the document: selected alone, it takes no styles and stays a title. */
const isTitleOnly = (editor: FormatEditor, blocks: Block[]) =>
  blocks.length === 1 && blocks[0].id === editor.document[0]?.id && blocks[0].type === 'heading' && levelOf(blocks[0]) === 1;

/** Where a menu of this height goes. Menus hang off the bar instead of growing it, so no button moves under the pointer. */
function hangMenu(height: number, room: Room): Placement {
  const up = room.below < height && room.above > room.below;

  return {
    class: cn('popover-motion absolute inset-x-0 rounded-lg border bg-popover p-1 shadow-popover', up ? 'bottom-full mb-1.5' : 'top-full mt-1.5'),
    'data-state': 'open',
    'data-side': up ? 'top' : 'bottom'
  };
}

/** The formatting row of the bar on a text selection. `hold` keeps the bar up while the link field has focus. */
export function DocFormatBar({ editor, hold, room }: { editor: FormatEditor; hold: (held: boolean) => void; room: Room }) {
  const [menu, setMenu] = useState<'type' | 'link' | null>(null);
  const [url, setUrl] = useState('');
  const [, redraw] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  // autoFocus does nothing for a field added after the page loaded, and typing would then replace the selected text.
  useEffect(() => {
    if (menu === 'link') {
      field.current?.focus();
    }
  }, [menu]);
  const blocks = editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
  useDismiss(menu === 'type', 'block-type', () => setMenu(null));
  if (isTitleOnly(editor, blocks)) {
    return null;
  }

  // Code blocks and custom blocks take no styles.
  if (blocks.some((block) => block.type === 'codeBlock' || block.content === undefined)) {
    return null;
  }

  const current = TYPES.find((type) => type.type === blocks[0].type && (!type.props || type.props.level === levelOf(blocks[0])));
  const close = () => {
    setMenu(null);
    hold(false);
  };

  /** Leaves the link field. Focus goes back first: that restores the selection, which is what keeps the bar up. */
  const leaveLink = () => {
    editor.focus();
    close();
  };

  const openType = () => {
    if (menu === 'link') {
      leaveLink();
    }

    setMenu(menu === 'type' ? null : 'type');
  };

  const openLink = () => {
    if (menu === 'link') {
      return leaveLink();
    }

    setUrl(editor.getSelectedLinkUrl() ?? '');
    setMenu('link');
    hold(true);
  };

  return (
    <div onMouseDown={(e) => (e.target as HTMLElement).tagName !== 'INPUT' && e.preventDefault()}>
      <BarRow editor={editor} current={current} menu={menu} onType={openType} onLink={openLink} onStyle={() => redraw((count) => count + 1)} />
      {menu === 'type' && (
        <TypeMenu
          placement={hangMenu(160, room)}
          current={current}
          onPick={(type) => {
            for (const block of blocks) {
              editor.updateBlock(block, { type: type.type, props: type.props } as never);
            }

            setMenu(null);
          }}
        />
      )}
      {menu === 'link' && (
        <LinkField placement={hangMenu(52, room)} editor={editor} url={url} field={field} onUrl={setUrl} onClose={close} onDone={leaveLink} />
      )}
    </div>
  );
}

/** BlockNote's own toolbar, kept for pictures and files only: the bar above covers text. */
export function FileToolbar(props: FormattingToolbarProps) {
  const editor = useBlockNoteEditor();
  const blocks = useSelectedBlocks(editor);
  const file = blocks.length === 1 && ['image', 'video', 'audio', 'file'].includes(blocks[0].type);

  return file ? <FormattingToolbar {...props} /> : null;
}
