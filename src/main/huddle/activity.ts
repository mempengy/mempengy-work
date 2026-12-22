import { memberActor, type Actor } from '../../shared/actor';
import type { AgentEvent } from '../../shared/events';
import { categoryOf } from '../../shared/policy';
import type { ArtifactStore } from '../artifacts';
import type { HuddleStore, MemberRow } from './store';

export interface ActivityDeps {
  huddles: Pick<HuddleStore, 'get'>;
  artifacts: Pick<ArtifactStore, 'list'>;
  emit?: (threadId: string, ev: AgentEvent) => void;
  nameOf: (actor: Actor) => string;
  /** Tells the window the huddle changed. */
  publish: (huddleId: string) => void;
}

/** What each member is doing now, as its latest tool call says: editing, waiting, thinking. */
export class MemberActivity {
  private doing = new Map<string, string>();
  constructor(private d: ActivityDeps) {}

  get(threadId: string): string {
    return this.doing.get(threadId) ?? '';
  }

  /** Reads a member's run events and updates what it is doing, telling the window when that changes. */
  onEvent(m: MemberRow, ev: AgentEvent) {
    const threadId = m.threadId;
    if (ev.type === 'huddle_draft' && !ev.from) {
      // The member is writing a message: show it on the floor as it grows, and say so under its avatar.
      const huddle = this.d.huddles.get(m.huddleId);
      if (!huddle) {
        return;
      }

      const name = this.d.nameOf(memberActor(threadId));
      this.d.emit?.(huddle.threadId, { ...ev, from: memberActor(threadId), name });
      const doing = ev.to ? `asking ${ev.to}` : 'writing a post';
      if (this.doing.get(threadId) !== doing) {
        this.doing.set(threadId, doing);
        this.d.publish(m.huddleId);
      }
    } else if (ev.type === 'run_end') {
      this.doing.delete(threadId);
      const huddle = this.d.huddles.get(m.huddleId);
      if (huddle) {
        this.d.emit?.(huddle.threadId, { type: 'huddle_draft', from: memberActor(threadId), name: m.name, text: '', done: true });
      }

      this.d.publish(m.huddleId);
    } else if (ev.type === 'tool_start') {
      const args = (ev.call.args ?? {}) as Record<string, unknown>;
      const name = ev.call.name;
      let doing = 'thinking';
      if (categoryOf(name) === 'artifact') {
        const title = this.titleOf(m.huddleId, Number(args.artifact_id));
        doing = /^artifact_(read|list|lint|comments)/.test(name) ? `reading "${title ?? 'the documents'}"` : `editing "${title ?? 'a document'}"`;
      } else if (name === 'huddle_ask') {
        doing = `waiting on ${String(args.member ?? 'a member')}`;
      }

      this.doing.set(threadId, doing);
      this.d.publish(m.huddleId);
    } else if (ev.type === 'tool_end') {
      // The call is over: whatever the member does next, it is not still doing this. A status that outlives its call says "reading" while the log shows nothing.
      if (this.doing.get(threadId) !== 'thinking') {
        this.doing.set(threadId, 'thinking');
        this.d.publish(m.huddleId);
      }
    } else if (ev.type === 'tool_draft') {
      // The call is still being written, and a long one takes minutes: say so under the avatar until it starts.
      const title = categoryOf(ev.name) === 'artifact' && ev.artifactId !== undefined ? this.titleOf(m.huddleId, ev.artifactId) : undefined;
      const doing = categoryOf(ev.name) === 'artifact' ? `writing ${title ? `"${title}"` : 'a document'}` : `writing a ${ev.name.replace(/_/g, ' ')} call`;
      if (this.doing.get(threadId) !== doing) {
        this.doing.set(threadId, doing);
        this.d.publish(m.huddleId);
      }
    }
  }

  private titleOf(huddleId: string, artifactId: number): string | undefined {
    const parent = this.d.huddles.get(huddleId)?.threadId;

    return parent ? this.d.artifacts.list(parent).find((a) => a.id === artifactId)?.title : undefined;
  }
}
