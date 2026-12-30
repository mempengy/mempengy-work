/**
 * Where a feature that works inside a chat joins the window. The chat, the composer, the editors and the settings ask here and do not
 * know the feature; the feature fills the slots once, before the first render (see `huddle/register.ts`). An empty slot adds nothing.
 */
import type { ComponentChildren, ComponentType } from 'preact';
import type { LucideIcon } from 'lucide-preact';
import type { Actor } from '@mempengy/shared/actor';
import type { AgentEvent, ThreadMode, ToolCall } from '@mempengy/shared/events';
import type { ThreadRow } from '@mempengy/shared/ipc';
import type { Block } from '@mempengy/shared/transcript';
import type { ToolWords } from './contrib-host/types';
import type { Item } from './groups';
import type { ContribTab } from './tabs';
import type { AvatarLook } from '@mempengy/themes/avatar-ids';

/** How an agent beside the persona is shown. */
export interface Look {
  name: string;
  initials: string;
  color: string;
  avatar?: AvatarLook;
}

/** A simple profile card shown in a popover for an expert, moderator, or user. */
export interface Profile {
  name: string;
  initials: string;
  color: string;
  avatar?: AvatarLook;
  role?: string;
  status?: string;
  statusDot?: string;
  bio?: string;
  action?: { label: string; run: () => void };
}

/** A part of a document an agent works on now. */
export interface Claim {
  artifactId: number;
  part: string;
  /** The document block the lock is on, when it is on one. */
  blockId?: string;
  actor: Actor;
}

/** Who else works in the open chat, beside the persona. */
export interface AgentSource {
  /** Whether the feature is on, so that a message may name its members. Reads a signal. */
  isEnabled: () => boolean;
  /** Undefined for a member no chat open in this window has. */
  nameOf: (memberId: string) => string | undefined;
  lookOf: (memberId: string) => Look;
  /** `threadId` is the chat it is drawn in; the focused one when left out. */
  lookNamed: (name: string, threadId?: string | null) => Look;
  profileOf: (memberId: string) => Profile;
  profileNamed: (name: string, threadId?: string | null) => Profile | undefined;
  claims: (threadId: string | null) => readonly Claim[];
  /** The user takes a part back from the member that holds it. */
  release: (claim: Claim) => void;
  /** The names a message may call on: the members of this chat and those who could be brought in. */
  allNames: () => string[];
  /** Fetches the names that are not at hand yet. */
  loadNames: () => void;
  /** Whether the one with this name is at work for the user in a chat, or waiting to start. */
  activityOf: (threadId: string, name: string) => 'replying' | 'queued' | undefined;
}

/** The message of the user's that a reply answers, as it is shown above the reply. */
export interface ReplyQuoteInfo {
  blockId: number;
  text: string;
}

/** What a feature says about a row of the transcript. */
export interface RowMarks {
  /** Not drawn here. */
  hidden?: boolean;
  /** Right after another row of the same author, whose name is not repeated. */
  isContinued?: boolean;
  /** For the feature's own `drawRow`. */
  note?: unknown;
  /** The user's message the row answers, to show above its words. */
  replyQuote?: ReplyQuoteInfo;
}

export interface TranscriptSlot {
  /**
   * Follows the rows of a transcript in order, and marks each one. `keepsLines`: the transcript is an agent's own, so what the feature
   * told it is shown as a message.
   */
  createMarker: (keepsLines: boolean) => (item: Item) => RowMarks;
  /** The replies that quote a message of the user's, by block id. */
  findReplyQuotes?: (blocks: Block[], personaName: string) => Map<number, ReplyQuoteInfo>;
  /** A first guess at the height of a row of the feature's, before it is measured. */
  rowHeight?: (block: Extract<Block, { kind: 'feature' }>) => number | undefined;
  /** Draws a row that is the feature's; undefined leaves it to the transcript. */
  drawRow: (block: Block, marks: RowMarks, keepsLines: boolean) => ComponentChildren | undefined;
  /** Goes round the words of the chat's own agent. */
  TextFrame: ComponentType<{ block: Extract<Block, { kind: 'text' }>; isContinued: boolean; children: ComponentChildren }>;
  /** The words of a user message. */
  UserText: ComponentType<{ text: string }>;
}

