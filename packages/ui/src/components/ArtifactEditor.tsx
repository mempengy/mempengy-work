import { useCreateBlockNote } from '@blocknote/react';
import '@blocknote/shadcn/style.css';
import { useEffect } from 'react';

import { statusOf } from '@/agent';
import { api } from '@/api';
import { findClaimElement } from '../actors/ClaimGlow';
import type { Claim } from '../chat-slots';
import { AwayButton } from './artifact-editor/ChangeMarks';
import { DocBanners } from './artifact-editor/DocBanners';
import { DocHeader } from './artifact-editor/DocHeader';
import { DocPage } from './artifact-editor/DocPage';
import { FindReplaceBar } from './artifact-editor/FindReplaceBar';
import { HistoryMenu } from './artifact-editor/HistoryMenu';
import { OutlinePanels } from './artifact-editor/OutlinePanels';
import { useClaimLock } from './artifact-editor/use-claim-lock';
import { useCommentsDock } from './artifact-editor/use-comments-dock';
import { useCursorHold } from './artifact-editor/use-cursor-hold';
import { useDocContent, type DocContent } from './artifact-editor/use-doc-content';
import { useDocLayout, useLayoutWatch } from './artifact-editor/use-doc-layout';
import { useDocLoad } from './artifact-editor/use-doc-load';
import { useDocSave } from './artifact-editor/use-doc-save';
import { useDraftSection } from './artifact-editor/use-draft-section';
import { useFindReplace } from './artifact-editor/use-find-replace';
import { useOutlinePanels } from './artifact-editor/use-outline-panels';
import { DocFormatBar } from './DocFormatBar';
import { CommentColumn, CommentsLayer, CommentsPanel, ResolvedPill } from './doc-comments';
import { useAnimatedPresence } from './ui/motion';
import { editorDark, schema } from './doc-editor/schema';
import { artifactTick, flushEditors, readOnlyDocs } from './editor-state';
import { usePaneThreadId } from '@/pane-context';
import { usePaneView } from '@/components/pane-view';

/** Goes back to an earlier version and shows it. */
async function restoreVersion(content: DocContent, id: string | null, docId: number, versionId: number) {
  if (!id) {
    return;
  }

  await flushEditors(); // so it is in the history too
  const restored = await api.artifacts.restore(id, docId, versionId);
  content.sync.current.text = '';
  await content.show(restored);
}

/** Scrolls the document smoothly to the DOM element held by `claim`. */
function scrollToClaim(layout: ReturnType<typeof useDocLayout>, claim: Claim) {
  const targetElement = findClaimElement(layout.body.current, claim);
  if (!targetElement) {
    return;
  }

  layout.manual.current = true;
  targetElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/** Shows one document, the one in the active tab. Switching tabs swaps the content; unsaved typing is saved first. */
export function ArtifactEditor({ dark, docId }: { dark: boolean; docId: number }) {
  const view = usePaneView();
  const { loadComments } = view.comments;
  editorDark.value = dark;
  const editor = useCreateBlockNote({ schema });
  const id = usePaneThreadId();
  const tick = artifactTick.value;
  const layout = useDocLayout();
  const content = useDocContent(editor, layout);
  const { has, who } = content;
  const isReadOnly = readOnlyDocs.value.has(docId);

  useDraftSection({ editor, content, layout, id, docId });
  useDocLoad({ content, layout, id, docId, tick });
  useEffect(() => void loadComments(id, docId), [id, docId, tick, loadComments]);
  const onSaveChange = useDocSave({ content, id, docId });
  const findReplace = useFindReplace({ editor, layout, has, docId, tick, isReadOnly });
  const onChange = () => {
    onSaveChange();
    findReplace.notifyChange();
  };

  useLayoutWatch(layout, id, docId);
  useCursorHold({ editor, wrap: layout.wrap, id, docId, isOff: isReadOnly || !has });
  const claimLock = useClaimLock({ editor, threadId: id, docId, has });
  const isRailShown = useOutlinePanels(layout, has, id, docId);
  const isColumnShown = useCommentsDock(layout.width);
  const columnPresence = useAnimatedPresence(has && isColumnShown);

  return (
    <div className="flex h-full flex-col">
      <DocHeader docId={docId} onJumpToClaim={(claim) => scrollToClaim(layout, claim)} />
      <div ref={layout.wrap} className="relative min-h-0 flex-1">
        <DocBanners
          has={has}
          saveError={content.saveError}
          pending={content.pending}
          isWriting={statusOf(id ?? null) === 'running'}
          blockedClaim={claimLock.blockedClaim}
        />
        <DocPage
          editor={editor}
          content={content}
          layout={layout}
          docId={docId}
          dark={dark}
          onChange={onChange}
          isReadOnly={isReadOnly}
          isPageLocked={claimLock.isPageLocked}
          lockedBlockIds={claimLock.lockedBlockIds}
        >
          {columnPresence.mounted && (
            <CommentColumn id={id} doc={docId} root={layout.body} state={columnPresence.state} onAnimationEnd={columnPresence.onAnimationEnd} />
          )}
        </DocPage>
        {has && layout.away && <AwayButton away={layout.away} who={who} body={layout.body} />}
        {has && (
          <CommentsLayer
            id={id}
            doc={docId}
            root={layout.body}
            wrap={layout.wrap}
            format={isReadOnly ? undefined : (hold, room) => <DocFormatBar editor={editor} hold={hold} room={room} />}
          />
        )}
        <OutlinePanels outline={layout.outline} isRailShown={isRailShown} docId={docId} />
        {has && <CommentsPanel id={id} doc={docId} root={layout.body} />}
        {has && isColumnShown && <ResolvedPill id={id} doc={docId} root={layout.body} />}
        <HistoryMenu
          id={id}
          docId={docId}
          isReadOnly={isReadOnly}
          onRestore={(versionId) => {
            view.historyOpen.value = false;

            return restoreVersion(content, id, docId, versionId);
          }}
        />
        <FindReplaceBar findReplace={findReplace} />
      </div>
    </div>
  );
}
