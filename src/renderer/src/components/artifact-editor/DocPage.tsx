import { FormattingToolbarController } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/shadcn';
import { ClaimGlow } from '../../actors/ClaimGlow';
import { ClaimNote } from '../../actors/ClaimNote';
import { ArtifactMeta } from '../ArtifactMeta';
import { useRef } from 'preact/hooks';
import { DocSideMenu } from '../DocSideMenu';
import { DocSlashMenu } from '../DocSlashMenu';
import { FileToolbar } from '../DocFormatBar';
import { ArtifactMentions } from '../doc-artifact-links';
import { cn } from '@/lib/utils';
import { ChangeMarks } from './ChangeMarks';
import { DocTitle, leaveBodyUpwards } from './DocTitle';
import type { DocContent, DocEditor } from './use-doc-content';
import type { DocLayout } from './use-doc-layout';

type Props = {
  editor: DocEditor;
  content: DocContent;
  layout: DocLayout;
  docId: number;
  dark: boolean;
  isRailShown: boolean;
  onChange: () => void;
};

/** The scrolling page: the editor and what is drawn over its text. */
export function DocPage({ editor, content, layout, docId, dark, isRailShown, onChange }: Props) {
  const { has, who } = content;
  const titleField = useRef<HTMLDivElement>(null);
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
      onPointerDown={() => (picked.current = false)}
      onScroll={() => (fresh.current.size ? layout.measure() : outline.follow(outline.headings))}
      class={cn('scroll-y @container h-full transition-opacity duration-300', !has && 'pointer-events-none opacity-0', isRailShown && 'pl-52')}
    >
      {has && (
        <div class="mx-auto flex max-w-[620px] justify-end">
          <ClaimNote artifactId={docId} />
        </div>
      )}
      <div ref={body} class="relative mx-auto max-w-[620px] select-text py-8">
        {has && <ClaimGlow artifactId={docId} body={body} />}
        {has && (
          <>
            <DocTitle
              editor={editor}
              field={titleField}
              value={content.title.text ?? ''}
              onInput={(value) => {
                content.setTitle({ ...content.title, text: value });
                onChange();
              }}
            />
            <div data-unquotable class="mb-6 mt-0.5 flex px-[clamp(28px,6cqw,52px)]">
              <ArtifactMeta docId={docId} />
            </div>
          </>
        )}
        <div onKeyDownCapture={(e) => leaveBodyUpwards(editor, titleField.current, e)}>
          <BlockNoteView
            editor={editor}
            theme={dark ? 'dark' : 'light'}
            className="pengy-editor"
            onChange={onChange}
            formattingToolbar={false}
            sideMenu={false}
            slashMenu={false}
          >
            <DocSideMenu />
            <DocSlashMenu />
            <ArtifactMentions current={docId} />
            <FormattingToolbarController formattingToolbar={FileToolbar} />
          </BlockNoteView>
        </div>
        <ChangeMarks marks={layout.marks} spots={layout.spots} who={who} />
      </div>
    </div>
  );
}
