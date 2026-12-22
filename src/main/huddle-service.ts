import { memberActor, memberIdOf, type Actor } from '../shared/actor'
import { BUDGET_STEP_TOKENS, HUDDLE_POST_LIMIT, MAX_MEMBERS, MAX_RUNNING_MEMBERS, MENTION_DEPTH_LIMIT, PRESET_HATS, THREAD_MESSAGE_LIMIT, TOO_LONG, WRAP_UP_TIMEOUT_MS, type Hat } from '../shared/hats'
import type { ArtifactStore } from './artifacts'
import type { AgentEvent } from '../shared/events'
import type { HuddleInfo } from '../shared/ipc'
import type { CommentStore } from './comments'
import type { ThreadStore } from './db'
import type { ClaimStore } from './claims'
import type { HuddleRow, HuddleStore, MemberRow, MessageRow, NewMessage } from './huddles'

/** The part of the run coordinator a huddle uses: starting a member or the facilitator, and asking whether one is busy. */
export interface HuddleRunner {
  start(threadId: string, text: string): void
  stop(threadId: string): void
  isBusy(threadId: string): boolean
}

/** How a huddle talks. `directThreads: false` is the facilitator-only setup: members pass questions through the facilitator. */
export interface HuddleOptions {
  directThreads: boolean
  /** When false, a member's brief carries the floor so far, so it need not read the posts before its first take. */
  blindRound: boolean
  threadLimit: number
}

export const DEFAULT_HUDDLE_OPTIONS: HuddleOptions = { directThreads: true, blindRound: true, threadLimit: THREAD_MESSAGE_LIMIT }

export interface HuddleServiceDeps {
  huddles: HuddleStore
  threads: Pick<ThreadStore, 'create' | 'get'>
  artifacts: Pick<ArtifactStore, 'list'>
  comments: Pick<CommentStore, 'add' | 'reply' | 'resolve' | 'list'>
  runs: HuddleRunner
  /** Tokens spent by these chats since a time. */
  usage: (threadIds: string[], since: number) => number
  personaName: () => string
  /** The facilitator's latest answer: the summary, once a huddle is asked to end. */
  summaryOf?: (threadId: string) => string
  /** Claims a member holds are dropped when its run ends and when the huddle ends. */
  claims?: Pick<ClaimStore, 'releaseAll' | 'list'>
  /** Finds an expert by id: a preset, or one the user made. */
  hatOf?: (id: string) => Hat | undefined
  /** Tells the window: the huddle's state (to the chat) and a member's messages (saved in the chat). */
  emit?: (threadId: string, ev: AgentEvent) => void
}

type Draft = Omit<NewMessage, 'huddleId'>

const WRAP_UP = '[Huddle] Wrapping up. Finish the edit you are making, then call huddle_done with a one-line note. Start nothing new.'
const SUMMARY_REQUEST = '[Huddle] The huddle has ended. Write the summary for the user with three headings: Decided, Still open (each disagreement, with who holds which view and why), Next. Do not call any tools.'

/**
 * The bus of a huddle. Every message is stored, then queued for each recipient; a recipient that is idle is started with its
 * waiting messages, one that is busy takes them at its next step (see `inboxFor`), and a member beyond the running limit waits
 * its turn. The facilitator is the parent chat itself, so its messages come through the same path.
 */
/** The tools that work on the chat's documents. */
const DOC_TOOLS = /^(artifact_|flow_|a2ui_|html_|office_|pptx_|xlsx_)/

export class HuddleService {
  /** The depth of the message that last woke each chat: a message it sends next is one deeper. */
  private depthOf = new Map<string, number>()
  /** Members whose runs a pause stopped, so a resume can tell them to go on. */
  private stopped = new Set<string>()
  /** Huddles that used up their budget, until the user keeps going. */
  readonly budgetReached = new Set<string>()
  /** Huddles whose summary has been asked for. */
  private summaryAsked = new Set<string>()
  /** Wrap-up timers, one per huddle that is ending. */
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** What each member is doing now, as its latest tool call says: editing, waiting, thinking. */
  private doing = new Map<string, string>()

  constructor(
    private d: HuddleServiceDeps,
    /** The experiment switches. The defaults are the product's behaviour; the evals change them one at a time. */
    private options: HuddleOptions = DEFAULT_HUDDLE_OPTIONS
  ) {}

  // Who is who

  private member(threadId: string): MemberRow | undefined {
    return this.d.huddles.member(threadId)
  }

