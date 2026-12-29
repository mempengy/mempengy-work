import type { Fork, ThreadHooks, TranscriptStore } from '@mempengy/feature-api/main';
import type { ChatHatStore } from './hat-store';
import type { HuddleStore } from './store';

export interface HuddleThreadHooksDeps {
  huddles: Pick<HuddleStore, 'allMembers' | 'copyTo' | 'everyMember' | 'ofThread' | 'setFocus' | 'records'>;
  chatHats: Pick<ChatHatStore, 'copyThread'>;
  transcripts: Pick<TranscriptStore, 'focusAfter' | 'renameInTranscript' | 'transcriptHas'>;
  /** Removes what the huddle kept for the chat, once it is deleted. */
  drop: (threadId: string) => void | Promise<void>;
  /** Stops the chat's Huddle session and drops what is held in memory for the chat. */
  forget: (threadId: string) => void;
}

/**
 * The huddles the fork still has (those whose start is in the copied transcript) with their members: each member gets a copy of its
 * own chat and saved state, so the fork's experts know what the originals knew and the two chats never share a run.
 */
async function copyHuddles({ huddles, chatHats, transcripts }: HuddleThreadHooksDeps, { from, to, documents, comments, copyChat }: Fork) {
  const hatMap = chatHats.copyThread(from, to);
  const renames = new Map<string, string>();
  for (const huddle of huddles.ofThread(from)) {
    if (!(await transcripts.transcriptHas(to, huddle.id))) {
      continue;
    }

    const memberMap = new Map<string, string>();
    for (const member of huddles.everyMember(huddle.id)) {
      memberMap.set(member.threadId, await copyChat(member.threadId, member.name));
    }

    // The copy takes all its numbers at once.
    const { messages, questions, inbox } = huddles.records.rows;
    await huddles.records.reserveIds(messages.length + questions.length + inbox.length);
    const copy = huddles.copyTo(huddle.id, to, { docMap: documents, commentMap: comments, hatMap, memberMap });
    renames.set(huddle.id, copy.id);
    for (const [original, copied] of memberMap) {
      renames.set(original, copied);
    }
  }

  await huddles.records.flush();
  if (renames.size) {
    await transcripts.renameInTranscript(to, renames);
  }
}

/** What becomes of a chat's huddles, experts and focus when the chat is deleted, rewound or forked. */
export function huddleThreadHooks(deps: HuddleThreadHooksDeps): ThreadHooks {
  return {
    onDelete: deps.forget,
    onDeleted: deps.drop,
    // Members' chats are kept out of lists only by their huddle records, which go with this chat: they are deleted while those still say what they are.
    ownedChats: (threadId) => deps.huddles.allMembers(threadId).map((member) => member.threadId),
    // Who the user was talking to is put back as it was after the last message that is left.
    onRewound: (threadId, lastUserIndex) => {
      void deps.transcripts.focusAfter(threadId, lastUserIndex).then((focus) => {
        deps.huddles.setFocus(threadId, focus);
      });
    },
    onFork: (fork) => copyHuddles(deps, fork)
  };
}
