import { FolderOpen, X } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import type { ProjectInfo, WorkspaceInfo } from '../../../shared/ipc'
import { createProject, createWorkspace, pickProjectFolder, renameWorkspace, updateProject, workspaceTree } from '@/state'
import { Modal } from './ui/dialog'
import { Button } from './ui/button'

const inputCls = 'w-full rounded-md border bg-background px-3 py-1.5 text-[13px] outline-none focus:border-primary'

export function WorkspaceDialog({
  open,
  onOpenChange,
  workspace
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  workspace: WorkspaceInfo | null
}) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) setName(workspace?.name ?? '')
  }, [open, workspace])

  const submit = async (e: Event) => {
    e.preventDefault()
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      if (workspace) await renameWorkspace(workspace.id, name.trim())
      else await createWorkspace(name.trim())
      onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={workspace ? 'Rename workspace' : 'New workspace'}
      description="Workspaces organize your projects without requiring a folder on disk."
    >
      <form onSubmit={submit} class="space-y-4">
        <div>
          <label class="mb-1.5 block text-xs font-medium text-muted-foreground">Name</label>
          <input
            autoFocus
            class={inputCls}
            placeholder="e.g. Work, Personal, Client Acme"
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
        </div>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {workspace ? 'Save' : 'Create workspace'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function ProjectDialog({
  open,
  onOpenChange,
  workspaceId,
  project
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  workspaceId: string
  project: ProjectInfo | null
}) {
  const [name, setName] = useState('')
  const [wsId, setWsId] = useState(workspaceId)
  const [instructions, setInstructions] = useState('')
  const [folderPath, setFolderPath] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setName(project?.name ?? '')
    setWsId(project?.workspaceId ?? workspaceId)
    setInstructions(project?.instructions ?? '')
    setFolderPath(project?.folderPath ?? null)
  }, [open, project, workspaceId])

  const pick = async () => {
    const picked = await pickProjectFolder()
    if (picked) {
      setFolderPath(picked)
      if (!name.trim()) setName(picked.split('/').filter(Boolean).pop() ?? '')
    }
  }

  const submit = async (e: Event) => {
    e.preventDefault()
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      if (project) {
        await updateProject(project.id, {
          name: name.trim(),
          workspaceId: wsId,
          instructions,
          folderPath
        })
      } else {
        await createProject(wsId, name.trim(), instructions, folderPath)
      }
      onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  const workspaces = workspaceTree.value.workspaces

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={project ? 'Project settings' : 'New project'}
      description="Projects group related chats, share instructions, and can optionally link to a folder on disk."
    >
      <form onSubmit={submit} class="space-y-4">
        <div>
          <label class="mb-1.5 block text-xs font-medium text-muted-foreground">Project name</label>
          <input
            autoFocus
            class={inputCls}
            placeholder="e.g. Q4 Launch, Website Redesign"
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
        </div>

        {project && workspaces.length > 1 && (
          <div>
            <label class="mb-1.5 block text-xs font-medium text-muted-foreground">Workspace</label>
            <select
              class={inputCls}
              value={wsId}
              onChange={(e) => setWsId((e.target as HTMLSelectElement).value)}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label class="mb-1.5 block text-xs font-medium text-muted-foreground">Linked folder (optional)</label>
          <div class="flex items-center gap-2">
            <div class="flex min-w-0 flex-1 items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-[13px]">
              <FolderOpen size={14} class="shrink-0 text-muted-foreground" />
              <span class="truncate text-muted-foreground">
                {folderPath ?? 'No folder linked. Files stay in Pengy’s own storage.'}
              </span>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={pick}>
              {folderPath ? 'Change…' : 'Link folder…'}
            </Button>
            {folderPath && (
              <Button type="button" variant="ghost" size="icon" aria-label="Unlink folder" onClick={() => setFolderPath(null)}>
                <X size={14} />
              </Button>
            )}
          </div>
        </div>

        <div>
          <label class="mb-1.5 block text-xs font-medium text-muted-foreground">Project instructions</label>
          <textarea
            class={`${inputCls} h-28 resize-y`}
            placeholder="Optional context, conventions, or rules that apply to every chat in this project…"
            value={instructions}
            onInput={(e) => setInstructions((e.target as HTMLTextAreaElement).value)}
          />
        </div>

        <div class="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {project ? 'Save changes' : 'Create project'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
