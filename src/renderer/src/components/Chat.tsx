import { ArrowDown, ArrowUp, Check, ChevronDown, FileText, Folder, FolderPlus, ListTodo, Search, Terminal, GitFork, ListPlus, Paperclip, Pencil, Square, X } from 'lucide-preact'
import { Fragment } from 'preact'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { addFiles, pending, releasePending, removePending } from '@/attachments'
import { clearQuotes, quotes, removeQuote, splitQuotes, withQuotes } from '@/quotes'
import { draftLabel } from '@/tool-drafts'
import { isGroupable } from '@/groups'
import { clearQueued, forkThread, queueMessage, queueOf, resumeQueue, rewindTo, sendMessage, sendNow, stateOf, states, stopRun, unqueue } from '@/agent'
import { activeId, activeProject, activeWorkspaceId, addCodeProjectFromFolder, appMode, baseName, composerFocusTick, draftFolderPath, draftHuddle, draftText, moveThread, notice, renameThread, selectThread, setDraftProject, setDraftText, setHuddleMode, settings, threads, workspaceTree } from '@/state'
import { HEADER_COLLAPSED_PL, HEADER_RIGHT_CLEARANCE } from '@/layout'
import { pendingApproval, shouldShowInitialThinking, thinkingStartedAt, type Block } from '../../../shared/transcript'
import type { RewindPreview, SkillInfo } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from './ui/menu'
import { Tip } from './ui/tooltip'
import { Caret, useAnimatedPresence, useStickToBottom } from './ui/motion'
import { api } from '@/api'
import { AttachChip } from './chat/Attachments'
import type { ThreadMode } from '../../../shared/events'
import { Blocks } from './chat/Blocks'
import { Calm } from './chat/enter'
import { QuoteOnSelect } from './chat/QuoteOnSelect'
import { ThinkingRow } from './chat/ThinkingRow'
import { AskPanel } from './chat/ask'
import { RewindDialog } from './chat/RewindDialog'
import { GitBadge } from './chat/GitBadge'
import { WorkersWaiting } from '../workers/WorkersSection'
import { CHIP, ContextMeter, ForkButton, HuddleToggle, ModelPicker, PermissionPicker, PlanToggle, ProviderUsageMeter, Setup } from './chat/composer-parts'
import { Mark } from '../../../themes/active-visuals'
import { HuddleRoster } from '../huddle/components/HuddleRoster'
import { openTrace } from '../huddle/components/HuddleMessages'
import { huddle, huddleDialog } from '../huddle/state'
import { openTab } from '@/tabs'
import { actOnMentions, clearFocus, consultExpert, directMembers, mayBeSolo, sayToMembers } from '../huddle/mention'
import { focus } from '../huddle/state'
import { ReplyingLine } from '../huddle/components/ReplyingLine'
import { HuddleDialog } from '../huddle/components/HuddleDialog'
import { applyItem } from '../../../shared/huddle/mentions'
import { MentionMenu, useMentionList } from '../huddle/components/MentionMenu'
import { personaName } from '../state'
import { theme } from '../../../themes/active'

interface Command {
  group: 'Commands' | 'Skills'
  name: string
  hint: string
}

export const SUGGESTIONS: Record<ThreadMode, { icon: typeof Search; label: string; hint: string; text: string }[]> = {
  work: [
    { icon: Search, label: 'Research a topic', hint: 'Gather sources into a crisp brief', text: 'Research the topic and write a short brief with sources: ' },
    { icon: FileText, label: 'Write a document', hint: 'Draft, structure, or polish copy', text: 'Write a document about ' },
    { icon: ListTodo, label: 'Summarize notes', hint: 'Turn raw notes into clear actions', text: 'Summarize these notes into key takeaways and next steps:\n\n' }
  ],
  code: [
    { icon: Search, label: 'Explain this project', hint: 'Map the architecture and key files', text: 'Look through this project and explain how it is structured.' },
    { icon: Terminal, label: 'Fix a bug', hint: 'Track down and patch an issue', text: 'Find and fix the bug: ' },
    { icon: FileText, label: 'Write tests', hint: 'Add coverage for a module or fix', text: 'Write tests for ' }
  ]
}