  /** The member's own record, or an error the model can act on. */
  private requireMember(threadId: string): MemberRow {
    const m = this.member(threadId)
    if (!m || m.status === 'removed') throw new Error('Only a member of a huddle can do this. This chat is not in one.')
    return m
  }

  /** The huddle a chat works in: a member's huddle, or the chat's own active one for the facilitator. */
  private huddleOf(threadId: string): HuddleRow | undefined {
    const m = this.member(threadId)
    if (m) return this.d.huddles.get(m.huddleId)
    return this.d.huddles.active(threadId)
  }

  private nameOf(actor: Actor): string {
    if (actor === 'user') return 'The user'
    if (actor === 'persona') return this.d.personaName()
    return this.d.huddles.member(memberIdOf(actor) ?? '')?.name ?? 'Member'
  }

  /**
   * How a waiting message reads to its recipient. Messages the huddle wrote itself already start with [Huddle] and are sent as they are;
   * a member's or the user's words get a line saying who said them.
   */
  private formatFor(m: MessageRow): string {
    if (m.from === 'persona') return m.body
    const name = this.nameOf(m.from as Actor)
    if (m.from === 'user') return `[Huddle] The user says to you:\n${m.body}`
    if (m.rootId !== null) return `[Huddle] ${name} replied in thread ${m.rootId}:\n${m.body}`
    if (m.to !== null) return `[Huddle] ${name} asks you in thread ${m.id}${m.quote ? ` about "${m.quote}"` : ''}:\n${m.body}`
    return `[Huddle] ${name} posted:\n${m.body}`
  }

  // Delivery

  /** Stores a message, queues it for each recipient and wakes them. */
  private send(huddleId: string, draft: Draft, recipients: string[]): MessageRow {
    const row = this.d.huddles.post({ ...draft, huddleId })
    const huddle = this.d.huddles.get(huddleId)!
    // A member's message is shown in the chat as a huddle message; the facilitator's own lines are shown as they are.
    if (draft.from !== 'persona') {
      const to = draft.to ? this.d.huddles.member(draft.to)?.name : undefined
      this.d.emit?.(huddle.threadId, { type: 'huddle_post', from: draft.from as Actor, name: this.nameOf(draft.from as Actor), text: draft.body, mentions: to ? [to] : [] })
    }
    // Once the huddle is ending, what members say to each other goes nowhere: a message that woke its recipient would start
    // another turn, whose answer would wake the first again, and the wrap-up would never finish.
    const unique = [...new Set(huddle.status === 'ending' && draft.from !== 'persona' ? recipients.filter((r) => r === huddle.threadId) : recipients)]
    for (const r of unique) this.d.huddles.queue(r, row.id)
    for (const r of unique) this.wake(r)
    this.publish(huddleId)
    return row
  }

  /** The huddle as the window shows it, to the chat it works in. Nothing is shown once it has ended. */
  publish(huddleId: string) {
    const h = this.d.huddles.get(huddleId)
    if (!h) return
    this.d.emit?.(h.threadId, { type: 'huddle_state', huddle: this.infoOf(huddleId) })
  }

  /** The chat's running (or ending or paused) huddle, as the window shows it. */
  info(threadId: string): HuddleInfo | null {
    const h = this.d.huddles.active(threadId)
    return h ? this.infoOf(h.id) : null
  }

  /** Member thread id to name, for every member the chat has had, so the window can label old messages. */
  memberNames(threadId: string): Record<string, string> {
    return Object.fromEntries(this.d.huddles.allMembers(threadId).map((m) => [m.threadId, m.name]))
  }

