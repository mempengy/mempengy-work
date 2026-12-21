import { memberActor, memberIdOf, type Actor } from '../shared/actor'
import { MAX_MEMBERS, MAX_RUNNING_MEMBERS, MENTION_DEPTH_LIMIT, PRESET_HATS, THREAD_MESSAGE_LIMIT, type Hat } from '../shared/hats'
import type { ArtifactStore } from './artifacts'
import type { CommentStore } from './comments'
import type { ThreadStore } from './db'
import type { HuddleRow, HuddleStore, MemberRow, MessageRow, NewMessage } from './huddles'

/** The part of the run coordinator a huddle uses: starting a member or the facilitator, and asking whether one is busy. */
export interface HuddleRunner {
  start(threadId: string, text: string): void
  stop(threadId: string): void
  isBusy(threadId: string): boolean
}

export interface HuddleServiceDeps {
  huddles: HuddleStore
  threads: Pick<ThreadStore, 'create' | 'get'>
  artifacts: Pick<ArtifactStore, 'list'>
  comments: Pick<CommentStore, 'add'>
  runs: HuddleRunner
  /** Tokens spent by these chats since a time. */
  usage: (threadIds: string[], since: number) => number
  personaName: () => string
}

type Draft = Omit<NewMessage, 'huddleId'>

/**
 * The bus of a huddle. Every message is stored, then queued for each recipient; a recipient that is idle is started with its
 * waiting messages, one that is busy takes them at its next step (see `inboxFor`), and a member beyond the running limit waits
 * its turn. The facilitator is the parent chat itself, so its messages come through the same path.
 */
export class HuddleService {
  /** The depth of the message that last woke each chat: a message it sends next is one deeper. */
  private depthOf = new Map<string, number>()