const GREETINGS: Record<ThreadMode, ((name?: string) => string)[]> = {
  work: [
    (n) => (n ? `Ready when you are, ${n}` : 'Ready when you are'),
    (n) => (n ? `What’s on your mind, ${n}?` : 'What’s on your mind?'),
    (n) => (n ? `Where should we start, ${n}?` : 'Where should we start?'),
    (n) => (n ? `What are we tackling today, ${n}?` : 'What are we tackling today?'),
    (n) => (n ? `Let’s make something good, ${n}` : 'Let’s make something good'),
    (n) => (n ? `What shall we figure out, ${n}?` : 'What shall we figure out?'),
    (n) => (n ? `Fresh canvas, ${n}` : 'Fresh canvas, fresh start'),
    (n) => (n ? `Let’s break the ice, ${n}` : 'Let’s break the ice')
  ],
  code: [
    (n) => (n ? `Ready when you are, ${n}` : 'Ready when you are'),
    (n) => (n ? `Ready to dive in, ${n}?` : 'Ready to dive in?'),
    (n) => (n ? `What are we shipping today, ${n}?` : 'What are we shipping today?'),
    (n) => (n ? `Let’s build something, ${n}` : 'Let’s build something'),
    (n) => (n ? `What’s next in the codebase, ${n}?` : 'What’s next in the codebase?'),
    (n) => (n ? `Let’s untangle something, ${n}` : 'Let’s untangle something'),
    (n) => (n ? `What are we building, ${n}?` : 'What needs fixing or building?'),
    (n) => (n ? `Fresh ice, clean slate, ${n}` : 'Fresh ice, clean slate')
  ]
}

function pickGreeting(mode: ThreadMode, name?: string) {
  const pool = GREETINGS[mode]
  const pick = pool[Math.floor(Math.random() * pool.length)]
  return pick(name?.trim() || undefined)
}

const COMMANDS: Command[] = [
  { group: 'Commands', name: '/compact', hint: 'Summarize earlier messages now to free up space' },
  { group: 'Commands', name: '/huddle', hint: 'Turn Huddle mode on or off: experts join and work on your request' }
]

/** One entry per enabled skill name. The list puts the folder's first, then yours, then plugins', so the first of a name is the one the agent gets. */
function skillCommands(skills: SkillInfo[]): Command[] {
  const byName = new Map<string, Command>()
  for (const s of skills) {
    const name = `/${s.name}`
    if (s.enabled && !byName.has(name) && !COMMANDS.some((c) => c.name === name)) byName.set(name, { group: 'Skills', name, hint: s.description })
  }
  return [...byName.values()]
}

