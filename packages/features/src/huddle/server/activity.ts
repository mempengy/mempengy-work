import { type Actor, agentActor, type AgentEvent, categoryOf } from '@mempengy/shared/feature-api/shared';
import type { HuddleEvent } from '@mempengy/shared/features/huddle/common/events';
import type { ArtifactStore } from '@mempengy/feature-api/main';
import type { HuddleStore, MemberRow } from './store';

export interface ActivityDeps {
  huddles: Pick<HuddleStore, 'get'>;
  artifacts: Pick<ArtifactStore, 'list'>;
  emit?: (threadId: string, ev: HuddleEvent) => void;
  nameOf: (actor: Actor) => string;
  /** Tells the window the huddle changed. */
  publish: (huddleId: string) => void;
}

/** What each member is doing now, as its latest tool call says: editing, waiting, thinking. */
export class MemberActivity {
  private doing = new Map<string, string>();
  constructor(private deps: ActivityDeps) {}

  forget(threadId: string) {
    this.doing.delete(threadId);
    this.titleCache.delete(threadId);
  }

  get(threadId: string): string {
    return this.doing.get(threadId) ?? '';
  }

  /** Reads a member's run events and updates what it is doing, telling the window when that changes. */
  onEvent(member: MemberRow, ev: AgentEvent) {
    if (ev.type === 'message_draft') {
      this.onDraft(member, ev);
    } else if (ev.type === 'run_end') {
      this.onRunEnd(member);
    } else if (ev.type === 'tool_start') {
      this.show(member, this.doingFor(member.huddleId, ev.call));
    } else if (ev.type === 'tool_end') {
      // The call is over: whatever the member does next, it is not still doing this. A status that outlives its call says "reading" while the log shows nothing.
      this.showIfNew(member, 'Thinking');
    } else if (ev.type === 'tool_draft') {
      // The call is still being written, and a long one takes minutes: say so under the avatar until it starts.
      this.showIfNew(member, this.writingFor(member.huddleId, ev));
    }
  }

  private show(member: MemberRow, doing: string) {
    this.doing.set(member.threadId, doing);
    this.deps.publish(member.huddleId);
  }

  private showIfNew(member: MemberRow, doing: string) {
    if (this.doing.get(member.threadId) !== doing) {
      this.show(member, doing);
    }
  }

  /** The member is writing a message: show it on the floor as it grows, and say so under its avatar. */
  private onDraft(member: MemberRow, ev: Extract<AgentEvent, { type: 'message_draft' }>) {
    const huddle = this.deps.huddles.get(member.huddleId);
    if (!huddle) {
      return;
    }

    const name = this.deps.nameOf(agentActor(member.threadId));
    this.deps.emit?.(huddle.threadId, { ...ev, type: 'huddle_draft', from: agentActor(member.threadId), name });
    this.showIfNew(member, ev.to ? `Asking ${ev.to}` : 'Writing a post');
  }

  private onRunEnd(member: MemberRow) {
    this.doing.delete(member.threadId);
    const huddle = this.deps.huddles.get(member.huddleId);
    if (huddle) {
      this.deps.emit?.(huddle.threadId, { type: 'huddle_draft', from: agentActor(member.threadId), name: member.name, text: '', done: true });
    }

    this.deps.publish(member.huddleId);
  }

  private doingFor(huddleId: string, call: Extract<AgentEvent, { type: 'tool_start' }>['call']): string {
    const args = (call.args ?? {}) as Record<string, unknown>;
    if (categoryOf(call.name) === 'artifact') {
      const title = this.titleOf(huddleId, Number(args.artifact_id));

      return /^artifact_(read|list|lint|comments)/.test(call.name) ? `Reading "${title ?? 'the documents'}"` : `Editing "${title ?? 'a document'}"`;
    }

    return call.name === 'huddle_ask' ? `Waiting on ${String(args.member ?? 'a member')}` : 'Thinking';
  }

  private writingFor(huddleId: string, ev: Extract<AgentEvent, { type: 'tool_draft' }>): string {
    if (categoryOf(ev.name) !== 'artifact') {
      return `Writing a ${ev.name.replace(/_/g, ' ')} call`;
    }

    const title = ev.artifactId !== undefined ? this.titleOf(huddleId, ev.artifactId) : undefined;

    return `Writing ${title ? `"${title}"` : 'a document'}`;
  }

  private readonly titleCache = new Map<string, Map<number, string>>();

  private titleOf(huddleId: string, artifactId: number): string | undefined {
    const parent = this.deps.huddles.get(huddleId)?.threadId;
    if (!parent) {
      return undefined;
    }

    void this.deps.artifacts.list(parent).then((list) => {
      this.titleCache.set(parent, new Map(list.map((artifact) => [artifact.id, artifact.title])));
    });

    return this.titleCache.get(parent)?.get(artifactId);
  }
}