/** Someone who can be named with @ in the message box. */
export interface MentionEntry {
  /** Different from the others in its group. */
  id: string;
  group: string;
  name: string;
  hint: string;
  /** The draft with this entry written in. */
  applyTo: (draft: string) => string;
}

/** A way for the next message to be handled, switched on and off with a button or a slash command. */
export interface ModeSlot {
  command: string;
  /** What the command does, as the list of commands says it. */
  hint: string;
  /** `mode` is what a chat that does not exist yet will be for. */
  isOffered: (thread: ThreadRow | undefined, mode: ThreadMode) => boolean;
  toggle: (thread: ThreadRow | undefined) => void;
  Toggle: ComponentType;
}

/** A right-pane tab of the feature's own, listed in the … menu and the empty pane while it is offered. */
export interface PaneTabSlot {
  kind: ContribTab['kind'];
  /** `mode` is the pane's, for a new chat that has no thread yet. */
  isOffered: (thread: ThreadRow | undefined, mode?: ThreadMode) => boolean;
}

export interface SettingsSlot {
  id: `contrib:${string}`;
  label: string;
  blurb: (personaName: string) => string;
  icon: LucideIcon;
  isShown: (placeId: string | null) => boolean;
  Component: ComponentType;
}

/** The feature's switch among the experimental ones. */
export interface ExperimentalSlot {
  icon: LucideIcon;
  title: string;
  body: (personaName: string) => string;
  isEnabled: (placeId: string | null) => boolean;
  setEnabled: (isOn: boolean, placeId: string | null) => void;
}

/** Calls of the feature's tools that the transcript folds into one line, named `label`: "Hatched 3 experts". */
export interface ToolGroupSlot {
  /** The tools, by name; or all whose name starts with `prefix`. */
  tools?: string[];
  prefix?: string;
  label: (count: number) => string;
  /** A failed call still did this: a command that fails was run. */
  includesFailed?: boolean;
}

export interface ApprovalSlotProps {
  call: ToolCall;
  threadId?: string;
}

/** A warning on the card that asks about a call: a badge in its title and a line under the request. */
export interface ApprovalWarning {
  appliesTo: (toolName: string) => boolean;
  badge: string;
  note: (personaName: string) => string;
}

/** A section a feature adds to the Tasks list, for work it runs in the background for a chat. */
export interface TasksSlot {
  /** A hook: how many the chat has, and how many of them are running. Called on every render of the Tasks tab. */
  useCount: (threadId: string | null) => { total: number; running: number };
  Section: ComponentType;
}

const noTasks = { total: 0, running: 0 };

export const useFeatureTasks = (threadId: string | null) => chatSlots.tasks?.useCount(threadId) ?? noTasks;

