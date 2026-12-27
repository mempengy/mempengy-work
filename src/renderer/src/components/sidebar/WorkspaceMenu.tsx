import { Check, ChevronDown, Layers, Pencil, Plus, Trash2 } from 'lucide-preact';
import type { WorkspaceInfo } from '../../../../shared/ipc';
import { deleteWorkspace, newThread, setActiveWorkspace, threads } from '@/state';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { copy } from '../../../../themes/active';

interface WorkspaceMenuProps {
  workspaces: WorkspaceInfo[];
  activeWs: WorkspaceInfo | null;
  onCreate: () => void;
  onRename: (workspace: WorkspaceInfo) => void;
}

export function WorkspaceMenu({ workspaces, activeWs, onCreate, onRename }: WorkspaceMenuProps) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <button class="workspace-selector mx-3 mt-4 flex text-left">
          <span class="workspace-selector-surface flex w-full items-center gap-2 rounded-md px-2 py-1.5">
            <Layers size={14} class="shrink-0 text-primary" />
            <span class="flex-1 truncate font-medium">{activeWs?.name ?? copy.sidebar.workspaces.one}</span>
            <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
          </span>
        </button>
      </MenuTrigger>
      <MenuContent class="w-60">
        <MenuLabel>{copy.sidebar.workspaces.title}</MenuLabel>
        {workspaces.map((workspace) => (
          <MenuItem
            key={workspace.id}
            onSelect={() => {
              setActiveWorkspace(workspace.id);
              const hasChats = threads.value.some((thread) => thread.workspaceId === workspace.id);
              if (!hasChats) {
                void newThread(null);
              }
            }}
          >
            <Layers size={13} class="text-muted-foreground" />
            <span class="flex-1 truncate">{workspace.name}</span>
            {workspace.id === activeWs?.id && <Check size={13} class="text-primary" />}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onSelect={onCreate}>
          <Plus size={13} class="text-muted-foreground" />
          {copy.sidebar.workspaces.create}
        </MenuItem>
        {activeWs && (
          <MenuItem onSelect={() => onRename(activeWs)}>
            <Pencil size={13} class="text-muted-foreground" />
            {copy.sidebar.workspaces.rename}
          </MenuItem>
        )}
        {activeWs && (
          <MenuItem disabled={workspaces.length <= 1} class="text-danger data-[highlighted]:text-danger" onSelect={() => void deleteWorkspace(activeWs.id)}>
            <Trash2 size={13} />
            {copy.sidebar.workspaces.delete}
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