  constructor(private d: HuddleServiceDeps) {}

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
    const unique = [...new Set(recipients)]
    for (const r of unique) this.d.huddles.queue(r, row.id)
    for (const r of unique) this.wake(r)
    return row
  }

  private runningMembers(huddleId: string): number {
    return this.d.huddles.members(huddleId).filter((m) => m.status === 'running').length
  }

  /** Starts a recipient with its waiting messages, if it is free to run. Nothing happens while the huddle is paused or ending. */
  private wake(recipient: string) {
    const huddle = this.huddleOf(recipient)
    if (!huddle || huddle.status !== 'running') return
    if (this.d.runs.isBusy(recipient)) return // its run takes the inbox at the next step
    const member = this.member(recipient)
    if (member) {
      if (member.status === 'removed') return
      if (this.runningMembers(huddle.id) >= MAX_RUNNING_MEMBERS) {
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

  /** The waiting messages of a chat, formatted, taken now. Used by its run at the next step. */
  inboxFor(threadId: string): string[] {
    if (this.huddleOf(threadId)?.status !== 'running') return [] // paused or ended: the messages wait
    const msgs = this.d.huddles.takeInbox(threadId)
    if (msgs.length) this.depthOf.set(threadId, Math.max(...msgs.map((m) => m.depth)))
    return msgs.map((m) => this.formatFor(m))
  }

  // The facilitator's calls

  /** Starts a huddle in a chat with the given experts. Each joins with its own thread and a brief. */
  start(threadId: string, goal: string, hatIds: string[]): HuddleRow {
    if (this.d.huddles.active(threadId)) throw new Error('This chat already has a huddle. Add experts to it with huddle_add.')
    if (!hatIds.length) throw new Error('Pick at least one expert.')
    if (hatIds.length > MAX_MEMBERS) throw new Error(`A huddle has at most ${MAX_MEMBERS} members.`)
    for (const id of hatIds) this.hatById(id)
    const huddle = this.d.huddles.create(threadId, goal.trim())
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
    let member: MemberRow
    if (past) {
      this.d.huddles.moveMember(past.threadId, huddle.id)
      member = this.d.huddles.member(past.threadId)!
    } else {
      const parent = this.d.threads.get(threadId)
      if (!parent) throw new Error('This chat no longer exists.')
      const thread = this.d.threads.create(parent.workspace, parent.model, hat.name, parent.projectId, threadId, parent.workspaceId, 'work', parent.permission)
      member = this.d.huddles.addMember(huddle.id, thread.id, hat)
    }
    const docs = this.d.artifacts.list(threadId).map((a) => `#${a.id} "${a.title}"`).join(', ') || 'none yet'
    const brief = `[Huddle] Goal: ${huddle.goal}\nDocuments in this chat: ${docs}.\nStart with your first take.`
    this.send(huddle.id, { from: 'persona', to: member.threadId, rootId: null, artifactId: null, quote: '', body: brief, depth: 0 }, [member.threadId])
    return this.d.huddles.member(member.threadId)!
  }

  private hatById(id: string): Hat {
    const hat = PRESET_HATS.find((h) => h.id === id)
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
    const recipients = [huddle.threadId]
    for (const name of mentions) {
      const m = this.d.huddles.memberByName(huddle.id, name)
      if (!m) throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`)
      if (m.threadId !== me.threadId) recipients.push(m.threadId)
    }
    return this.send(huddle.id, { from: memberActor(me.threadId), to: null, rootId: null, artifactId: null, quote: '', body, depth: this.depthOf.get(me.threadId) ?? 0 }, recipients)
  }

  /** Asks one member a question, in a new thread. With an artifact and a quote, also leaves a comment on that passage. */
  ask(threadId: string, name: string, question: string, artifactId?: number, quote?: string): MessageRow {
    const me = this.requireMember(threadId)
    const huddle = this.d.huddles.get(me.huddleId)!
    const target = this.d.huddles.memberByName(huddle.id, name)
    if (!target) throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`)
    if (target.threadId === me.threadId) throw new Error('You cannot ask yourself. Ask another member, or post to the floor with huddle_post.')
    const depth = (this.depthOf.get(me.threadId) ?? 0) + 1
    if (depth > MENTION_DEPTH_LIMIT) throw new Error('This exchange has gone too deep. Post to the floor with huddle_post so the facilitator can decide.')
    const body = question.trim()
    if (artifactId && quote) this.d.comments.add(huddle.threadId, artifactId, quote, `@${target.name} ${body}`, memberActor(me.threadId))
    return this.send(huddle.id, { from: memberActor(me.threadId), to: target.threadId, rootId: null, artifactId: artifactId ?? null, quote: quote ?? '', body, depth }, [target.threadId])
  }

  /** Replies in a member-to-member thread, up to its limit. A thread that fills is reported to the facilitator. */
  reply(threadId: string, rootId: number, text: string): MessageRow {
    const me = this.requireMember(threadId)
    const huddle = this.d.huddles.get(me.huddleId)!
    const root = this.d.huddles.message(rootId)
    if (!root || root.huddleId !== huddle.id) throw new Error(`There is no thread ${rootId} in this huddle.`)
    if (this.d.huddles.threadLength(root.id) >= THREAD_MESSAGE_LIMIT) {
      throw new Error(`Thread ${root.id} has reached its limit. If you still disagree, say so in one huddle_post to the facilitator.`)
    }
    const myActor = memberActor(me.threadId)
    const partner = root.from === myActor ? root.to! : (memberIdOf(root.from) ?? huddle.threadId)
    const body = text.trim()
    if (!body) throw new Error('A reply needs some text.')
    const row = this.send(huddle.id, { from: myActor, to: partner, rootId: root.id, artifactId: null, quote: '', body, depth: (this.depthOf.get(me.threadId) ?? 0) + 1 }, [partner])
    const messages = this.d.huddles.thread(root.id)
    if (messages.length >= THREAD_MESSAGE_LIMIT) {
      const other = this.nameOf(partner === huddle.threadId ? 'persona' : memberActor(partner))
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
  }

  /** The names of the members still in a huddle, for error messages. */
  private names(huddleId: string): string {
    return this.d.huddles.members(huddleId).map((m) => m.name).join(', ') || 'none'
  }

  // A run ended

  /**
   * A chat's run has ended. A member with unread messages is woken again, otherwise it goes idle unless it is finished. Then the
   * oldest queued member gets its turn.
   */
  onTurnEnd(threadId: string) {
    const m = this.member(threadId)
    if (m) {
      if (this.d.huddles.hasInbox(threadId)) this.wake(threadId)
      else if (m.status !== 'done' && m.status !== 'blocked' && m.status !== 'removed') this.d.huddles.setMemberStatus(threadId, 'idle')
    }
    const huddle = this.huddleOf(threadId)
    if (!huddle) return
    const queued = this.d.huddles.members(huddle.id).filter((x) => x.status === 'queued').sort((a, b) => a.createdAt - b.createdAt)[0]
    if (queued) this.wake(queued.threadId)
  }
}
