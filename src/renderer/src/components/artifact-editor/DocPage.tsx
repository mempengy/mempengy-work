import { FormattingToolbarController } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/shadcn';
import type { Actor } from '../../../../shared/actor';
import { ClaimGlow } from '../../huddle/components/ClaimGlow';
import { ClaimNote } from '../../huddle/components/ClaimNote';
import { ArtifactMeta } from '../ArtifactMeta';
import { DocSideMenu } from '../DocSideMenu';
import { FileToolbar } from '../DocFormatBar';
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

/** The author line, under the title when the document starts with one. */
function Byline({ byline, docId }: { byline: DocLayout['byline']; docId: number }) {
  if (byline) {
    return (
      <div class="absolute z-[1] flex select-none" style={{ top: byline.top, left: byline.left, width: byline.width }}>
        <ArtifactMeta docId={docId} />
      </div>
    );
  }

  return (
    <div class="mb-2 flex px-[clamp(28px,6cqw,52px)]">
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
      onPointerDown={() => (picked.current = false)}
      onScroll={() => (fresh.current.size ? layout.measure() : outline.follow(outline.headings))}
      class={cn('scroll-y @container h-full transition-opacity duration-300', !has && 'pointer-events-none opacity-0', isRailShown && 'pl-52')}
    >
      {has && (
        <div class="mx-auto flex max-w-[660px] justify-end">
          <ClaimNote artifactId={docId} />
        </div>
      )}
      <div ref={body} class="relative mx-auto max-w-[660px] select-text py-8">
        {has && <ClaimGlow artifactId={docId} body={body} />}
        {has && <Byline byline={layout.byline} docId={docId} />}
        <BlockNoteView editor={editor} theme={dark ? 'dark' : 'light'} className="pengy-editor" onChange={onChange} formattingToolbar={false} sideMenu={false}>
          <DocSideMenu />
          <ArtifactMentions current={docId} />
          <FormattingToolbarController formattingToolbar={FileToolbar} />
        </BlockNoteView>
        <ChangeMarks marks={layout.marks} spots={layout.spots} who={who} />
      </div>
    </div>
  );
}