  /** The user speaks to one member: its words arrive as the user's own, in its thread. */
  tell(threadId: string, name: string, text: string): void {
    const huddle = this.d.huddles.active(threadId)
    if (!huddle) throw new Error('This chat has no huddle.')
    const m = this.d.huddles.memberByName(huddle.id, name)
    if (!m) throw new Error(`There is no member named "${name}".`)
    const body = text.trim()
    if (!body) return
    this.send(huddle.id, { from: 'user', to: m.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [m.threadId])
  }

  /** The live claims on every artifact of a chat. */
  private claimsOf(threadId: string): HuddleInfo['claims'] {
    if (!this.d.claims) return []
    return this.d.artifacts.list(threadId).flatMap((a) => this.d.claims!.list(a.id).map((c) => ({ artifactId: c.artifactId, part: c.part, actor: c.actor, expiresAt: c.expiresAt })))
  }

  private infoOf(huddleId: string): HuddleInfo | null {
    const h = this.d.huddles.get(huddleId)
    if (!h) return null
    const members = this.d.huddles.members(huddleId)
    return h.status === 'ended' ? null : {
      id: h.id,
      status: h.status,
      goal: h.goal,
      budgetTokens: h.budgetTokens,
      usedTokens: this.d.usage([h.threadId, ...members.map((m) => m.threadId)], h.startedAt),
      budgetReached: this.budgetReached.has(h.id),
      claims: this.claimsOf(h.threadId),
      members: members.map((m) => {
        const hat = this.d.hatOf?.(m.hatId) ?? PRESET_HATS.find((x) => x.id === m.hatId)
        const held = this.claimsOf(h.threadId).find((c) => c.actor === memberActor(m.threadId))
        const doing = held ? `editing "${held.part.replace(/^(heading|slide|range|node):/, '')}"` : this.doing.get(m.threadId) ?? ''
        return { threadId: m.threadId, hatId: m.hatId, name: m.name, initials: hat?.initials ?? m.name.slice(0, 2), color: hat?.color ?? 2, avatar: hat?.avatar, status: m.status, note: m.note, doing }
      })
    }
  }

  /** Reads a member's tool calls from its run, to say what it is doing now. */
  onEvent(threadId: string, ev: AgentEvent) {
    const m = this.member(threadId)
    if (!m) return
    if (ev.type === 'huddle_draft' && !ev.from) {
      // The member is writing a message: show it on the floor as it grows, and say so under its avatar.
      const huddle = this.d.huddles.get(m.huddleId)
      if (!huddle) return
      const name = this.nameOf(memberActor(threadId))
      this.d.emit?.(huddle.threadId, { ...ev, from: memberActor(threadId), name })
      const doing = ev.to ? `asking ${ev.to}` : 'writing a post'
      if (this.doing.get(threadId) !== doing) {
        this.doing.set(threadId, doing)
        this.publish(m.huddleId)
      }
    } else if (ev.type === 'run_end') {
      this.doing.delete(threadId)
      const huddle = this.d.huddles.get(m.huddleId)
      if (huddle) this.d.emit?.(huddle.threadId, { type: 'huddle_draft', from: memberActor(threadId), name: m.name, text: '', done: true })
      this.publish(m.huddleId)
    } else if (ev.type === 'tool_start') {
      const args = (ev.call.args ?? {}) as Record<string, unknown>
      const name = ev.call.name
      let doing = 'thinking'
      if (DOC_TOOLS.test(name)) {
        const title = this.titleOf(m.huddleId, Number(args.artifact_id))
        doing = /^artifact_(read|list|lint|comments)/.test(name) ? `reading "${title ?? 'the documents'}"` : `editing "${title ?? 'a document'}"`
      } else if (name === 'huddle_ask') doing = `waiting on ${String(args.member ?? 'a member')}`
      this.doing.set(threadId, doing)
      this.publish(m.huddleId)
    } else if (ev.type === 'tool_end') {
      // The call is over: whatever the member does next, it is not still doing this. A status that outlives its call says "reading" while the log shows nothing.
      if (this.doing.get(threadId) !== 'thinking') {
        this.doing.set(threadId, 'thinking')
        this.publish(m.huddleId)
      }
    } else if (ev.type === 'tool_draft') {
      // The call is still being written, and a long one takes minutes: say so under the avatar until it starts.
      const title = DOC_TOOLS.test(ev.name) && ev.artifactId !== undefined ? this.titleOf(m.huddleId, ev.artifactId) : undefined
      const doing = DOC_TOOLS.test(ev.name) ? `writing ${title ? `"${title}"` : 'a document'}` : `writing a ${ev.name.replace(/_/g, ' ')} call`
      if (this.doing.get(threadId) !== doing) {
        this.doing.set(threadId, doing)
        this.publish(m.huddleId)
      }
    }
  }

  private titleOf(huddleId: string, artifactId: number): string | undefined {
    const parent = this.d.huddles.get(huddleId)?.threadId
    return parent ? this.d.artifacts.list(parent).find((a) => a.id === artifactId)?.title : undefined
  }

  private runningMembers(huddleId: string): number {
    return this.d.huddles.members(huddleId).filter((m) => m.status === 'running').length
  }

  /**
   * Starts a recipient with its waiting messages, if it is free to run. Nothing happens while the huddle is paused or ended. While it
   * is ending, members still wake to finish and report, but the floor is not reopened.
   */
  private wake(recipient: string) {
    const huddle = this.huddleOf(recipient)
    if (!huddle || (huddle.status !== 'running' && huddle.status !== 'ending')) return
    if (this.d.runs.isBusy(recipient)) return // its run takes the inbox at the next step
    const member = this.member(recipient)
    if (huddle.status === 'ending') {
      // The facilitator speaks once, when the summary is asked for; a member that reported or was stopped does not start again.
      if (recipient === huddle.threadId && !this.summaryAsked.has(huddle.id)) return
      if (member && (member.status === 'done' || member.status === 'blocked')) return
    }
    if (member) {
      if (member.status === 'removed') return
      if (huddle.status === 'running' && this.runningMembers(huddle.id) >= MAX_RUNNING_MEMBERS) {
        this.d.huddles.setMemberStatus(recipient, 'queued')
        return
      }
    }
    const msgs = this.d.huddles.takeInbox(recipient)
    if (!msgs.length) return
    if (member) this.d.huddles.setMemberStatus(recipient, 'running')
    this.depthOf.set(recipient, Math.max(0, ...msgs.map((m) => m.depth)))
    this.d.runs.start(recipient, msgs.map((m) => this.formatFor(m)).join('\n\n'))
  }

  /** The waiting messages of a chat, formatted, taken now. Its run takes them at the next step. */
  inboxFor(threadId: string): string[] {
    const status = this.huddleOf(threadId)?.status
    if (status !== 'running' && status !== 'ending') return [] // paused or ended: the messages wait
    const msgs = this.d.huddles.takeInbox(threadId)
    if (msgs.length) this.depthOf.set(threadId, Math.max(...msgs.map((m) => m.depth)))
    return msgs.map((m) => this.formatFor(m))
  }

  // The facilitator's calls

  /** Starts a huddle in a chat with the given experts. Each joins with its own thread and a brief. */
  start(threadId: string, goal: string, hatIds: string[], title?: string): HuddleRow {
    if (this.d.huddles.active(threadId)) throw new Error('This chat already has a huddle. Add experts to it with huddle_add.')
    if (!hatIds.length) throw new Error('Pick at least one expert.')
    if (hatIds.length > MAX_MEMBERS) throw new Error(`A huddle has at most ${MAX_MEMBERS} members.`)
    for (const id of hatIds) this.hatById(id)
    const huddle = this.d.huddles.create(threadId, goal.trim())
    this.d.emit?.(threadId, { type: 'huddle_marker', at: 'start', huddleId: huddle.id, goal: huddle.goal, title: title?.trim() || undefined, ts: Date.now() })
    for (const id of hatIds) this.addMember(threadId, id)
    return this.d.huddles.get(huddle.id)!
  }

  /** Adds an expert to the chat's running huddle. A member that was in an earlier huddle here rejoins with its thread. */
  addMember(threadId: string, hatId: string): MemberRow {
    const huddle = this.d.huddles.active(threadId)
    if (!huddle) throw new Error('This chat has no huddle. Start one with huddle_start.')
    const hat = this.hatById(hatId)
    const current = this.d.huddles.members(huddle.id)
    if (current.length >= MAX_MEMBERS) throw new Error(`A huddle has at most ${MAX_MEMBERS} members.`)
    if (current.some((m) => m.hatId === hat.id)) throw new Error(`${hat.name} is already in this huddle.`)
    const past = this.d.huddles.pastMember(threadId, hat.id)
    let memberThreadId: string
    if (past) {
      this.d.huddles.moveMember(past.threadId, huddle.id)
      memberThreadId = past.threadId
    } else {
      const parent = this.d.threads.get(threadId)
      if (!parent) throw new Error('This chat no longer exists.')
      const thread = this.d.threads.create(parent.workspace, parent.model, hat.name, parent.projectId, threadId, parent.workspaceId, 'work', parent.permission)
      this.d.huddles.addMember(huddle.id, thread.id, hat)
      memberThreadId = thread.id
    }
    const docs = this.d.artifacts.list(threadId).map((a) => `#${a.id} "${a.title}"`).join(', ') || 'none yet'
    // With the blind round off, the brief carries the floor so far, so the member reads the others before its first take.
    const so = this.options.blindRound ? '' : this.d.huddles.floor(huddle.id).map((m) => this.formatFor(m)).join('\n\n')
    const brief = `[Huddle] Goal: ${huddle.goal}\nDocuments in this chat: ${docs}.${so ? `\nSo far:\n${so}` : ''}\nStart with your first take.`
    this.send(huddle.id, { from: 'persona', to: memberThreadId, rootId: null, artifactId: null, quote: '', body: brief, depth: 0 }, [memberThreadId])
    return this.d.huddles.member(memberThreadId)!
  }

  private hatById(id: string): Hat {
    const hat = this.d.hatOf?.(id) ?? PRESET_HATS.find((h) => h.id === id)
    if (!hat) throw new Error(`There is no expert "${id}". Use one of: ${PRESET_HATS.map((h) => h.id).join(', ')}.`)
    return hat
  }

  // The members' calls

  /** A message to the floor: the facilitator always gets it; members named in `mentions` get it too. */
  post(threadId: string, text: string, mentions: string[] = []): MessageRow {
    const me = this.requireMember(threadId)
    const huddle = this.d.huddles.get(me.huddleId)!
    const body = text.trim()
    if (!body) throw new Error('A message needs some text.')
    if (body.length > HUDDLE_POST_LIMIT) throw new Error(TOO_LONG)
    const recipients = [huddle.threadId]
    for (const name of mentions) {
      const m = this.d.huddles.memberByName(huddle.id, name)
      if (!m) throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`)
      if (m.threadId !== me.threadId) recipients.push(m.threadId)
    }
    return this.send(huddle.id, { from: memberActor(me.threadId), to: null, rootId: null, artifactId: null, quote: '', body, depth: this.depthOf.get(me.threadId) ?? 0 }, recipients)
  }

  /** Asks one member a question, in a new thread. With an artifact and a quote, also leaves a comment on that passage. */
  /** Whether members take their first turn without the others' posts (the default). */
  blindRound(): boolean {
    return this.options.blindRound
  }

  ask(threadId: string, name: string, question: string, artifactId?: number, quote?: string): MessageRow {
    const me = this.requireMember(threadId)
    const huddle = this.d.huddles.get(me.huddleId)!
    const target = this.d.huddles.memberByName(huddle.id, name)
    if (!target) throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`)
    if (target.threadId === me.threadId) throw new Error('You cannot ask yourself. Ask another member, or post to the floor with huddle_post.')
    const depth = (this.depthOf.get(me.threadId) ?? 0) + 1
    if (depth > MENTION_DEPTH_LIMIT) throw new Error('This exchange has gone too deep. Post to the floor with huddle_post so the facilitator can decide.')
    const body = question.trim()
    if (body.length > HUDDLE_POST_LIMIT) throw new Error(TOO_LONG)
    if (!this.options.directThreads) {
      return this.send(huddle.id, { from: 'persona', to: null, rootId: null, artifactId: null, quote: '', body: `[Huddle] ${this.nameOf(memberActor(me.threadId))} wants to ask ${target.name}: ${body}`, depth: 0 }, [huddle.threadId])
    }
    const commentId = artifactId && quote ? this.d.comments.add(huddle.threadId, artifactId, quote, `@${target.name} ${body}`, memberActor(me.threadId)).id : null
    return this.send(huddle.id, { from: memberActor(me.threadId), to: target.threadId, rootId: null, artifactId: artifactId ?? null, quote: quote ?? '', body, depth, commentId }, [target.threadId])
  }

  /** Replies in a member-to-member thread, up to its limit. A thread that fills is reported to the facilitator. */
  reply(threadId: string, rootId: number, text: string): MessageRow {
    const me = this.requireMember(threadId)
    const huddle = this.d.huddles.get(me.huddleId)!
    const root = this.d.huddles.message(rootId)
    if (!root || root.huddleId !== huddle.id) throw new Error(`There is no thread ${rootId} in this huddle.`)
    if (this.d.huddles.threadLength(root.id) >= this.options.threadLimit) {
      throw new Error(`Thread ${root.id} has reached its limit. If you still disagree, say so in one huddle_post to the facilitator.`)
    }
    const body = text.trim()
    if (!body) throw new Error('A reply needs some text.')
    if (body.length > HUDDLE_POST_LIMIT) throw new Error(TOO_LONG)
    const myActor = memberActor(me.threadId)
    const partner = root.from === myActor ? root.to! : (memberIdOf(root.from) ?? huddle.threadId)
    const row = this.send(huddle.id, { from: myActor, to: partner, rootId: root.id, artifactId: null, quote: '', body, depth: (this.depthOf.get(me.threadId) ?? 0) + 1 }, [partner])
    // A thread that started on a document comment answers on that comment, as the member.
    if (root.commentId) this.d.comments.reply(huddle.threadId, root.commentId, body, myActor)
    const messages = this.d.huddles.thread(root.id)
    if (messages.length >= this.options.threadLimit) {
      if (root.commentId) this.d.comments.resolve(huddle.threadId, root.commentId, true)
      const other = this.nameOf(memberActor(partner) as Actor)
      const last = messages.slice(-2).map((m) => `${this.nameOf(m.from as Actor)}: ${m.body}`).join('\n')
      this.send(huddle.id, { from: 'persona', to: huddle.threadId, rootId: null, artifactId: null, quote: '', body: `[Huddle] Thread ${root.id} between ${this.nameOf(root.from as Actor)} and ${other} is full. Last two messages:\n${last}`, depth: 0 }, [huddle.threadId])
    }
    return row
  }

  /** The member has finished its part (or is blocked), and says so to the facilitator. */
  done(threadId: string, note: string, status: 'done' | 'blocked' = 'done'): void {
    const me = this.requireMember(threadId)
    const huddle = this.d.huddles.get(me.huddleId)!
    this.d.huddles.setMemberStatus(me.threadId, status, note)
    this.send(huddle.id, { from: memberActor(me.threadId), to: null, rootId: null, artifactId: null, quote: '', body: `${status === 'blocked' ? 'Blocked' : 'Done'}. ${note}`, depth: 0 }, [huddle.threadId])
    if (huddle.status === 'running' && this.d.huddles.members(huddle.id).every((m) => m.status === 'done' || m.status === 'blocked')) this.end(huddle.id, 'natural')
    else this.maybeAskSummary(huddle.id)
  }

  /** The names of the members still in a huddle, for error messages. */
  private names(huddleId: string): string {
    return this.d.huddles.members(huddleId).map((m) => m.name).join(', ') || 'none'
  }

  // A run ended

  /**
   * A chat's run has ended. A member with unread messages is woken again; otherwise it goes idle unless it is finished. The oldest
   * queued member gets its turn, the budget is checked, and a facilitator whose summary is in ends the huddle.
   */
  onTurnEnd(threadId: string) {
    const m = this.member(threadId)
    if (m) {
      const ending = this.d.huddles.get(m.huddleId)?.status === 'ending'
      const unfinished = m.status !== 'done' && m.status !== 'blocked' && m.status !== 'removed'
      if (ending) {
        // A member whose run ends while the huddle winds up is finished: it cannot go on, and what is waiting for it is dropped.
        this.d.huddles.takeInbox(threadId)
        this.d.claims?.releaseAll(memberActor(threadId))
        if (unfinished) this.d.huddles.setMemberStatus(threadId, 'done', m.note || 'Stopped at the end of the huddle.')
        this.maybeAskSummary(m.huddleId)
      } else {
        if (!this.d.huddles.hasInbox(threadId)) this.d.claims?.releaseAll(memberActor(threadId))
        if (this.d.huddles.hasInbox(threadId)) this.wake(threadId)
        else if (unfinished) this.d.huddles.setMemberStatus(threadId, 'idle')
      }
    }
    const huddle = this.huddleOf(threadId)
    if (!huddle) return
    if (huddle.status === 'ending' && huddle.threadId === threadId && this.summaryAsked.has(huddle.id)) {
      this.finish(huddle.id)
      return
    }
    if (huddle.status === 'running') {
      const queued = this.d.huddles.members(huddle.id).filter((x) => x.status === 'queued').sort((a, b) => a.createdAt - b.createdAt)[0]
      if (queued) this.wake(queued.threadId)
      this.checkBudget(huddle)
    }
    this.publish(huddle.id)
  }

  // Ending, stopping and resuming

  /** The huddle ends: members wrap up, and once they have all reported, the facilitator writes the summary. */
  end(huddleId: string, how: 'natural' | 'user' | 'budget') {
    const huddle = this.d.huddles.get(huddleId)
    if (!huddle || huddle.status === 'ended' || huddle.status === 'ending') return
    this.d.huddles.setStatus(huddleId, 'ending')
    this.stopped.clear()
    if (how === 'budget') this.budgetReached.add(huddleId)
    const live = this.d.huddles.members(huddleId).filter((m) => m.status === 'running' || m.status === 'idle' || m.status === 'queued')
    for (const m of live) this.send(huddleId, { from: 'persona', to: m.threadId, rootId: null, artifactId: null, quote: '', body: WRAP_UP, depth: 0 }, [m.threadId])
    this.clearTimer(huddleId)
    this.timers.set(huddleId, setTimeout(() => this.forceWrapUp(huddleId), WRAP_UP_TIMEOUT_MS).unref())
    this.maybeAskSummary(huddleId)
    this.publish(huddleId)
  }

  /** Waiting for members is over: any still running is stopped, and the summary is asked for. */
  private forceWrapUp(huddleId: string) {
    for (const m of this.d.huddles.members(huddleId)) {
      if (m.status === 'running' && this.d.runs.isBusy(m.threadId)) this.d.runs.stop(m.threadId)
      if (m.status !== 'done' && m.status !== 'blocked' && m.status !== 'removed') this.d.huddles.setMemberStatus(m.threadId, 'blocked', 'Did not finish before the huddle ended.')
    }
    this.askSummary(huddleId)
  }

  /** Asks for the summary once no member is still working. */
  private maybeAskSummary(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId)
    if (!huddle || huddle.status !== 'ending') return
    const waiting = this.d.huddles.members(huddleId).some((m) => m.status === 'running' || m.status === 'idle' || m.status === 'queued')
    if (!waiting) this.askSummary(huddleId)
  }