export function Chat({ sidebarOpen, paneOpen }: { sidebarOpen: boolean; paneOpen: boolean }) {
  const id = activeId.value
  const st = stateOf(id)
  // What was already in the chat when it was opened shows at once; see Calm.
  const calm = useRef<{ id: string | null; seq: number | null }>({ id: null, seq: null })
  if (calm.current.id !== id) calm.current = { id, seq: null }
  const loaded = id ? states.value[id] : undefined
  if (calm.current.seq === null && loaded) calm.current.seq = loaded.status === 'running' && loaded.blocks.length <= 1 ? 0 : loaded.seq // a message just sent in a new chat still animates in
  const calmSeq = calm.current.seq ?? 0
  const { ref: scroller, follow, atBottom } = useStickToBottom<HTMLDivElement>(id, !id || !!loaded)
  const [threadDraft, setThreadDraft] = useState('')
  const [rewindAsk, setRewindAsk] = useState<{ id: string; idx: number; preview: RewindPreview } | null>(null)
  const draft = id === null ? draftText.value : threadDraft
  const setDraft = (v: string) => (id === null ? setDraftText(v) : setThreadDraft(v))
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [hop, setHop] = useState(0)
  const curThread = threads.value.find((t) => t.id === id)
  const parentThread = curThread?.parentId ? threads.value.find((t) => t.id === curThread.parentId) : undefined
  const title = curThread?.title ?? 'New chat'
  // The title fades only when it changes within the same chat (a written title replaces the first one), not when switching chats.
  const lastTitle = useRef({ id, title })
  const titleChanged = lastTitle.current.id === id && lastTitle.current.title !== title
  lastTitle.current = { id, title }
  const [renamingTitle, setRenamingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(title)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const titleRenameDone = useRef(false)
  useEffect(() => {
    setRenamingTitle(false)
  }, [id])
  useEffect(() => {
    if (!renamingTitle) return
    titleRenameDone.current = false
    setTitleDraft(title)
    titleInputRef.current?.focus()
    const onPointerDown = (e: PointerEvent) => {
      if (titleInputRef.current && !titleInputRef.current.contains(e.target as Node)) {
        commitTitleRename(titleInputRef.current.value)
      }
    }
    addEventListener('pointerdown', onPointerDown, true)
    return () => removeEventListener('pointerdown', onPointerDown, true)
  }, [renamingTitle])
  const commitTitleRename = (value: string) => {
    if (titleRenameDone.current) return
    titleRenameDone.current = true
    setRenamingTitle(false)
    if (curThread) void renameThread(curThread.id, value)
  }
  const cancelTitleRename = () => {
    if (titleRenameDone.current) return
    titleRenameDone.current = true
    setRenamingTitle(false)
  }

  const running = st.status === 'running'
  const thinking = shouldShowInitialThinking(st)
  const writing = draftLabel(id)
  // When the last block is a thought or tool call, its activity row is live and shows the draft itself; a second row would repeat it.
  const lastBlock = st.blocks[st.blocks.length - 1]
  const groupLive = !!lastBlock && isGroupable(lastBlock)
  // During a huddle the moderator's work is its own business (its avatar shows it, its trace has the detail): no "Working on it" line.
  const huddleLive = !!huddle.value && huddle.value.status !== 'ended'
  const { hasAssistant, pendingAsk } = useMemo(() => {
    let assistant = false
    let ask: Extract<Block, { kind: 'ask' }> | undefined
    for (let i = st.blocks.length - 1; i >= 0; i--) {
      const b = st.blocks[i]
      if (!assistant && b.kind !== 'user') assistant = true
      if (!ask && b.kind === 'ask' && b.status === 'pending') ask = b
      if (assistant && ask) break
    }
    return { hasAssistant: assistant, pendingAsk: ask }
  }, [st.blocks])
  const asking = !!pendingAsk
  const chip = st.status === 'approval' ? (asking ? 'asking' : 'approval') : st.status === 'stopped' ? 'stopped' : st.status === 'error' ? 'error' : running ? (st.compacting ? 'summarizing' : hasAssistant ? 'working' : 'thinking') : null
  const blocked = st.status === 'approval'
  const queue = queueOf(id)

  const [pick, setPick] = useState(0)
  const compactNow = () => {
    const id = activeId.value
    if (!id || running || blocked) return
    follow()
    void api.agent.compact(id)
  }
  // Huddle mode is for work chats, with the feature on in Settings and no huddle already running.
  const canHuddle = !!settings.value?.huddleEnabled && (curThread?.mode ?? appMode.value) === 'work' && !huddleLive
  // Compacting cannot happen during a run; Huddle mode can be switched on at any time.
  const usable = (c: Command) => (c.name === '/huddle' ? canHuddle : !(running || blocked))
  const runCommand = (c: Command) => {
    // A skill goes into the box, for the user to add their request to.
    if (!COMMANDS.includes(c)) {
      setDraft(`${c.name} `)
      input.current?.focus()
      return
    }
    setDraft('')
    if (input.current) input.current.style.height = ''
    if (c.name === '/compact') compactNow()
    else if (curThread) void setHuddleMode(curThread.id, !curThread.huddle)
    else draftHuddle.value = !draftHuddle.value // no chat yet: applied when the first message creates it
  }
  // Typing "/" at the start offers the commands and skills that match so far.
  const typed = draft.startsWith('/') && !/\s/.test(draft) ? draft.toLowerCase() : null
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const slashing = typed !== null
  useEffect(() => {
    if (slashing) void api.skills.list().then(setSkills, () => setSkills([]))
  }, [slashing, id])
  // Skills can be queued while a run is going.
  const available = [...COMMANDS.filter(usable), ...skillCommands(skills)]
  const matches = typed ? available.filter((c) => c.name.startsWith(typed)) : []
  const menuOpen = matches.length > 0
  // An @ word at the end of the draft offers the huddle's members, the experts it had, and the experts not yet in it.
  const mentionList = useMentionList(draft, slashing, menuOpen)
  const mentionOpen = mentionList.length > 0
  const menuPresence = useAnimatedPresence(menuOpen)
  const lastMatches = useRef(matches)
  if (matches.length) lastMatches.current = matches
  const shownMatches = menuOpen ? matches : lastMatches.current
  // A code chat works in a project folder: until one is chosen, nothing can be sent.
  const needsFolder = appMode.value === 'code' && !activeProject()?.folderPath && !(id === null && draftFolderPath.value)
  const submit = () => {
    if (!draft.trim() && !pending.value.length) return
    if (needsFolder) return void (notice.value = 'Choose a project folder first. A code chat works in a folder on your computer.')
    const cmd = COMMANDS.find((c) => c.name === draft.trim())
    // Where Huddle cannot be used, "/huddle" is an ordinary message.
    if (cmd && (cmd.name !== '/huddle' || canHuddle)) return usable(cmd) ? runCommand(cmd) : undefined
    follow() // glide down to the new message and keep following the reply
    const text = withQuotes(draft.trim(), quotes.value)
    const atts = pending.value.map((p) => p.att)
    // A message that names experts of a running huddle goes to them alone: they answer the user themselves, not through the facilitator.
    const direct = id ? directMembers(text, atts.length > 0) : []
    // An attachment goes to the facilitator, so it ends a conversation with an expert.
    if (id && atts.length && focus.value) clearFocus(id)
    // With no huddle running, a message that names one expert of an earlier huddle is a follow-up to it alone: no new huddle, no facilitator.
    const solo = !!id && !direct.length && mayBeSolo(text, atts.length > 0)
    const deliver = () => {
      if (id) void actOnMentions(id, text)
      // While the agent works, or waits on the user, the message joins the queue: the run picks it up after its next step.
      if (running || blocked) {
        if (!queueMessage(text, atts)) return void (notice.value = 'The queue is full (10 messages).')
      } else void sendMessage(text, atts)
    }
    if (id && direct.length) sayToMembers(id, direct, text)
    else if (id && solo) void consultExpert(id, text, deliver)
    else deliver()
    releasePending()
    clearQuotes()
    setDraft('')
    if (input.current) input.current.style.height = ''
  }
  // A file dropped anywhere in the window attaches to the message, rather than navigating the window to it.
  useEffect(() => {
    const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const over = (e: DragEvent) => isFiles(e) && e.preventDefault()
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) return
      e.preventDefault()
      if (!e.dataTransfer?.files.length) return
      if ((e.target as HTMLElement).closest?.('[data-attach-zone]')) return
      void addFiles([...e.dataTransfer.files])
    }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => (window.removeEventListener('dragover', over), window.removeEventListener('drop', drop))
  }, [])
  // Esc stops a run from anywhere, unless a menu or dialog is using it.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role=menu],[role=dialog]')) return
      if (st.status === 'running' || st.status === 'approval') void stopRun()
    }
    addEventListener('keydown', h)
    return () => removeEventListener('keydown', h)
  }, [st.status])
  // Focus the composer when switching chats or starting a new chat, re-pin to the bottom, and fit textarea height to any persisted draft.
  const focusTick = composerFocusTick.value
  useEffect(() => {
    follow()
    const fitAndFocus = () => {
      const el = input.current
      if (!el) return
      // Not while the onboarding dialog is up: the composer would take the typing meant for it.
      if (settings.value?.onboarded !== false) el.focus()
      el.style.height = 'auto'
      el.style.height = Math.min(el.scrollHeight, 192) + 'px'
    }
    fitAndFocus()
    const raf = requestAnimationFrame(fitAndFocus)
    clearQuotes()
    return () => cancelAnimationFrame(raf)
  }, [id, focusTick])

  const doRewind = useCallback((tid: string, idx: number, restoreFiles: boolean) =>
    void rewindTo(tid, idx, restoreFiles).then((res) => {
      if (!res) return
      const { question } = splitQuotes(res.text)
      setDraft(question || res.text)
      input.current?.focus()
    }), [id])
  const handleRewind = useCallback((idx: number) => {
    if (!id) return
    // With file changes to put back, ask first; otherwise rewind straight away.
    void api.threads.rewindPreview(id, idx).catch(() => null).then((p) => (p?.files.length ? setRewindAsk({ id, idx, preview: p }) : doRewind(id, idx, false)))
  }, [id, doRewind])
  const handleFork = useCallback((idx: number, text: string) => {
    if (!id) return
    void forkThread(id, idx).then((forked) => {
      if (!forked) return
      const { question } = splitQuotes(text)
      setThreadDraft(question || text)
      requestAnimationFrame(() => {
        if (!input.current) return
        input.current.focus()
        input.current.style.height = 'auto'
        input.current.style.height = Math.min(input.current.scrollHeight, 192) + 'px'
      })
    })
  }, [id])

  const empty = st.blocks.length === 0
  const userName = settings.value?.profile.userName
  const welcomeLine = useMemo(() => pickGreeting(appMode.value, userName), [id, appMode.value, userName])

  const composer = (
    <div
      data-attach-zone
      class={cn('@container relative mx-auto w-full rounded-2xl border bg-card shadow-composer transition-[border-color,box-shadow] duration-200 focus-within:border-foreground/20 focus-within:shadow-composer-focus dark:focus-within:border-highlight/20', empty ? 'max-w-2xl' : 'max-w-3xl', over && 'border-primary ring-2 ring-primary/30')}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types.includes('Files')) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={(e) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(false)
      }}
      onDrop={(e) => {
        if (!e.dataTransfer?.files.length) return
        e.preventDefault()
        setOver(false)
        void addFiles([...e.dataTransfer.files])
      }}
    >
      {over && <div class="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl bg-card/90 text-[13px] font-medium text-primary">Drop it here to attach</div>}
      {queue.items.length > 0 && (
        <div class="space-y-1 border-b px-3 py-2">
          <div class="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            <span>{queue.paused ? `Queue paused · ${queue.items.length}` : `Queued · ${queue.items.length}`}</span>
            <span class="ml-auto flex gap-1 normal-case tracking-normal">
              {queue.paused && <button class="rounded-md px-1.5 py-0.5 text-primary hover:bg-primary/10" onClick={resumeQueue}>Resume</button>}
              <button class="rounded-md px-1.5 py-0.5 hover:bg-accent" onClick={clearQueued}>Clear</button>
            </span>
          </div>
          {queue.items.map((m, i) => (
            <div key={m.id} class="enter-soft flex items-center gap-2 rounded-md bg-muted/60 py-1 pl-2.5 pr-1 text-xs">
              <span class="w-3 shrink-0 text-muted-foreground">{i + 1}</span>
              <span class="min-w-0 flex-1 truncate">{m.text || m.attachments.map((a) => a.name).join(', ')}</span>
              {m.attachments.length > 0 && m.text && <span class="shrink-0 text-muted-foreground">+{m.attachments.length} file{m.attachments.length > 1 ? 's' : ''}</span>}
              <button class="shrink-0 rounded-md px-1.5 py-0.5 text-primary hover:bg-primary/10" title={running || blocked ? 'Stop the current work and send this' : 'Send this message'} onClick={() => (follow(), void sendNow(m.id))}>Send now</button>
              <Button variant="ghost" size="icon-xs" class="text-foreground shrink-0" aria-label="Remove from queue" onClick={() => void unqueue(m.id)}>
                <X size={12} />
              </Button>
            </div>
          ))}
        </div>
      )}
      {focus.value && !huddleLive && curThread && (
        <div class="flex px-3 pt-3">
          <span class="enter-soft inline-flex items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs text-primary">
            Talking to {focus.value.name}
            <Button variant="ghost" size="icon-xs" class="size-4 text-primary" aria-label={`Stop talking to ${focus.value.name}`} onClick={() => clearFocus(curThread.id)}>
              <X size={10} />
            </Button>
          </span>
        </div>
      )}
      {pending.value.length > 0 && (
        <div class="flex flex-wrap gap-1.5 px-3 pt-3">
          {pending.value.map((p) => (
            <AttachChip key={p.att.id} a={p.att} preview={p.preview} onRemove={() => removePending(p.att.id)} />
          ))}
        </div>
      )}
      {quotes.value.length > 0 && (
        <div class="flex flex-col gap-1.5 px-3 pt-3">
          {quotes.value.map((q, i) => (
            <div key={q.text + i} class="enter-soft group/q flex items-start gap-2 rounded-md border-l-2 border-primary/50 bg-muted/60 py-1.5 pl-2.5 pr-1.5 text-xs text-muted-foreground">
              <div class="min-w-0 flex-1">
                {q.from && <div class="mb-0.5 text-[11px] font-medium uppercase tracking-wide opacity-70">{q.from}</div>}
                <div class="line-clamp-2 whitespace-pre-wrap">{q.text}</div>
              </div>
              <Button variant="ghost" size="icon-xs" class="text-foreground shrink-0" aria-label="Remove quote" onClick={() => removeQuote(i)}>
                <X size={12} />
              </Button>
            </div>
          ))}
        </div>
      )}
      {!menuOpen && mentionOpen && <MentionMenu items={mentionList} pick={pick} onHover={setPick} onPick={(c) => { setDraft(applyItem(draft, c)); setPick(0) }} />}
      {menuPresence.mounted && (
        <div
          role="listbox"
          data-state={menuPresence.state}
          data-side="top"
          onAnimationEnd={menuPresence.onAnimationEnd}
          class="popover-motion absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 origin-bottom overflow-y-auto rounded-lg border bg-popover p-1.5 shadow-popover"
        >
          {shownMatches.map((c, i) => (
            <Fragment key={c.name}>
              {c.group !== shownMatches[i - 1]?.group && (
                <div role="presentation" class="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{c.group}</div>
              )}
              <button
                ref={i === pick ? (el: HTMLButtonElement | null) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                role="option"
                aria-selected={i === pick}
                class={cn('flex w-full scroll-mt-7 items-baseline gap-3 rounded-sm px-3 py-2 text-left text-[13px] transition-colors', i === pick ? 'bg-accent' : 'hover:bg-accent/60')}
                onMouseEnter={() => setPick(i)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  runCommand(c)
                }}
              >
                <span class="shrink-0 font-medium">{c.name}</span>
                <span class="min-w-0 truncate text-muted-foreground">{c.hint}</span>
              </button>
            </Fragment>
          ))}
        </div>
      )}
      <textarea
        ref={input}
        rows={1}
        value={draft}
        placeholder={blocked ? (asking ? 'Waiting on your answer above. You can line up a message meanwhile.' : 'Waiting on your call above. You can line up a message meanwhile.') : running ? `${personaName()} is on it. Type to line up your next message.` : appMode.value === 'code' ? 'Ask about this codebase, or describe what to build…' : 'What shall we get done?'}
        class="block max-h-48 w-full resize-none overflow-hidden bg-transparent px-4 pt-3.5 caret-primary outline-none placeholder:text-muted-foreground"
        onPaste={(e) => {
          const files = [...(e.clipboardData?.files ?? [])]
          if (!files.length) return // plain text pastes as usual
          e.preventDefault()
          void addFiles(files)
        }}
        onInput={(e) => {
          const t = e.target as HTMLTextAreaElement
          setDraft(t.value)
          setPick(0)
          t.style.height = 'auto'
          t.style.height = Math.min(t.scrollHeight, 192) + 'px'
        }}
        onKeyDown={(e) => {
          if (!menuOpen && mentionOpen) {
            const n = mentionList.length
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
              return
            }
            if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') {
              e.preventDefault()
              setDraft(applyItem(draft, mentionList[Math.min(pick, n - 1)]))
              setPick(0)
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              setDraft(draft.replace(/\s?@[A-Za-z0-9_-]*$/, ''))
              return
            }
          }
          if (menuOpen) {
            const n = matches.length
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
              return
            }
            if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') {
              e.preventDefault()
              runCommand(matches[Math.min(pick, n - 1)])
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              setDraft('')
              return
            }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault()
            submit()
          }
        }}
      />
      <div class="mt-3 flex min-w-0 items-center gap-1.5 px-2.5 pb-2.5">
        <input ref={picker} type="file" multiple hidden onChange={(e) => {
          const el = e.target as HTMLInputElement
          void addFiles([...(el.files ?? [])])
          el.value = ''
        }} />
        <Tip label="Attach files or images">
          <Button variant="ghost" size="icon" class="shrink-0" aria-label="Attach" onClick={() => picker.current?.click()}>
            <Paperclip size={14} />
          </Button>
        </Tip>
        <ModelPicker />
        <PermissionPicker />
        <HuddleToggle />
        <PlanToggle />
        <div class="ml-auto flex shrink-0 items-center gap-1.5">
          <ProviderUsageMeter />
          {(running || blocked) && (draft.trim() || pending.value.length > 0) && (
            <Button size="icon" class="size-8 rounded-full" onClick={submit} aria-label="Add to queue" title="Add to queue  Enter">
              <ListPlus size={15} />
            </Button>
          )}
          {running || blocked ? (
            <Button size="icon" variant="outline" class="pop size-8 rounded-full" onClick={() => void stopRun()} aria-label="Stop" title="Stop  Esc">
              <Square size={11} fill="currentColor" />
            </Button>
          ) : (
            <Button
              size="icon"
              class={cn('size-8 rounded-full transition-[background-color,color,transform] duration-200 ease-[var(--ease)]', (draft.trim() || pending.value.length) && !needsFolder ? 'scale-100' : 'scale-95')}
              disabled={(!draft.trim() && !pending.value.length) || needsFolder}
              onClick={submit}
              aria-label="Send"
              title={needsFolder ? 'Choose a project folder to start a code chat' : draft.trim() || pending.value.length ? undefined : 'Type a message to send'}
            >
              <ArrowUp size={15} />
            </Button>
          )}
        </div>
      </div>
    </div>
  )

  return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      <RewindDialog
        preview={rewindAsk?.preview ?? null}
        onChoose={(choice) => {
          const ask = rewindAsk
          setRewindAsk(null)
          if (ask && choice) doRewind(ask.id, ask.idx, choice === 'files')
        }}
      />
      <header
        class={cn('@container flex h-12 shrink-0 items-center gap-2 border-b transition-[padding,border-color] duration-[400ms] ease-[var(--ease)]', 'drag', empty ? 'border-transparent' : 'border-border')}
        style={{ paddingLeft: sidebarOpen ? 12 : HEADER_COLLAPSED_PL, paddingRight: paneOpen ? 12 : HEADER_RIGHT_CLEARANCE }}
      >
        {renamingTitle && curThread ? (
          <span class="no-drag -mx-1.5 inline-grid h-7 min-w-[88px] items-center rounded-md bg-accent/50 text-[14px] leading-7 font-medium">
            <span aria-hidden class="invisible col-start-1 row-start-1 truncate whitespace-pre px-1.5">
              {titleDraft || ' '}
            </span>
            <input
              ref={titleInputRef}
              value={titleDraft}
              onInput={(e) => setTitleDraft((e.currentTarget as HTMLInputElement).value)}
              class="col-start-1 row-start-1 h-7 w-full min-w-0 bg-transparent px-1.5 text-[14px] leading-7 font-medium caret-primary outline-none"
              maxLength={120}
              aria-label="Chat title"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commitTitleRename((e.currentTarget as HTMLInputElement).value)
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  cancelTitleRename()
                }
              }}
              onBlur={(e) => commitTitleRename((e.currentTarget as HTMLInputElement).value)}
            />
          </span>
        ) : (
          <>
            <span
              key={title}
              class={cn('min-w-[88px] truncate font-medium', titleChanged && 'enter-soft')}
            >
              {title}
            </span>
            {curThread && (
              <button
                type="button"
                title="Rename chat"
                aria-label="Rename chat"
                onClick={() => (setTitleDraft(title), setRenamingTitle(true))}
                class="no-drag -ml-1 grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
              >
                <Pencil size={12} />
              </button>
            )}
          </>
        )}
        {curThread?.mode === 'code' && curThread.id && <GitBadge key={curThread.id} threadId={curThread.id} />}
        {curThread?.mode === 'code' && curThread.id && <WorkersWaiting key={`w-${curThread.id}`} threadId={curThread.id} />}
        {curThread?.parentId && (
          parentThread ? (
            <Tip label={`Open parent chat: ${parentThread.title}`}>
              <button
                type="button"
                onClick={() => void selectThread(parentThread.id)}
                class="no-drag flex h-6 max-w-44 min-w-0 shrink items-center gap-1 rounded-full border border-border/60 bg-muted/80 px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <GitFork size={10} class="shrink-0" />
                <span class="truncate">from {parentThread.title}</span>
              </button>
            </Tip>
          ) : (
            <Badge shape="pill" class="h-6 gap-1">
              <GitFork size={10} class="shrink-0" />
              <span>Forked</span>
            </Badge>
          )
        )}
        {chip && (
          <Badge
            key={chip}
            role={chip === 'approval' || chip === 'asking' ? 'button' : undefined}
            title={chip === 'approval' || chip === 'asking' ? 'Jump to the request' : undefined}
            onClick={chip === 'approval' || chip === 'asking' ? () => follow() : undefined}
            variant={CHIP[chip][1]}
            shape="pill"
            class={cn(running && 'enter-soft', (chip === 'approval' || chip === 'asking') && 'no-drag', 'h-6 gap-1.5 whitespace-nowrap px-2.5', (chip === 'approval' || chip === 'asking') && 'cursor-pointer hover:brightness-95')}
          >
            {(chip === 'working' || chip === 'thinking' || chip === 'summarizing' || chip === 'approval' || chip === 'asking') && <span class="size-1.5 animate-pulse rounded-full bg-current" />}
            {CHIP[chip][0]}
          </Badge>
        )}
        <div class="ml-auto flex items-center gap-0.5">
          {st.usage && <ContextMeter used={st.usage.input} limit={st.usage.limit} onCompact={compactNow} disabled={running || blocked} />}
          {id && st.blocks.length > 0 && (
            <ForkButton disabled={running || blocked} onFork={() => forkThread(id)} />
          )}
        </div>
      </header>
      {huddle.value && huddle.value.status !== 'ended' && curThread && <HuddleRoster threadId={curThread.id} info={huddle.value} working={st.status === 'running' && huddle.value.status !== 'paused'} onOpenMember={(m) => openTrace(m.threadId, m.name)} />}
      <HuddleDialog open={huddleDialog.value !== null} threadId={id} start={huddleDialog.value ?? undefined} onClose={() => (huddleDialog.value = null)} />

      <QuoteOnSelect root={scroller} onAdd={() => input.current?.focus()} />
      {empty ? (
        <div ref={scroller} class="scroll-y flex flex-1 flex-col items-center justify-center px-6 pb-[8vh] pt-4">
          <div class="relative flex w-full max-w-2xl flex-col items-center">
            <button
              type="button"
              aria-label={theme.brand.shortName}
              onClick={() => setHop((n) => n + 1)}
              class="enter group/mark relative mb-3 flex cursor-pointer flex-col items-center text-foreground transition-transform duration-300 ease-[var(--ease-spring)] hover:-rotate-2 hover:scale-[1.04] focus-visible:outline-none"
              style={{ '--d': '0ms' }}
            >
              <Mark key={hop} size={56} hop={hop > 0} />
              <span
                aria-hidden
                key={`s-${hop}`}
                class={cn('-mt-1 h-1.5 w-8 rounded-full bg-foreground/12 blur-[2px] dark:bg-scrim/45', hop > 0 && 'animate-[mark-shadow_0.44s_var(--ease)]')}
              />
            </button>
            <h1 class="enter text-center text-[26px] font-medium tracking-[-0.03em] text-foreground" style={{ '--d': '35ms' }}>
              {welcomeLine}
            </h1>
            <p class="enter mt-1 text-center text-[14px] text-muted-foreground" style={{ '--d': '60ms' }}>
              {appMode.value === 'code' ? 'What shall we build today?' : 'What shall we work on today?'}
            </p>

            <div class="enter mt-6 flex w-full items-center gap-2 px-1" style={{ '--d': '85ms' }}>
              <span class="text-xs text-muted-foreground">{appMode.value === 'code' ? 'Working in' : 'Project'}</span>
              {(() => {
                const p = activeProject()
                const pendingFolder = id === null ? draftFolderPath.value : null
                const tree = workspaceTree.value
                const wsId = activeWorkspaceId.value ?? tree.workspaces[0]?.id
                const wsProjects = wsId ? tree.projects.filter((x) => x.workspaceId === wsId) : tree.projects
                const pickProject = (pid: string | null) => (id === null ? void setDraftProject(pid) : void moveThread(id, pid))
                return (
                  <Menu>
                    <MenuTrigger asChild>
                      <button class="flex items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-xs text-foreground shadow-card transition-colors hover:bg-accent">
                        <Folder size={12} class={cn(p?.folderPath || pendingFolder ? 'text-primary' : 'text-muted-foreground')} />
                        <span class="max-w-[220px] truncate font-medium">{p ? p.name : pendingFolder ? `${baseName(pendingFolder)} · new project` : appMode.value === 'code' ? 'Choose a project folder' : 'No project'}</span>
                        {p?.folderPath && (baseName(p.folderPath) !== p.name || p.extraFolders.length > 0) && (
                          <span class="text-muted-foreground">
                            ({baseName(p.folderPath)}
                            {p.extraFolders.length > 0 && ` +${p.extraFolders.length}`})
                          </span>
                        )}
                        <ChevronDown size={12} class="text-muted-foreground" />
                      </button>
                    </MenuTrigger>
                    <MenuContent align="start" class="w-60">
                      <MenuLabel>Project</MenuLabel>
                      {pendingFolder && (
                        <MenuItem disabled>
                          <Folder size={13} class="text-primary" />
                          <span class="flex-1 truncate">{baseName(pendingFolder)} · new project</span>
                          <Check size={13} class="text-primary" />
                        </MenuItem>
                      )}
                      {wsProjects.map((proj) => (
                        <MenuItem key={proj.id} onSelect={() => pickProject(proj.id)}>
                          <Folder size={13} class={cn(proj.folderPath ? 'text-primary' : 'text-muted-foreground')} />
                          <span class="flex-1 truncate">{proj.name}</span>
                          {p?.id === proj.id && <Check size={13} class="text-primary" />}
                        </MenuItem>
                      ))}
                      <MenuSeparator />
                      {appMode.value === 'code' ? (
                        <MenuItem onSelect={() => void addCodeProjectFromFolder()}>
                          <FolderPlus size={13} class="text-muted-foreground" />
                          <span class="flex-1 truncate">Add project folder…</span>
                        </MenuItem>
                      ) : (
                        <MenuItem onSelect={() => pickProject(null)}>
                          <span class="flex-1 truncate">No project</span>
                          {!p && <Check size={13} class="text-primary" />}
                        </MenuItem>
                      )}
                    </MenuContent>
                  </Menu>
                )
              })()}
            </div>

            <div class="enter mt-2 w-full" style={{ '--d': '105ms' }}>
              {composer}
            </div>

            <Setup class="mt-3 mb-0 w-full max-w-2xl" />

            <div class="mt-4 grid w-full grid-cols-1 gap-2 sm:grid-cols-3">
              {SUGGESTIONS[appMode.value].map((s, idx) => (
                <button
                  key={s.text}
                  style={{ '--d': `${135 + idx * 35}ms` }}
                  class="enter press group flex flex-col items-start gap-1.5 rounded-xl border bg-card/75 p-3 text-left shadow-card transition-colors hover:border-primary/30 hover:bg-card"
                  onClick={() => {
                    setDraft(s.text)
                    requestAnimationFrame(() => {
                      const el = input.current
                      if (!el) return
                      el.focus()
                      el.style.height = 'auto'
                      el.style.height = Math.min(el.scrollHeight, 192) + 'px'
                    })
                  }}
                >
                  <span class="grid size-7 place-items-center rounded-md bg-primary/10 text-primary transition-colors group-hover:bg-primary/15">
                    <s.icon size={14} />
                  </span>
                  <div class="min-w-0 w-full">
                    <div class="truncate text-[13px] font-medium text-foreground">{s.label}</div>
                    <div class="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{s.hint}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div ref={scroller} class="scroll-y flex-1">
            <Calm.Provider value={running ? calmSeq : Infinity}>
            <div key={id} class="mx-auto flex max-w-3xl flex-col gap-3 px-6 pt-6 pb-[10vh]">
              <Blocks
                st={st}
                status={st.status}
                actionsFor={id ?? undefined}
                onRewind={id ? handleRewind : undefined}
                onFork={id ? handleFork : undefined}
                scrollRef={scroller}
              />
              {st.status === 'stopped' && (
                <div class="flex items-center gap-2 text-xs text-muted-foreground">
                  <Square size={10} fill="currentColor" /> Stopped. Send a message to continue.
                </div>
              )}
              {(thinking || (running && writing && !groupLive)) && !huddleLive && <ThinkingRow label={st.compacting ? 'Summarizing our conversation' : writing ?? 'Working on it'} startedAt={writing && !thinking ? undefined : thinkingStartedAt(st)} />}
              {blocked && pendingApproval(st) && (
                <p class="flex items-center gap-1 text-muted-foreground">
                  Waiting for your decision <Caret />
                </p>
              )}
            </div>
            </Calm.Provider>
          </div>

          <div class="relative shrink-0 px-6 pb-5 pt-1">
            <div class="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-background to-transparent" />
            <div
              class={cn(
                'pointer-events-none absolute inset-x-0 -top-11 z-10 flex justify-center transition-[opacity,transform] duration-200 ease-[var(--ease)]',
                !atBottom ? 'translate-y-0 scale-100 opacity-100' : 'translate-y-2 scale-90 opacity-0'
              )}
            >
              <button
                type="button"
                tabIndex={!atBottom ? 0 : -1}
                aria-label="Jump to latest message"
                onClick={follow}
                class={cn(
                  'grid size-8 place-items-center rounded-full border bg-card/90 text-muted-foreground shadow-popover backdrop-blur-md transition-colors hover:bg-accent hover:text-foreground',
                  !atBottom && 'pointer-events-auto'
                )}
              >
                <ArrowDown size={14} />
              </button>
            </div>
            {pendingAsk && <AskPanel key={pendingAsk.callId} b={pendingAsk} />}
            <ReplyingLine />
            <div class={cn(pendingAsk && 'opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100')}>
              {composer}
            </div>
          </div>
        </>
      )}
    </main>
  )
}
