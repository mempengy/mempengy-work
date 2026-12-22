import { useCreateBlockNote } from '@blocknote/react';
import '@blocknote/shadcn/style.css';
import { useEffect } from 'preact/hooks';
import { activeId } from '@/state';
import { stateOf } from '@/agent';
import { api } from '@/api';
import { AwayButton } from './artifact-editor/ChangeMarks';
import { DocBanners } from './artifact-editor/DocBanners';
import { DocPage } from './artifact-editor/DocPage';
import { HistoryMenu } from './artifact-editor/HistoryMenu';
import { OutlinePanels } from './artifact-editor/OutlinePanels';
import { useDocContent, type DocContent } from './artifact-editor/use-doc-content';
import { useDocLayout, useLayoutWatch } from './artifact-editor/use-doc-layout';
import { useDocLoad } from './artifact-editor/use-doc-load';
import { useDocSave } from './artifact-editor/use-doc-save';
import { useDraftSection } from './artifact-editor/use-draft-section';
import { useOutlinePanels } from './artifact-editor/use-outline-panels';
import { DocFormatBar } from './DocFormatBar';
import { CommentsLayer, CommentsPanel, loadComments } from './doc-comments';
import { editorDark, schema } from './doc-editor/schema';
import { artifactTick, flushEditors, historyOpen } from './editor-state';

/** Goes back to an earlier version and shows it. */
async function restoreVersion(content: DocContent, id: string | null, docId: number, versionId: number) {
  if (!id) {
    return;
  }

  await flushEditors(); // so it is in the history too
  const restored = await api.artifacts.restore(id, docId, versionId);
  historyOpen.value = false;
  content.sync.current.text = '';
  await content.show(restored);
}

/** Shows one document, the one in the active tab. Switching tabs swaps the content; unsaved typing is saved first. */
export function ArtifactEditor({ dark, docId }: { dark: boolean; docId: number }) {
  editorDark.value = dark;
  const editor = useCreateBlockNote({ schema });
  const id = activeId.value;
  const tick = artifactTick.value;
  const layout = useDocLayout();
  const content = useDocContent(editor, layout);
  const { has, who } = content;

  useDraftSection({ editor, content, layout, id, docId });
  useDocLoad({ content, layout, id, docId, tick });
  useEffect(() => void loadComments(id, docId), [id, docId, tick]);
  const onChange = useDocSave({ editor, content, id, docId });
  useLayoutWatch(layout, id, docId);
  const isRailShown = useOutlinePanels(layout, has, id, docId);

  return (
    <div ref={layout.wrap} class="relative h-full">
      <DocBanners has={has} saveError={content.saveError} pending={content.pending} isWriting={stateOf(id ?? '').status === 'running'} />
      <DocPage editor={editor} layout={layout} docId={docId} dark={dark} has={has} who={who} isRailShown={isRailShown} onChange={onChange} />
      {has && layout.away && <AwayButton away={layout.away} who={who} body={layout.body} />}
      {has && (
        <CommentsLayer
          id={id}
          doc={docId}
          root={layout.body}
          wrap={layout.wrap}
          format={(hold, room) => <DocFormatBar editor={editor} hold={hold} room={room} />}
        />
      )}
      <OutlinePanels outline={layout.outline} isRailShown={isRailShown} />
      {has && <CommentsPanel id={id} doc={docId} root={layout.body} />}
      <HistoryMenu id={id} docId={docId} onRestore={(versionId) => restoreVersion(content, id, docId, versionId)} />
    </div>
  );
}
