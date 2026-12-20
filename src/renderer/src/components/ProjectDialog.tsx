import { FolderOpen, X } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import type { ProjectInfo, WorkspaceInfo } from '../../../shared/ipc'
import { appMode, createProject, createWorkspace, pickProjectFolder, renameWorkspace, updateProject, workspaceTree } from '@/state'
import { Modal } from './ui/dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Select } from './ui/select'
import { Textarea } from './ui/textarea'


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
          <Label class="mb-1.5">Name</Label>
          <Input
            autoFocus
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
  const [allowed, setAllowed] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  // A code project always works in a folder, so the folder is required and cannot be unlinked.
  const code = (project?.mode ?? appMode.value) === 'code'

  useEffect(() => {
    if (!open) return
    setName(project?.name ?? '')
    setWsId(project?.workspaceId ?? workspaceId)
    setInstructions(project?.instructions ?? '')
    setFolderPath(project?.folderPath ?? null)
    setAllowed(project?.allowedCommands ?? [])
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
    if (!name.trim() || busy || (code && !folderPath)) return
    setBusy(true)
    try {
      if (project) {
        await updateProject(project.id, {
          name: name.trim(),
          workspaceId: wsId,
          instructions,
          folderPath,
          allowedCommands: allowed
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
      description={code ? 'A code project works in a folder on your computer. Chats in it read, edit and run commands there.' : 'Projects group related chats, share instructions, and can optionally link to a folder on disk.'}
    >
      <form onSubmit={submit} class="space-y-4">
        <div>
          <Label class="mb-1.5">Project name</Label>
          <Input
            autoFocus
            placeholder="e.g. Q4 Launch, Website Redesign"
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
        </div>

        {project && workspaces.length > 1 && (
          <div>
            <Label class="mb-1.5">Workspace</Label>
            <Select
              value={wsId}
              onChange={(e) => setWsId((e.target as HTMLSelectElement).value)}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </div>
        )}

        <div>
          <Label class="mb-1.5">{code ? 'Project folder' : 'Linked folder (optional)'}</Label>
          <div class="flex items-center gap-2">
            <div class="flex min-w-0 flex-1 items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-[13px]">
              <FolderOpen size={14} class="shrink-0 text-muted-foreground" />
              <span class="truncate text-muted-foreground">
                {folderPath ?? (code ? 'Choose the folder this project works in.' : 'No folder linked. Files stay in Mempengy’s own storage.')}
              </span>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={pick}>
              {folderPath ? 'Change…' : 'Link folder…'}
            </Button>
            {folderPath && !code && (
              <Button type="button" variant="ghost" size="icon" aria-label="Unlink folder" onClick={() => setFolderPath(null)}>
                <X size={14} />
              </Button>
            )}
          </div>
        </div>

        {project && allowed.length > 0 && (
          <div>
            <Label class="mb-1.5">Commands that run without asking</Label>
            <div class="flex flex-wrap gap-1.5">
              {allowed.map((c) => (
                <span key={c} class="inline-flex items-center gap-1 rounded-md border bg-muted/40 py-0.5 pl-2 pr-1 font-mono text-xs">
                  {c}
                  <button type="button" aria-label={`Stop allowing ${c}`} class="rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={() => setAllowed(allowed.filter((x) => x !== c))}>
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
            <p class="mt-1.5 text-xs text-muted-foreground">Added from the approval card with “Always allow”. They still run in the sandbox.</p>
          </div>
        )}

        <div>
          <Label class="mb-1.5">Project instructions</Label>
          <Textarea
            class="h-28"
            placeholder="Optional context, conventions, or rules that apply to every chat in this project…"
            value={instructions}
            onInput={(e) => setInstructions((e.target as HTMLTextAreaElement).value)}
          />
        </div>

        <div class="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim() || (code && !folderPath)}>
            {project ? 'Save changes' : 'Create project'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
