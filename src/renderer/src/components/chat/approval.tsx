import { ChevronDown, Globe, ShieldAlert, ShieldOff } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { type Decision } from '../../../../shared/events'
import { pending } from '@/attachments'
import { decide, decideThread } from '@/agent'
import { settings } from '@/state'
import { type Block, type Request } from '../../../../shared/transcript'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu'
import { AnimatedCheck, Collapse } from '../ui/motion'
import { toolInput, toolMeta, wants } from './tool-display'
import { useEnter } from './enter'

export function isShellTool(name: string) {
  return name === 'execute' || name === 'bash' || name === 'bash_start'
}

export function sandboxBadge(args: Record<string, unknown>) {
  const sb = settings.value?.sandbox ?? { enabled: true, network: false }
  if (!sb.enabled || args.unsandboxed === true) return { label: 'Unsandboxed', cls: 'bg-danger/15 text-danger' }
  if (sb.network || args.network === true) return { label: 'Sandboxed, online', cls: 'bg-warning/20 text-warning' }
  return { label: 'Sandboxed, offline', cls: 'bg-muted text-muted-foreground' }
}

export function ApprovalCard({ b, threadId }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string }) {
  const sb0 = settings.value?.sandbox ?? { enabled: true, network: false }
  const pending = b.status === 'pending'
  const [editing, setEditing] = useState(false)
  const single = b.requests.length === 1 ? b.requests[0] : null
  const isSingleShell = !!single && isShellTool(single.call.name)
  const canEdit = !!single && single.allowed.includes('edit')
  const initial = single ? (typeof single.call.args.command === 'string' ? (single.call.args.command as string) : JSON.stringify(single.call.args, null, 2)) : ''
  const [draft, setDraft] = useState(initial)
  const [netOpt, setNetOpt] = useState(Boolean(single?.call.args.network))
  const [unsandboxedOpt, setUnsandboxedOpt] = useState(Boolean(single?.call.args.unsandboxed))
  const canNet = isSingleShell && canEdit && sb0.enabled && !sb0.network && !single!.call.args.network && !single!.call.args.unsandboxed
  const canUnsandbox = isSingleShell && canEdit && sb0.enabled && !single!.call.args.unsandboxed
  const send = (d: Decision[]) => void (threadId ? decideThread(threadId, d) : decide(d))
  const label = { pending: 'Needs your OK', approved: 'Allowed', rejected: 'Not allowed', edited: 'Allowed, with your changes' }[b.status]
  const enter = useEnter(b.id)
  const singleBadge = isSingleShell ? sandboxBadge(single!.call.args) : null
  // Once decided, it is a record, not a prompt: one quiet line like a tool call, no box.
  if (!pending)
    return (
      <div class={cn(enter, 'flex items-center gap-2 px-1 py-1 text-[13px] text-muted-foreground')}>
        {b.status === 'rejected' ? <ShieldAlert size={13} class="shrink-0 text-danger/80" /> : <AnimatedCheck class="shrink-0 text-success/70" />}
        <span class="shrink-0">{label}</span>
        <span class="min-w-0 flex-1 truncate opacity-80">{b.requests.map((r) => toolMeta(r.call.name, r.call.args).label).join(', ')}</span>
      </div>
    )
  const submitEdit = () => {
    const isCmd = single && typeof single.call.args.command === 'string'
    let args: Record<string, unknown>
    try {
      args = isCmd ? { ...single!.call.args, command: draft, ...(isSingleShell ? { network: netOpt, unsandboxed: unsandboxedOpt } : {}) } : JSON.parse(draft)
    } catch {
      return // invalid JSON: keep editing
    }
    send([{ type: 'edit', args }])
  }
  const approveWith = (extra: Record<string, unknown>) => {
    if (!single) return
    send([{ type: 'edit', args: { ...single.call.args, ...extra } }])
  }
  return (
    <div class={cn(enter, 'rounded-lg border border-warning/50 bg-warning/10 p-3')}>
      <div class="flex items-center gap-2 font-medium">
        <ShieldAlert size={15} class="text-warning" />
        <span>{label}</span>
        {singleBadge && <span class={cn('ml-auto rounded-full px-2 py-0.5 text-[11px] font-medium', singleBadge.cls)}>{singleBadge.label}</span>}
      </div>
      <Collapse open>
        <div class="space-y-2 pt-2">
          {b.requests.map((r: Request) => {
            const rb = !single && isShellTool(r.call.name) ? sandboxBadge(r.call.args) : null
            return (
              <div key={r.call.id}>
                <p class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                  <span>
                    Pengy wants to <span class="font-medium text-foreground">{wants(r.call.name, r.call.args)}</span>.
                  </span>
                  {rb && <span class={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', rb.cls)}>{rb.label}</span>}
                </p>
                {r.description && <p class="mt-0.5 text-xs text-muted-foreground">{r.description}</p>}
                {editing && single ? (
                  <div class="mt-1.5 space-y-2">
                    <textarea class="h-24 w-full resize-y rounded-md border bg-card p-2.5 font-mono text-xs outline-none focus:ring-2 focus:ring-ring" value={draft} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)} spellcheck={false} />
                    {isSingleShell && (
                      <div class="flex flex-wrap gap-4 text-xs text-muted-foreground">
                        <label class="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={netOpt} onChange={(e) => setNetOpt((e.target as HTMLInputElement).checked)} />
                          Allow network for this command
                        </label>
                        <label class="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={unsandboxedOpt} onChange={(e) => setUnsandboxedOpt((e.target as HTMLInputElement).checked)} />
                          Run unsandboxed
                        </label>
                      </div>
                    )}
                  </div>
                ) : (
                  <pre class="mt-1.5 select-text overflow-x-auto whitespace-pre-wrap rounded-md border bg-card p-2.5 font-mono text-xs">{toolInput(r.call.name, r.call.args)}</pre>
                )}
              </div>
            )
          })}
        </div>
        <div class="mt-3 flex flex-wrap gap-2 pb-0.5">
          {editing ? (
            <>
              <Button size="sm" onClick={submitEdit}>Run my version</Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
            </>
          ) : (
            <>
              <Button size="sm" onClick={() => send(b.requests.map(() => ({ type: 'approve' as const })))}>Allow</Button>
              {canEdit && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit</Button>}
              {(canNet || canUnsandbox) && (
                <Menu>
                  <MenuTrigger asChild>
                    <Button size="sm" variant="ghost">More options <ChevronDown size={12} /></Button>
                  </MenuTrigger>
                  <MenuContent class="w-64">
                    {canNet && (
                      <MenuItem onSelect={() => approveWith({ network: true })}>
                        <Globe size={13} class="text-muted-foreground" /> Allow with network access
                      </MenuItem>
                    )}
                    {canUnsandbox && (
                      <MenuItem class="text-danger data-[highlighted]:text-danger" onSelect={() => approveWith({ unsandboxed: true })}>
                        <ShieldOff size={13} /> Allow and run unsandboxed
                      </MenuItem>
                    )}
                  </MenuContent>
                </Menu>
              )}
            </>
          )}
          <Button size="sm" variant="danger" onClick={() => send(b.requests.map(() => ({ type: 'reject' as const, message: 'The user did not allow this.' })))}>
            Don't allow
          </Button>
        </div>
      </Collapse>
    </div>
  )
}