export interface ChatSlots {
  /** The feature runs in this chat: its own view says who is working, and no document opens by itself. */
  isLive?: (threadId: string | null) => boolean;
  /** An event of a chat that is not kept in its transcript. */
  onMoment?: (threadId: string, ev: AgentEvent) => void;
  /** An event that joins a chat's transcript. */
  onEvent?: (threadId: string, ev: AgentEvent) => void;
  /** The user stops the open chat's run. */
  onStop?: (threadId: string) => void;
  onRewound?: (threadId: string) => void;
  /** Agents beside the persona that the user waits for, and a way to stop them; null when none. Reads signals. */
  awaited?: (threadId: string | null) => { stopLabel: string; stop: () => void } | null;
  /** The main process answered a message the user sent. */
  onSubmitted?: (threadId: string) => void;
  agents?: AgentSource;
  transcript?: TranscriptSlot;
  /** Cards for a single pending call that are the feature's own, by tool. */
  approvalCards?: Readonly<Record<string, ComponentType<ApprovalSlotProps>>>;
  /** Under the chat's header. */
  ChatStrip?: ComponentType<{ threadId: string | null; isRunning: boolean }>;
  /** Something the feature needs an answer to, where the agent's questions are asked; a question comes first. */
  composerCard?: { isShown: (threadId: string | null) => boolean; Component: ComponentType<{ threadId: string | null }> };
  /** In the header of a code chat, beside the run's own status. */
  HeaderBadge?: ComponentType<{ threadId: string }>;
  tasks?: TasksSlot;
  /** Just above the message box. */
  ComposerNote?: ComponentType<{ threadId: string | null }>;
  /** Inside the message box, before what is attached. */
  ComposerChip?: ComponentType<{ threadId: string }>;
  /** Whom the @ word at the end of the draft may name. A hook, called on every render of the message box. */
  useMentions?: (draft: string, isSlashing: boolean, isSlashMenuOpen: boolean) => MentionEntry[];
  mode?: ModeSlot;
  paneTab?: PaneTabSlot;
  settings?: SettingsSlot;
  experimental?: ExperimentalSlot;
  /** How the transcript says each of the feature's tool calls, by tool. */
  toolWords?: Readonly<Record<string, ToolWords>>;
  toolGroups?: readonly ToolGroupSlot[];
  /** Under the transcript's rows, where a feature shows what the run is doing live. */
  TranscriptTail?: ComponentType<{ threadId: string | null; blocks: Block[] }>;
  /** Whether something the feature shows live below the rows wants the room, so the plan above it folds. Reads signals. */
  holdsRoom?: (threadId: string | null) => boolean;
  /** Calls that go beyond the app, which the approval card says so about. */
  approvalWarnings?: readonly ApprovalWarning[];
  /** What the interface says while the model writes a call, for a tool that has its own words. */
  draftLabels?: Readonly<Record<string, string>>;
  /** The icon of the feature's tools, by the prefix of their names. */
  toolIcons?: Readonly<Record<string, LucideIcon>>;
  /** The infinitive a call is asked about in ("open Calculator"), for a tool that has its own; undefined for any other. */
  wantsOf?: (toolName: string, args: Record<string, unknown>) => string | undefined;
  /** What an approval card for the feature's tool is titled, for a tool that has its own; undefined for any other. */
  approvalTitleOf?: (toolName: string, args: Record<string, unknown>, personaName: string) => string | undefined;
  /** What a feature's tool shows in the chat itself (a tool with `chatView` in its manifest), by feature id: given the payload the tool returned. */
  chatViews?: Readonly<Record<string, ComponentType<{ payload: string }>>>;
  /** Places a feature's tools work in (a window, a page), which the transcript keeps a last view of. */
  workedViews?: readonly WorkedView[];
}

/** What a turn worked in, as a feature sees it. */
export interface WorkedTarget {
  /** One per place, so that a turn's calls in the same place are one. */
  key: string;
  /** The newest screenshot of the place in the turn. */
  image?: string;
  /** What the feature found out about the place from the call. */
  detail: unknown;
}

/** A kind of place the agent works in, and how the transcript shows it live and afterwards. */
export interface WorkedView {
  /** The place a tool call worked in, when it did. */
  workedIn: (block: Extract<Block, { kind: 'tool' }>) => { key: string; detail: unknown } | undefined;
  /** Whether the card at the end of the conversation stands for the place now, so it needs no card for its last view. */
  isLive: (threadId: string, target: WorkedTarget) => boolean;
  /** Whether a live card shows what the feature's tool call is working in, so the newest screenshot needs no copy. */
  showsLive: (threadId: string, toolName: string) => boolean;
  /** Whether a call is one of the feature's. */
  owns: (toolName: string) => boolean;
  LastView: ComponentType<{ threadId: string; target: WorkedTarget }>;
}

