import type { AgentEvent } from '@mempengy/shared/events';
import { partialString } from '@mempengy/shared/partial';

/** Arguments that name what a call is about, such as a file or a title. Reported once whole. */
const SUBJECT_ARGS = ['name', 'title', 'heading', 'file_path', 'path', 'url', 'app', 'key', 'member', 'query', 'part', 'symbol', 'branch'];

/** The subject arguments a call has so far, from the start of its JSON. */
function subjectOf(head: string): Record<string, string> {
  const found = SUBJECT_ARGS.map((key) => [key, partialString(head, key)] as const);

  return Object.fromEntries(found.flatMap(([key, field]) => (field?.closed && field.value ? [[key, field.value]] : [])));
}

interface DraftedCall {
  index: number;
  name: string;
  chars: number;
  /** The first of its arguments, enough to read an id and a subject from. */
  head: string;
}

/** What the interface is told about a call that is still being written. */
export function toolDraftEvent({ index, name, chars, head }: DraftedCall): AgentEvent {
  const id = /"artifact_id"\s*:\s*(\d+)/.exec(head);
  const subject = subjectOf(head);

  return {
    type: 'tool_draft',
    index,
    name,
    chars,
    ...(id ? { artifactId: Number(id[1]) } : {}),
    ...(Object.keys(subject).length ? { subject } : {})
  };
}
