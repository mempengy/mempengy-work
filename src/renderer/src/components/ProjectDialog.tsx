import { FolderOpen, X } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import type { ProjectInfo, WorkspaceInfo } from '../../../shared/ipc'
import { appMode, baseName, createProject, createWorkspace, pickProjectFolder, renameWorkspace, updateProject, workspaceTree } from '@/state'
import { Modal } from './ui/dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Select } from './ui/select'
import { Textarea } from './ui/textarea'
import { api } from '@/api'
import { cn } from '@/lib/utils'
import { personaName } from '../state'
import { theme } from '../../../themes/active'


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
  // The first folder is the main one; the rest are the added folders.
  const [folders, setFolders] = useState<string[]>([])
  const [missing, setMissing] = useState<string[]>([])
  const [folderError, setFolderError] = useState('')
  const folderPath = folders[0] ?? null
  const [allowed, setAllowed] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  // A code project always works in a folder, so the folder is required and cannot be unlinked.
  const code = (project?.mode ?? appMode.value) === 'code'

  useEffect(() => {
    if (!open) return
    setName(project?.name ?? '')
    setWsId(project?.workspaceId ?? workspaceId)
    setInstructions(project?.instructions ?? '')
    setFolders(project ? [...(project.folderPath ? [project.folderPath] : []), ...project.extraFolders] : [])
    setFolderError('')
    setMissing([])
    if (project) void api.projects.missingFolders(project.id).then(setMissing, () => {})
    setAllowed(project?.allowedCommands ?? [])
  }, [open, project, workspaceId])

  /** Adds a folder, or with `at` replaces the one there. */
  const pick = async (at = folders.length) => {
    const picked = await pickProjectFolder()
    if (!picked) return
    const clash = folders.find((f, i) => i !== at && (f === picked || f.startsWith(picked + '/') || picked.startsWith(f + '/')))
    if (clash) return setFolderError(clash === picked ? 'That folder is already in the project.' : `${baseName(picked)} overlaps ${baseName(clash)}. A project's folders cannot contain one another.`)
    setFolderError('')
    setFolders(at < folders.length ? folders.map((f, i) => (i === at ? picked : f)) : [...folders, picked])
    if (!name.trim()) setName(baseName(picked) ?? '')
  }

  const submit = async (e: Event) => {
    e.preventDefault()
    if (!name.trim() || busy || (code && !folderPath)) return
    setBusy(true)
    try {
      const extraFolders = folders.slice(1)
      // A refused save keeps the dialog open, so nothing typed is lost.
      const saved = project
        ? await updateProject(project.id, { name: name.trim(), workspaceId: wsId, instructions, folderPath, extraFolders, allowedCommands: allowed })
        : await createProject(wsId, name.trim(), instructions, folderPath, appMode.value, extraFolders)
      if (!saved) return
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
      description={code ? 'A code project works in a folder on your computer. Chats in it read, edit and run commands there.' : 'Projects group related chats, share instructions, and can optionally use folders on disk.'}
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
          <Label class="mb-1.5">{code ? 'Folders' : 'Folders (optional)'}</Label>
          {folders.length === 0 && <p class="mb-2 text-[13px] text-muted-foreground">{code ? 'Choose the folder this project works in.' : `No folder added. Files stay in ${theme.brand.shortName}’s own storage.`}</p>}
          {folders.length > 0 && (
            <ul class="mb-2 divide-y rounded-md border bg-muted/40">
              {folders.map((f, i) => (
                <li key={f} class="flex items-center gap-2 py-1 pl-3 pr-1.5 text-[13px]">
                  <FolderOpen size={14} class="shrink-0 text-muted-foreground" />
                  <div class="min-w-0 flex-1" title={f}>
                    <div class="flex items-center gap-2">
                      <span class="truncate font-medium">{baseName(f)}</span>
                      {i === 0 && folders.length > 1 && <span class="rounded-full border px-1.5 text-[10px] text-muted-foreground">Main</span>}
                    </div>
                    <div class={cn('truncate text-xs', missing.includes(f) ? 'text-warning' : 'text-muted-foreground')}>{missing.includes(f) ? `Can't find this folder: ${f}` : f}</div>
                  </div>
                  {i > 0 && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setFolders([f, ...folders.filter((x) => x !== f)])}>
                      Set as main
                    </Button>
                  )}
                  {(folders.length === 1 || missing.includes(f)) && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => pick(i)}>
                      {missing.includes(f) ? 'Locate…' : 'Change…'}
                    </Button>
                  )}
                  {(!code || folders.length > 1) && (
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${baseName(f)} from project`} title="Remove from project" onClick={() => setFolders(folders.filter((x) => x !== f))}>
                      <X size={14} />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => pick()}>
            Add folder…
          </Button>
          {folderError && <p class="mt-1.5 text-xs text-warning" role="alert">{folderError}</p>}
          {folders.length > 1 && <p class="mt-1.5 text-xs text-muted-foreground">Commands run in the main folder. {personaName()} can read and edit all of them.</p>}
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
