import {
  createReactInlineContentSpec,
  SuggestionMenuController,
  useBlockNoteEditor,
  type DefaultReactSuggestionItem,
  type SuggestionMenuProps
} from '@blocknote/react';
import { FileText, LayoutGrid, Monitor, Workflow } from 'lucide-preact';

import { sortByUpdate, useDocs } from '@/docs';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import { cn } from '@/lib/utils';
import { officeMeta } from './rightpane/office-meta';
import { chip, CHIP } from '../../../shared/doc-chips';
import type { ArtifactKind, ArtifactSummary } from '../../../shared/ipc';
import { copy } from '../../../themes/active';
import { usePaneThreadId } from '@/pane-context';

const NOUN: Record<Exclude<ArtifactKind, 'office'>, string> = {
  doc: copy.editor.kind.document,
  flow: copy.editor.kind.flow,
  a2ui: copy.editor.kind.visual,
  html: copy.editor.kind.canvas
};
const ICON = { doc: FileText, flow: Workflow, a2ui: LayoutGrid, html: Monitor };

const look = (kind: ArtifactKind, format?: ArtifactSummary['format']) =>
  kind === 'office' ? { noun: officeMeta(format).noun, Icon: officeMeta(format).icon } : { noun: NOUN[kind] ?? NOUN.doc, Icon: ICON[kind] ?? FileText };

function Chip({ artifactId, kind, title }: { artifactId: number; kind: ArtifactKind; title: string }) {
  const thread = usePaneThreadId();
  const docs = useDocs();
  const artifact = docs.find((candidate) => candidate.id === artifactId);
  const missing = !artifact && docs.length > 0;
  const { noun, Icon } = look(artifact?.kind ?? kind, artifact?.format);
  const name = artifact?.title || title || `${noun} #${artifactId}`;
  const open = () => {
    if (!thread || !artifact) {
      return;
    }

    openTab(thread, { kind: artifact.kind, id: artifact.id });
    setPane(thread, true);
  };

  return (
    <span
      role="link"
      title={missing ? copy.editor.link.missing(artifactId) : copy.editor.link.open(name)}
      onClick={open}
      class={cn('pengy-chip', missing && 'pengy-chip-missing')}
    >
      <Icon size={13} />
      {name}
    </span>
  );
}

export const ArtifactLinkContent = createReactInlineContentSpec(
  { type: CHIP, propSchema: { artifactId: { default: '' }, kind: { default: 'doc' }, title: { default: '' } }, content: 'none' },
  { render: ({ inlineContent: { props } }) => <Chip artifactId={Number(props.artifactId)} kind={props.kind as ArtifactKind} title={props.title} /> }
);

interface Item extends DefaultReactSuggestionItem {
  artifact: ArtifactSummary;
}

function Menu({ items, selectedIndex, onItemClick }: SuggestionMenuProps<Item>) {
  const docs = useDocs();

  return (
    <div class="bn-suggestion-menu pengy-mentions" id="bn-suggestion-menu" role="listbox">
      {!items.length && (
        <div class="px-2 py-1.5 text-[13px] text-muted-foreground">{docs.length > 1 ? copy.editor.link.noneFound : copy.editor.link.nothing}</div>
      )}
      {items.map((item, i) => (
        <button
          key={item.artifact.id}
          id={`bn-suggestion-menu-item-${i}`}
          type="button"
          role="option"
          aria-selected={i === selectedIndex}
          ref={(el) => {
            if (i === selectedIndex) {
              el?.scrollIntoView({ block: 'nearest' });
            }
          }}
          // Keeps the cursor in the text, where the link goes.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onItemClick?.(item)}
          class={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]', i === selectedIndex && 'bg-accent')}
        >
          <span class="shrink-0 text-muted-foreground">{item.icon}</span>
          <span class="min-w-0 flex-1 truncate text-foreground">{item.title}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{item.subtext}</span>
        </button>
      ))}
    </div>
  );
}

/** Where the cursor is when "@" is typed. */
interface Typing {
  selection: {
    $from: {
      parent: { type: { spec: { code?: boolean } }; textBetween(from: number, to: number, block?: string, leaf?: string): string };
      parentOffset: number;
    };
  };
}

/** The parts of the editor the menu writes through: the schema's own types stay with the editor. */
interface Writer {
  getTextCursorPosition(): { block: { type: string; content?: unknown } };
  updateBlock(block: unknown, update: unknown): unknown;
  insertInlineContent(content: unknown[]): void;
}

/** Cards for the visual kinds when they have a line to themselves, which is how a saved document reads back anyway. */
const CARD: Partial<Record<ArtifactKind, [type: string, idProp: string]>> = {
  flow: ['flowLink', 'flowId'],
  a2ui: ['a2uiLink', 'a2uiId'],
  html: ['htmlLink', 'htmlId']
};

function insert(editor: Writer, artifact: ArtifactSummary) {
  const { block } = editor.getTextCursorPosition();
  const card = CARD[artifact.kind];
  if (card && block.type === 'paragraph' && Array.isArray(block.content) && !block.content.length) {
    editor.updateBlock(block, { type: card[0], props: { [card[1]]: String(artifact.id), title: artifact.title } });

    return;
  }

  editor.insertInlineContent([chip(artifact.kind, artifact.id, artifact.title), ' ']);
}

/** The "@" menu: links to the other artifacts of this chat. `current` is the document being edited. */
export function ArtifactMentions({ current }: { current: number }) {
  const editor = useBlockNoteEditor() as unknown as Writer;
  const docs = useDocs();
  const getItems = async (query: string): Promise<Item[]> => {
    const want = query.trim().toLowerCase();

    return sortByUpdate(docs)
      .filter((artifact) => artifact.id !== current && artifact.title.toLowerCase().includes(want))
      .map((artifact) => {
        const { noun, Icon } = look(artifact.kind, artifact.format);

        return { artifact, title: artifact.title, subtext: noun, icon: <Icon size={14} />, onItemClick: () => insert(editor, artifact) };
      });
  };

  // Only where a word starts, so an email address does not open it; never in code.
  const shouldOpen = (tr: Typing) => {
    const { $from } = tr.selection;
    if ($from.parent.type.spec.code) {
      return false;
    }

    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');

    return !before || /\s$/.test(before);
  };

  return <SuggestionMenuController triggerCharacter="@" getItems={getItems} suggestionMenuComponent={Menu} shouldOpen={shouldOpen} />;
}
