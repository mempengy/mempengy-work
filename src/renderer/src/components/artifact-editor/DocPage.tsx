import { FormattingToolbarController } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/shadcn';
import type { Actor } from '../../../../shared/actor';
import { copy } from '../../../../themes/active';
import { docList } from '../../docs';
import { ClaimGlow } from '../../actors/ClaimGlow';
import { ClaimNote } from '../../actors/ClaimNote';
import { ArtifactMeta } from '../ArtifactMeta';
import { DocSideMenu } from '../DocSideMenu';
import { DocSlashMenu } from '../DocSlashMenu';
import { FileToolbar } from '../DocFormatBar';
import { blockTitleBreak, joinTitleLines } from '../doc-editor/title';
import { ArtifactMentions } from '../doc-artifact-links';
import { cn } from '@/lib/utils';
import { ChangeMarks } from './ChangeMarks';
import type { DocEditor } from './use-doc-content';
import type { DocLayout } from './use-doc-layout';

type Props = {
  editor: DocEditor;
  layout: DocLayout;
  docId: number;
  dark: boolean;
  has: boolean;
  who: Actor;
  isRailShown: boolean;
  onChange: () => void;
};

/** Puts a title back at the top, named as the document is, ready to edit. */
function addTitle(editor: DocEditor, docId: number) {
  const named = docList.value.find((doc) => doc.id === docId)?.title ?? '';
  const name = named === copy.system.artifacts.untitled ? '' : named;
  const [title] = editor.insertBlocks([{ type: 'heading', props: { level: 1 }, content: name }], editor.document[0], 'before');
  editor.setTextCursorPosition(title, 'end');
  editor.focus();
}

/** The author line, under the title when the document starts with one, or else under the offer to add one. */
function Byline({ byline, editor, docId }: { byline: DocLayout['byline']; editor: DocEditor; docId: number }) {
  if (byline) {
    return (
      <div class="absolute z-[1] flex select-none" style={{ top: byline.top, left: byline.left, width: byline.width }}>
        <ArtifactMeta docId={docId} />
      </div>
    );
  }

  return (
    <div class="mb-[42px] flex flex-col items-start gap-1.5 px-[clamp(28px,6cqw,52px)]">
      {/* Fades in late, so that it does not flash while a document that has a title is still being laid out. */}
      <button
        type="button"
        class="select-none text-[24px] font-semibold leading-tight text-muted-foreground/40 transition-colors hover:text-muted-foreground [animation:fade-in_0.2s_0.3s_both]"
        onClick={() => addTitle(editor, docId)}
      >
        {copy.editor.doc.addTitle}
      </button>
      <ArtifactMeta docId={docId} />
    </div>
  );
}

/** The scrolling page: the editor and what is drawn over its text. */
export function DocPage({ editor, layout, docId, dark, has, who, isRailShown, onChange }: Props) {
  const { scroller, body, manual, fresh, outline } = layout;
  const { picked } = outline;
  const takeOver = () => {
    manual.current = true;
    picked.current = false;
  };

  return (
    <div
      ref={scroller}
      onWheel={takeOver}
      onTouchMove={takeOver}
      onKeyDown={takeOver}
      onKeyDownCapture={(e) => blockTitleBreak(editor, e)}
      onPointerDown={() => (picked.current = false)}
      onScroll={() => (fresh.current.size ? layout.measure() : outline.follow(outline.headings))}
      class={cn('scroll-y @container h-full transition-opacity duration-300', !has && 'pointer-events-none opacity-0', isRailShown && 'pl-52')}
    >
      {has && (
        <div class="mx-auto flex max-w-[620px] justify-end">
          <ClaimNote artifactId={docId} />
        </div>
      )}
      <div ref={body} class="relative mx-auto max-w-[620px] select-text py-8" style={{ '--title-placeholder': JSON.stringify(copy.editor.doc.addTitle) }}>
        {has && <ClaimGlow artifactId={docId} body={body} />}
        {has && <Byline byline={layout.byline} editor={editor} docId={docId} />}
        <BlockNoteView
          editor={editor}
          theme={dark ? 'dark' : 'light'}
          className="pengy-editor"
          onChange={() => {
            joinTitleLines(editor);
            onChange();
          }}
          formattingToolbar={false}
          sideMenu={false}
          slashMenu={false}
        >
          <DocSideMenu />
          <DocSlashMenu />
          <ArtifactMentions current={docId} />
          <FormattingToolbarController formattingToolbar={FileToolbar} />
        </BlockNoteView>
        <ChangeMarks marks={layout.marks} spots={layout.spots} who={who} />
      </div>
    </div>
  );
}