export const chatSlots: ChatSlots = {};

/** Draws two components one after the other, for a slot that more than one feature fills. */
function drawBoth<Props extends object>(first: ComponentType<Props>, second: ComponentType<Props>): ComponentType<Props> {
  const First = first as ComponentType<object>;
  const Second = second as ComponentType<object>;

  return (props: Props) => (
    <>
      <First {...props} />
      <Second {...props} />
    </>
  );
}

/** Two functions that each answer for their own tools, as one: the first answer that is not undefined. */
function firstAnswer<Args extends unknown[]>(
  first: ((...args: Args) => string | undefined) | undefined,
  second: ((...args: Args) => string | undefined) | undefined
): ((...args: Args) => string | undefined) | undefined {
  return first && second ? (...args) => first(...args) ?? second(...args) : (first ?? second);
}

const MERGED_SLOTS = new Set<keyof ChatSlots>([
  'ChatStrip',
  'TranscriptTail',
  'approvalCards',
  'toolWords',
  'draftLabels',
  'toolGroups',
  'approvalWarnings',
  'holdsRoom',
  'toolIcons',
  'workedViews',
  'wantsOf',
  'approvalTitleOf',
  'chatViews'
]);

/** Slots that more than one feature may fill are joined; single-slot fields fail fast if a second feature tries to claim them. */
export function fillChatSlots(slots: ChatSlots) {
  for (const key of Object.keys(slots) as (keyof ChatSlots)[]) {
    if (!MERGED_SLOTS.has(key) && slots[key] !== undefined && chatSlots[key] !== undefined && chatSlots[key] !== slots[key]) {
      throw new Error(`ChatSlot "${String(key)}" is already filled by another feature.`);
    }
  }

  const {
    ChatStrip,
    TranscriptTail,
    approvalCards,
    toolWords,
    draftLabels,
    toolGroups,
    approvalWarnings,
    holdsRoom,
    toolIcons,
    workedViews,
    wantsOf,
    approvalTitleOf,
    chatViews
  } = chatSlots;
  Object.assign(chatSlots, slots);
  if (ChatStrip && slots.ChatStrip) {
    chatSlots.ChatStrip = drawBoth(ChatStrip, slots.ChatStrip);
  }

  if (TranscriptTail && slots.TranscriptTail) {
    chatSlots.TranscriptTail = drawBoth(TranscriptTail, slots.TranscriptTail);
  }

  if (holdsRoom && slots.holdsRoom) {
    const [before, after] = [holdsRoom, slots.holdsRoom];
    chatSlots.holdsRoom = (threadId) => before(threadId) || after(threadId);
  }

  chatSlots.wantsOf = firstAnswer(wantsOf, slots.wantsOf);
  chatSlots.approvalTitleOf = firstAnswer(approvalTitleOf, slots.approvalTitleOf);
  chatSlots.toolIcons = { ...toolIcons, ...slots.toolIcons };
  chatSlots.chatViews = { ...chatViews, ...slots.chatViews };
  chatSlots.workedViews = [...(workedViews ?? []), ...(slots.workedViews ?? [])];
  chatSlots.approvalCards = { ...approvalCards, ...slots.approvalCards };
  chatSlots.toolWords = { ...toolWords, ...slots.toolWords };
  chatSlots.draftLabels = { ...draftLabels, ...slots.draftLabels };
  chatSlots.toolGroups = [...(toolGroups ?? []), ...(slots.toolGroups ?? [])];
  chatSlots.approvalWarnings = [...(approvalWarnings ?? []), ...(slots.approvalWarnings ?? [])];
}

export const isFeatureLive = (threadId: string | null) => chatSlots.isLive?.(threadId) ?? false;

/** Whether the pane may list a tab of this kind. Only the feature's own tab can be withheld. */
export const isTabOffered = (kind: string, thread: ThreadRow | undefined) => kind !== chatSlots.paneTab?.kind || chatSlots.paneTab.isOffered(thread);
