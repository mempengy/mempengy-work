import { placeOf } from '../../state/library';
import { Download, Eye, FolderOpen, Trash2 } from 'lucide-preact';
import { useRef, useState } from 'preact/hooks';
import { notice } from '@/state';
import { filesTick } from '@/agent';
import type { FileNode } from '../../../../shared/ipc';
import { forgetTab, layoutOf, openTab } from '@/tabs';
import { api } from '@/api';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu';
import { copy } from '../../../../themes/active';
import { renderSurface } from '../../surface';
import { downloadWorkspaceFile } from '../../transport/web-files';
import type { RowMenu } from './files-tree';

/** What can be done to a file or folder of the tree: preview, reveal and delete. */

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function reveal(node: FileNode, threadId: string | null) {
  if (!threadId) {
    return;
  }

  void api.files.reveal(node.path, threadId).catch((e) => {
    notice.value = errText(e);
  });
}

/** Closes the tabs that showed the deleted file, or anything under the deleted folder. */
function forgetTabsOf(threadId: string, node: FileNode) {
  const prefix = node.path.endsWith('/') ? node.path : `${node.path}/`;
  const layout = layoutOf(threadId);
  for (const tab of [...layout.open, ...layout.closed]) {
    if (tab.kind === 'workspaceFile' && (tab.id === node.path || (node.dir && tab.id.startsWith(prefix)))) {
      forgetTab(threadId, `file:${tab.id}`);
    }
  }
}

interface FileMenuProps {
  menu: RowMenu | null;
  threadId: string | null;
  onClose: () => void;
  onDelete: (node: FileNode) => void;
}

export function FileMenu({ menu, threadId, onClose, onDelete }: FileMenuProps) {
  const isWeb = renderSurface() === 'web' || !!placeOf(threadId);

  return (
    <Menu open={menu !== null} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <MenuTrigger asChild>
        <span aria-hidden style={{ position: 'fixed', left: menu?.x ?? 0, top: menu?.y ?? 0, width: 1, height: 1, pointerEvents: 'none' }} />
      </MenuTrigger>
      <MenuContent class="min-w-44" side="bottom" onOpenAutoFocus={(e) => e.preventDefault()}>
        {menu && !menu.node.dir && (
          <MenuItem onSelect={() => threadId && openTab(threadId, { kind: 'workspaceFile', id: menu.node.path })}>
            <Eye size={14} />
            {copy.common.previewTab}
          </MenuItem>
        )}
        {isWeb ? (
          menu &&
          !menu.node.dir && (
            <MenuItem onSelect={() => downloadWorkspaceFile(menu.node.path, threadId)}>
              <Download size={14} />
              <span title={copy.editor.file.downloadCopyNote}>{copy.editor.file.download}</span>
            </MenuItem>
          )
        ) : (
          <MenuItem onSelect={() => menu && reveal(menu.node, threadId)}>
            <FolderOpen size={14} />
            {copy.editor.file.showInFinder}
          </MenuItem>
        )}
        {menu && !menu.node.folder && (
          <>
            <MenuSeparator />
            <MenuItem class="text-danger focus:text-danger" onSelect={() => onDelete(menu.node)}>
              <Trash2 size={14} />
              {copy.common.deleteAction}
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

function deleteTitle(target: FileNode | null): string {
  if (!target) {
    return copy.pane.files.deleteAsk;
  }

  return target.dir ? copy.pane.files.deleteFolderNamed(target.name) : copy.pane.files.deleteNamed(target.name);
}

/** Asks before `node` is deleted; open while it is set. */
export function DeleteFileDialog({ node, threadId, onClose }: { node: FileNode | null; threadId: string | null; onClose: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const lastDelete = useRef<FileNode | null>(null); // kept so the modal title/description don't blink while closing
  if (node) {
    lastDelete.current = node;
  }

  const target = node ?? lastDelete.current;
  const deleteVerb = target?.dir ? copy.pane.files.deleteFolder : copy.common.deleteAction;

  const remove = async (file: FileNode) => {
    if (!threadId || deleting) {
      return;
    }

    setDeleting(true);
    try {
      await api.files.delete(file.path, threadId);
      forgetTabsOf(threadId, file);
      onClose();
      filesTick.value++;
    } catch (e) {
      notice.value = errText(e);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      open={node !== null}
      onOpenChange={(isOpen) => !isOpen && !deleting && onClose()}
      title={deleteTitle(target)}
      description={target?.dir ? copy.pane.files.deleteFolderDetail : copy.pane.files.deleteDetail}
    >
      <div class="flex justify-end gap-2">
        <Button variant="ghost" disabled={deleting} onClick={onClose}>
          {copy.common.cancel}
        </Button>
        <Button variant="danger" disabled={deleting} onClick={() => node && void remove(node)}>
          {deleting ? copy.common.deleting : deleteVerb}
        </Button>
      </div>
    </Modal>
  );
}
