import { PRESET_HATS, type Hat } from '../../../../shared/hats'
import { huddleDialog } from '../../huddle-state'
import { MemberAvatar } from '../huddle/MemberAvatar'
import { colorOf } from '../../hat-colors'
import { ChevronDown, Globe, MoreHorizontal, Pencil, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { type Decision } from '../../../../shared/events'
import { allowKey } from '../../../../shared/command-allow'
import { pending } from '@/attachments'
import { decide, decideThread } from '@/agent'
import { activeProject, settings } from '@/state'
import { type Block, type Request } from '../../../../shared/transcript'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { Checkbox } from '../ui/checkbox'
import { Textarea } from '../ui/textarea'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu'
import { AnimatedCheck, Collapse } from '../ui/motion'
import { base, toolInput, toolMeta, wants } from './tool-display'
import { useCanAnimate } from './enter'
import { personaName } from '../../state'

export function isShellTool(name: string) {
  return name === 'execute' || name === 'bash' || name === 'bash_start'
}

export function sandboxBadge(args: Record<string, unknown>) {
  const sb = settings.value?.sandbox ?? { enabled: true, network: true }
  if (!sb.enabled || args.unsandboxed === true) return { label: 'Unsandboxed', cls: 'bg-danger/15 text-danger' }
  if (sb.network || args.network === true) return { label: 'Sandboxed, online', cls: 'bg-muted text-muted-foreground' }
  return { label: 'Sandboxed, offline', cls: 'bg-muted text-muted-foreground' }
}

const BOILERPLATE_DESC = /^Tool execution requires approval\b/i

function customDescription(desc?: string): string | undefined {
  const trimmed = desc?.trim()
  return trimmed && !BOILERPLATE_DESC.test(trimmed) ? trimmed : undefined
}

function shellMetaChips(args: Record<string, unknown>): string[] {
  const chips: string[] = []
  if (typeof args.timeout_sec === 'number' && Number.isFinite(args.timeout_sec) && args.timeout_sec > 0) {
    chips.push(`${args.timeout_sec}s timeout`)
  }
  return chips
}

function summarizeCommand(text: string): string | null {
  const match = text.match(/cat\s+>>?\s*([^\s;&|'"]+)\s*<<-?\s*['"]?[A-Za-z_]\w*['"]?/)
  if (!match) return null
  const lines = text.split('\n').length
  return `Writes ${base(match[1])} · ${lines} ${lines === 1 ? 'line' : 'lines'}`
}

function RequestPreview({ name, args }: { name: string; args: Record<string, unknown> }) {
  const input = toolInput(name, args)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const preRef = useRef<HTMLPreElement>(null)
  const isShell = isShellTool(name)
  const lines = input ? input.split('\n').length : 0
  const summary = isShell && input ? summarizeCommand(input) : null
  const chips = isShell ? shellMetaChips(args) : []

  useEffect(() => {
    if (expanded) return
    const el = preRef.current
    if (!el) return
    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 2)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [input, expanded])

  if (!input) return null
  const showToggle = expanded || overflows

  return (
    <div class="mt-2">
      {(summary || chips.length > 0) && (
        <div class="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {summary && <span>{summary}</span>}
          {chips.map((c) => (
            <span key={c} class="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{c}</span>
          ))}
        </div>
      )}
      <div class="relative overflow-hidden rounded-md border border-border/70 bg-muted/50">
        <pre
          ref={preRef}
          class={cn(
            'select-text overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-xs',
            !expanded && 'max-h-48'
          )}
        >
          {input}
        </pre>
        {!expanded && overflows && (
          <div class="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-muted/95 to-transparent" />
        )}
      </div>
      {showToggle && (
        <button
          type="button"
          class="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => setExpanded((v) => !v)}
        >
          <ChevronDown size={12} class={cn('transition-transform', expanded && 'rotate-180')} />
          {expanded ? 'Show less' : `Show all (${lines} ${lines === 1 ? 'line' : 'lines'})`}
        </button>
      )}
    </div>
  )
}

function ApprovalCardDefault({ b, threadId }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string }) {
  const sb0 = settings.value?.sandbox ?? { enabled: true, network: true }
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
  // The command itself asks for the network: offer to stop asking for it, right beside Allow.
  const wantsNet = sb0.enabled && !sb0.network && b.requests.some((r) => isShellTool(r.call.name) && !!r.call.args.network && !r.call.args.unsandboxed)
  const canUnsandbox = isSingleShell && canEdit && sb0.enabled && !single!.call.args.unsandboxed
  // "Always allow" is remembered for the chat's project, so it needs one, and a call that can be allowed for good (not a network or unsandboxed run).
  const always = single && canEdit ? allowKey(single.call.name, single.call.args) : null
  const project = activeProject()
  const canAlways = !!always && !!project
  const send = (d: Decision[]) => void (threadId ? decideThread(threadId, d) : decide(d))
  const label = { pending: 'Needs your OK', approved: 'Allowed', rejected: 'Not allowed', edited: 'Allowed, with your changes' }[b.status]
  const canAnimate = useCanAnimate(b.id)
  const enter = canAnimate ? 'enter' : ''
  const singleBadge = isSingleShell ? sandboxBadge(single!.call.args) : null
  const usesComputer = b.requests.some((r) => r.call.name.startsWith('computer_'))
  // Once decided, it is a record, not a prompt: one quiet line like a tool call, no box.
  if (!pending)
    return (
      <div class={cn(enter, 'activity-row flex items-center gap-2 px-1 py-1 text-muted-foreground')}>
        <span class="activity-icon shrink-0">{b.status === 'rejected' ? <ShieldAlert size={14} class="text-danger/80" /> : <AnimatedCheck animate={canAnimate} size={14} class="text-success/70" />}</span>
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
  const approveWith = (extra: Record<string, unknown>, scope?: 'chat') => {
    if (!single) return
    send([{ type: 'edit', args: { ...single.call.args, ...extra }, ...(scope ? { scope } : {}) }])
  }
  return (
    <div class={cn(enter, 'relative overflow-hidden rounded-lg border border-warning/35 bg-card p-3.5 pl-4 shadow-card')}>
      <div class="pointer-events-none absolute inset-y-0 left-0 w-[3px] bg-warning" />
      <div class="flex items-center gap-2 font-medium">
        <span>{label}</span>
        {singleBadge && <Badge shape="pill" class={cn('ml-auto', singleBadge.cls)}>{singleBadge.label}</Badge>}
        {usesComputer && <Badge shape="pill" class="ml-auto bg-danger/15 text-danger">Outside the sandbox</Badge>}
      </div>
      <Collapse open>
        <div class={cn('space-y-2 pt-2', b.requests.length > 1 && 'max-h-[50vh] overflow-y-auto pr-1')}>
          {b.requests.map((r: Request) => {
            const rb = !single && isShellTool(r.call.name) ? sandboxBadge(r.call.args) : null
            const desc = customDescription(r.description)
            return (
              <div key={r.call.id}>
                <p class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                  <span>
                    {personaName()} wants to <span class="font-medium text-foreground">{wants(r.call.name, r.call.args)}</span>.
                  </span>
                  {rb && <Badge shape="pill" class={rb.cls}>{rb.label}</Badge>}
                </p>
                {desc && <p class="mt-0.5 text-xs text-muted-foreground">{desc}</p>}
                {editing && single ? (
                  <div class="mt-1.5 space-y-2">
                    <Textarea class="min-h-24 max-h-80 resize-y p-2.5 font-mono text-xs" value={draft} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)} spellcheck={false} />
                    {isSingleShell && (
                      <div class="flex flex-wrap gap-4 text-xs text-muted-foreground">
                        <label class="flex cursor-pointer items-center gap-1.5">
                          <Checkbox checked={netOpt} onChange={(e) => setNetOpt((e.target as HTMLInputElement).checked)} />
                          Allow network for this command
                        </label>
                        <label class="flex cursor-pointer items-center gap-1.5">
                          <Checkbox checked={unsandboxedOpt} onChange={(e) => setUnsandboxedOpt((e.target as HTMLInputElement).checked)} />
                          Run unsandboxed
                        </label>
                      </div>
                    )}
                  </div>
                ) : (
                  <RequestPreview name={r.call.name} args={r.call.args} />
                )}
              </div>
            )
          })}
        </div>
        {usesComputer && <p class="mt-2 text-xs text-muted-foreground">This is another app on your Mac. What {personaName()} sees of it is sent to your model provider.</p>}
        <div class="mt-3 flex flex-wrap gap-2 pb-0.5">
          {editing ? (
            <>
              <Button size="sm" onClick={submitEdit}>Run my version</Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
            </>
          ) : (
            <>
              <Button size="sm" onClick={() => send(b.requests.map(() => ({ type: 'approve' as const })))}>Allow</Button>
              {wantsNet && (
                <Button size="sm" variant="outline" onClick={() => send(b.requests.map(() => ({ type: 'approve' as const, scope: 'chat' as const })))}>
                  Allow network for this conversation
                </Button>
              )}
              <Button size="sm" variant="outline" class="hover:border-danger/40 hover:bg-danger/5 hover:text-danger" onClick={() => send(b.requests.map(() => ({ type: 'reject' as const, message: 'The user did not allow this.' })))}>
                Don't allow
              </Button>
              {(canEdit || canNet || canUnsandbox || canAlways) && (
                <Menu>
                  <MenuTrigger asChild>
                    <Button size="icon" variant="ghost" aria-label="More options"><MoreHorizontal size={14} /></Button>
                  </MenuTrigger>
                  <MenuContent class="w-64">
                    {canAlways && (
                      <MenuItem onSelect={() => send([{ type: 'approve', alwaysAllow: always! }])}>
                        <ShieldCheck size={13} class="text-muted-foreground" />
                        <span class="min-w-0 truncate">Always allow <code class="font-mono text-[12px]">{always}</code> in {project!.name}</span>
                      </MenuItem>
                    )}
                    {canEdit && (
                      <MenuItem onSelect={() => setEditing(true)}>
                        <Pencil size={13} class="text-muted-foreground" /> Edit before running
                      </MenuItem>
                    )}
                    {canNet && (
                      <MenuItem onSelect={() => approveWith({ network: true })}>
                        <Globe size={13} class="text-muted-foreground" /> Allow once, with network
                      </MenuItem>
                    )}
                    {canNet && (
                      <MenuItem onSelect={() => approveWith({ network: true }, 'chat')}>
                        <Globe size={13} class="text-muted-foreground" /> Allow network for this conversation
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
        </div>
      </Collapse>
    </div>
  )
}

/** A huddle the persona wants to start (or add an expert to) waits for the user's word; other requests get the default card. */
export function ApprovalCard({ b, threadId }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string }) {
  const r = b.requests.length === 1 ? b.requests[0] : null
  if (r && b.status === 'pending' && (r.call.name === 'huddle_start' || r.call.name === 'huddle_add')) return <HuddleSuggestion b={b} threadId={threadId} call={r.call} />
  return <ApprovalCardDefault b={b} threadId={threadId} />
}

function HuddleSuggestion({ b, threadId, call }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string; call: { id: string; name: string; args: Record<string, unknown> } }) {
  const persona = personaName()
  const hatIds = call.name === 'huddle_start' ? (Array.isArray(call.args.hats) ? (call.args.hats as string[]) : []) : typeof call.args.hat === 'string' ? [call.args.hat] : []
  const hats = hatIds.map((id) => PRESET_HATS.find((h) => h.id === id)).filter((h): h is Hat => !!h)
  const goal = typeof call.args.goal === 'string' ? call.args.goal : ''
  const send = (d: Decision[]) => void (threadId ? decideThread(threadId, d) : decide(d))
  const title = call.name === 'huddle_start' ? 'Start a huddle?' : 'Add to the huddle?'
  return (
    <div class="rounded-xl border bg-card p-4 shadow-sm">
      <div class="text-sm font-semibold">{title}</div>
      {goal && <div class="mt-1 text-sm text-muted-foreground">{goal}</div>}
      <div class="mt-3 flex flex-wrap gap-1.5">
        {hats.map((h) => (
          <span key={h.id} class="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs">
            <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={18} avatar={h.avatar} />
            {h.name}
          </span>
        ))}
      </div>
      <p class="mt-3 text-xs text-muted-foreground">About {hats.length + 1}× a normal reply. Nothing starts until you say so.</p>
      <div class="mt-3 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => send([{ type: 'reject', message: `The user wants to continue without a huddle.` }])}>Just you, {persona}</Button>
        <Button variant="outline" size="sm" onClick={() => {
          send([{ type: 'reject', message: 'The user chose hats in the picker.' }])
          huddleDialog.value = { goal, hatIds }
        }}>Change hats</Button>
        <Button size="sm" onClick={() => send([{ type: 'approve' }])}>{call.name === 'huddle_start' ? 'Start huddle' : 'Add to huddle'}</Button>
      </div>
    </div>
  )
}