  private askSummary(huddleId: string) {
    if (this.summaryAsked.has(huddleId)) return
    const huddle = this.d.huddles.get(huddleId)
    if (!huddle) return
    this.summaryAsked.add(huddleId)
    this.clearTimer(huddleId)
    this.send(huddleId, { from: 'persona', to: huddle.threadId, rootId: null, artifactId: null, quote: '', body: SUMMARY_REQUEST, depth: 0 }, [huddle.threadId])
  }

  /**
   * Stops everything now: every member's run and the facilitator's, with no summary asked for, so a huddle that is eating tokens
   * stops at once. The huddle is recorded as ended and members that had not finished are marked blocked.
   */
  forceStop(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId)
    if (!huddle || huddle.status === 'ended') return
    this.clearTimer(huddleId)
    this.summaryAsked.delete(huddleId)
    this.stopped.clear()
    // Mark first, so a run that ends because of the stop is not woken or restarted by onTurnEnd.
    this.d.huddles.setStatus(huddleId, 'paused')
    for (const m of this.d.huddles.members(huddleId)) {
      this.d.huddles.takeInbox(m.threadId)
      if (m.status !== 'done' && m.status !== 'blocked' && m.status !== 'removed') this.d.huddles.setMemberStatus(m.threadId, 'blocked', 'Stopped by the user.')
      this.d.claims?.releaseAll(memberActor(m.threadId))
      if (this.d.runs.isBusy(m.threadId)) this.d.runs.stop(m.threadId)
    }
    this.d.huddles.takeInbox(huddle.threadId)
    if (this.d.runs.isBusy(huddle.threadId)) this.d.runs.stop(huddle.threadId)
    this.d.huddles.end(huddleId, '')
    this.d.emit?.(huddle.threadId, { type: 'huddle_marker', at: 'end', huddleId, ts: Date.now() })
    this.publish(huddleId)
  }

  /** The facilitator's summary is in: the huddle is recorded as ended with it. */
  private finish(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId)!
    this.summaryAsked.delete(huddleId)
    this.clearTimer(huddleId)
    for (const m of this.d.huddles.members(huddleId)) this.d.claims?.releaseAll(memberActor(m.threadId))
    this.d.huddles.end(huddleId, (this.d.summaryOf?.(huddle.threadId) ?? '').trim())
    this.d.emit?.(huddle.threadId, { type: 'huddle_marker', at: 'end', huddleId, ts: Date.now() })
    this.publish(huddleId)
  }

  private clearTimer(huddleId: string) {
    const t = this.timers.get(huddleId)
    if (t) clearTimeout(t)
    this.timers.delete(huddleId)
  }

  /** Pauses the huddle: running members are stopped mid-task and no summary is written. */
  stopAll(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId)
    if (!huddle || huddle.status === 'ended') return
    this.clearTimer(huddleId)
    for (const m of this.d.huddles.members(huddleId)) {
      if (m.status !== 'running') continue
      this.d.runs.stop(m.threadId)
      this.stopped.add(m.threadId)
      this.d.huddles.setMemberStatus(m.threadId, 'idle')
    }
    this.d.huddles.setStatus(huddleId, 'paused')
    // The moderator is part of the pause: it stops too, and wakes again when the huddle resumes.
    if (this.d.runs.isBusy(huddle.threadId)) this.d.runs.stop(huddle.threadId)
    this.publish(huddleId)
  }

  /**
   * At start-up no run is alive, so a huddle the last session left running or ending is not running any more. It is paused, its working
   * members are marked stopped, and the user can resume it (they pick up where they stopped) or end it with a summary.
   */
  recover() {
    for (const h of this.d.huddles.unfinished()) {
      if (h.status !== 'running' && h.status !== 'ending') continue
      for (const m of this.d.huddles.members(h.id)) {
        if (m.status !== 'running' && m.status !== 'queued') continue
        this.d.huddles.setMemberStatus(m.threadId, 'idle')
        this.stopped.add(m.threadId)
      }
      this.d.huddles.setStatus(h.id, 'paused')
    }
  }

  /** Carries on after a pause: members that were stopped are told to continue where they stopped. */
  resume(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId)
    if (!huddle || huddle.status !== 'paused') return
    this.d.huddles.setStatus(huddleId, 'running')
    for (const threadId of this.stopped) {
      const m = this.member(threadId)
      if (!m || m.huddleId !== huddleId || m.status === 'removed') continue
      this.send(huddleId, { from: 'persona', to: threadId, rootId: null, artifactId: null, quote: '', body: '[Huddle] Resumed. Continue where you stopped.', depth: 0 }, [threadId])
    }
    this.stopped.clear()
    this.wakeFloor(huddleId)
    this.publish(huddleId)
  }

  /** The user lets a huddle that used its budget go on, with one more step of tokens. */
  keepGoing(huddleId: string) {
    this.d.huddles.addBudget(huddleId, BUDGET_STEP_TOKENS)
    this.budgetReached.delete(huddleId)
    this.resume(huddleId)
  }

  /** A short line on who is in a chat's huddle, for the facilitator's reply. */
  members(threadId: string): string {
    const huddle = this.d.huddles.active(threadId)
    if (!huddle) return ''
    return `Members: ${this.names(huddle.id)}.`
  }

  /** The user mentioned a member in a comment: the member hears it in the huddle and answers on that comment thread. */
  mentionInComment(threadId: string, name: string, commentId: number): void {
    const huddle = this.d.huddles.active(threadId)
    if (!huddle) return
    const m = this.d.huddles.memberByName(huddle.id, name)
    if (!m) return
    const c = this.d.comments.list(threadId).find((x) => x.id === commentId)
    if (!c) throw new Error(`There is no comment #${commentId}.`)
    const body = `[Huddle] The user mentioned you in comment thread #${commentId} on "${c.quote.slice(0, 200)}": ${c.body}\nAnswer with artifact_comment_reply id ${commentId}.`
    this.send(huddle.id, { from: 'persona', to: m.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [m.threadId])
  }

  /** The facilitator ends its chat's huddle, after the members have wrapped up. */
  endFor(threadId: string) {
    const huddle = this.d.huddles.active(threadId)
    if (!huddle) throw new Error('This chat has no huddle.')
    this.end(huddle.id, 'natural')
  }

  /** Removes a member: its run is stopped. Removing the last one ends the huddle. */
  remove(threadId: string, name: string) {
    const huddle = this.d.huddles.active(threadId)
    if (!huddle) throw new Error('This chat has no huddle.')
    const m = this.d.huddles.memberByName(huddle.id, name)
    if (!m) throw new Error(`There is no member named "${name}".`)
    if (this.d.runs.isBusy(m.threadId)) this.d.runs.stop(m.threadId)
    this.stopped.delete(m.threadId)
    this.d.huddles.setMemberStatus(m.threadId, 'removed')
    if (!this.d.huddles.members(huddle.id).length) this.end(huddle.id, 'user')
    this.publish(huddle.id)
  }

  /** Pauses the huddle when it has used its budget: members are stopped, and the user decides what happens next. */
  private checkBudget(huddle: HuddleRow) {
    const threads = [huddle.threadId, ...this.d.huddles.members(huddle.id).map((m) => m.threadId)]
    if (this.d.usage(threads, huddle.startedAt) < huddle.budgetTokens) return
    this.budgetReached.add(huddle.id)
    this.stopAll(huddle.id)
  }

  /** The facilitator gets its waiting messages when a paused huddle resumes. */
  private wakeFloor(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId)
    if (huddle) this.wake(huddle.threadId)
  }
}
