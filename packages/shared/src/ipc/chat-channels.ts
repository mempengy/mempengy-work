import type { Attachment } from '../attachments';
import type { AskAnswer, Decision, PermissionMode, ThreadMode } from '../events';
import type { ChatSnapshot, LiveChat } from '../session';
import type { ContentHit, FolderDetails, JobInfo, RewindPreview, SideChatInfo, SideChatSource, ThreadEnvironment, ThreadItem, ThreadRow } from './chats';
import type { SubmitResult } from './common';

/** Chats: their list, messages, runs, queue, side chats, jobs and attachments. */
export interface ChatIpc {
  /** These act on the folder the chat works in, which the main process looks up itself. */
  'folder:details': (threadId: string) => FolderDetails;
  'folder:reveal': (threadId: string) => void;
  'folder:openRepository': (threadId: string) => void;
  'folder:openIn': (threadId: string, appId: string) => void;
  /** The branch and uncommitted counts of the chat's project folder, or null when it is not a git repository. */
  'threads:list': () => ThreadRow[];
  'threads:page': (offset: number, size: number) => { rows: ThreadRow[]; more: boolean };
  'threads:titles': (query: string, mode: ThreadMode) => ThreadRow[];
  'threads:search': (query: string) => ContentHit[];
  // oxlint-disable-next-line max-params -- IPC contract shared with the main process
  'threads:create': (
    title?: string,
    projectId?: string | null,
    workspaceId?: string | null,
    mode?: ThreadMode,
    deferCodeProject?: boolean,
    permission?: PermissionMode
  ) => ThreadRow;
  'threads:setPlan': (id: string, on: boolean) => void;
  /** Switches one of a feature's modes on or off for a chat. */
  'threads:setMode': (id: string, feature: string, on: boolean) => void;
  'threads:setPermission': (id: string, permission: PermissionMode) => void;
  /** Refused while the chat, or one that follows its choice, is running. */
  'threads:setSandbox': (id: string, isEnabled: boolean) => void;
  'threads:environment': (id: string) => ThreadEnvironment;
  'threads:move': (id: string, projectId: string | null) => void;
  'threads:moveWorkspace': (id: string, workspaceId: string | null) => void;
  'threads:rename': (id: string, title: string) => void;
  'threads:delete': (id: string) => void;
  'threads:load': (id: string) => ThreadItem[];
  /** Asks where to save, then writes the chat there as Markdown. Returns the path, or null if the user cancelled. */
  'threads:export': (id: string, options?: { reasoning?: boolean; toolCalls?: boolean }) => string | null;
  /** Formats a chat as Markdown for browser download without a native save dialog. */
  'threads:exportMarkdown': (id: string, options?: { reasoning?: boolean; toolCalls?: boolean }) => { filename: string; content: string };
  /** A window starts receiving `chat:delta`s. Returns the chats working right now. Safe to call again after a reload. */
  'chat:attach': () => LiveChat[];
  /** A chat's current state and where it is in its sequence. Apply deltas with a higher `seq` on top of it. */
  'chat:snapshot': (id: string) => ChatSnapshot;
  /**
   * What the user wrote in the composer. The main process decides who it is for (the names in it, the expert the user is talking to) and
   * whether it goes out now or waits for the agent.
   */
  'chat:submit': (threadId: string, text: string, attachments: Attachment[]) => SubmitResult;
  'threads:rewindPreview': (id: string, userIndex: number) => RewindPreview;
  'threads:rewind': (id: string, userIndex: number, restoreFiles?: boolean) => { text: string; attachments?: Attachment[] };
  'threads:fork': (id: string, userIndex?: number) => ThreadRow;
  'threads:createSideChat': (id: string, userIndex: number | undefined, source: SideChatSource) => ThreadRow;
  'sideChats:list': (id: string) => SideChatInfo[];
  'agent:send': (threadId: string, text: string, attachments?: Attachment[]) => void;
  'attachments:add': (name: string, mime: string, bytes: Uint8Array) => Attachment;
  'attachments:data': (id: string) => string | null;
  'attachments:remove': (id: string) => void;
  'agent:resume': (threadId: string, decisions: Decision[]) => void;
  'agent:answer': (threadId: string, callId: string, answers: AskAnswer[] | null) => void;
  /** Stops the run. If it is waiting on an approval or a question, that is rejected or skipped first. */
  'agent:stop': (threadId: string) => void;
  'queue:remove': (threadId: string, id: string) => void;
  /** Stops the run under way, if any, and sends this waiting message. */
  'queue:sendNow': (threadId: string, id: string) => 'sent' | 'missingModel' | 'missingMessage';
  'queue:clear': (threadId: string) => void;
  /** A message a sub-agent never got becomes one for the chat: it is sent now if the agent is free, and waits if not. */
  'queue:release': (threadId: string, id: string) => void;
  /** A message for the sub-agent of a `task` call. False when it is no longer working, or the queue is full. */
  'subagent:steer': (threadId: string, task: string, text: string) => boolean;
  /** Lifts the pause a stop or error put on the queue, and sends the next message if the agent is free. */
  'queue:resume': (threadId: string) => void;
  'agent:compact': (threadId: string) => void;
  /** Carries on a run that was cut off by a restart or a lost computer. False when the chat is not in that state. */
  'agent:resumeLost': (threadId: string) => boolean;
  'jobs:list': (threadId: string) => JobInfo[];
  'jobs:output': (id: string, from: number) => { text: string; next: number; skipped: number };
  'jobs:kill': (id: string) => void;
  'jobs:clear': (threadId: string) => void;
}
