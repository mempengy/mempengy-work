import { isPreparingSession, pendingQueueIdsOf } from '@/session-progress';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { addFiles, pendingOf } from '@/attachments';
import { queueOf } from '@/agent';
import { runningJobs } from '@/jobs';
import { forChat } from '@mempengy/shared/queue';
import { changeNewChat, focusedNewChat, notice, personaName, setPlanMode, settings, settingsOpen, settingsTab, sourceOf } from '@/state';
import type { ThreadMode } from '@mempengy/shared/events';
import type { SkillInfo, ThreadRow } from '@mempengy/shared/ipc';
import { cn } from '@/lib/utils';
import { api, currentPlace, hostCapabilities } from '@/api';
import { chatSlots, type MentionEntry } from '@/chat-slots';
import { copy } from '@mempengy/themes/active';
import type { TState } from '@mempengy/shared/transcript';
import { CommandMenu } from './CommandMenu';
import { commands, skillCommands, type Command } from './commands';
import { ComposerAttachments } from './ComposerAttachments';
import { ComposerToolbar } from './ComposerToolbar';
import { MentionMenu } from './MentionMenu';
import { useComposerMentions } from '../comments/use-mentions';
import { handleListKey } from './composer-keys';
import { focusFitted } from './chat-hooks';
import { fitHeight } from './fit-height';
import { QueuedMessages } from './QueuedMessages';
import { submitDraft } from './submit-message';
import { useComposerDrop, useWindowFileDrop } from './use-file-drop';
import { focusedPaneId } from '@/state/pane-workspace';
import { useComposerKey, usePaneContext, usePaneMode, usePaneNewChat, usePaneProject } from '@/pane-context';

interface ComposerProps {
  /** Null on the new-chat page. */
  id: string | null;
  thread: ThreadRow | undefined;
  st: TState;
  /** The chat has no messages yet. */
  empty: boolean;
  draft: string;
  setDraft: (text: string) => void;
  /** Called with a message handed over, and whether it was taken. */
  clearSentDraft: (threadId: string | null, submitted: string) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  onCompact: () => void;
}

interface PlaceholderState {
  mode: ThreadMode;
  blocked: boolean;
  asking: boolean;
  running: boolean;
  hasJobs: boolean;
}

function composerPlaceholder({ mode, blocked, asking, running, hasJobs }: PlaceholderState): string {
  if (blocked) {
    return asking ? copy.chat.composer.waitingAnswer : copy.chat.composer.waitingApproval;
  }

  if (running) {
    return copy.chat.composer.busy(personaName());
  }

  if (hasJobs) {
    return copy.chat.composer.placeholderJobs;
  }

  return mode === 'code' ? copy.chat.composer.placeholderCode : copy.chat.composer.placeholderWork;
}

/** Typing "/" at the start offers the commands and skills that match so far. */
function useCommandMatches(id: string | null, draft: string, isUsable: (command: Command) => boolean) {
  const typed = draft.startsWith('/') && !/\s/.test(draft) ? draft.toLowerCase() : null;
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const slashing = typed !== null;
  useEffect(() => {
    if (slashing) {
      void api.skills.list(id ?? undefined).then(setSkills, () => setSkills([]));
    }
  }, [slashing, id]);
  // Skills can be queued while a run is going.
  const available = [...commands().filter(isUsable), ...skillCommands(skills)];
  const matches = typed ? available.filter((command) => command.name.startsWith(typed)) : [];

  return { slashing, matches };
}

/** Which of the mode commands this chat offers. */
interface ModeAvailability {
  /** The mode a feature adds. */
  hasFeatureMode: boolean;
  canPlan: boolean;
}

/** Where a mode cannot be used, typing its command sends an ordinary message. */
function isCommandOffered(command: Command, { hasFeatureMode, canPlan }: ModeAvailability) {
  if (command.name === chatSlots.mode?.command) {
    return hasFeatureMode;
  }

  return command.name === '/plan' ? canPlan : true;
}

// Compacting cannot happen during a run; the modes can be switched on at any time.
function isCommandUsable(command: Command, modes: ModeAvailability, isBusy: boolean) {
  return isCommandOffered(command, modes) && (command.name !== '/compact' || !isBusy);
}

type Input = RefObject<HTMLTextAreaElement | null>;

interface CommandRunnerOptions {
  thread: ThreadRow | undefined;
  input: Input;
  setDraft: (text: string) => void;
  onCompact: () => void;
}

function createCommandRunner({ thread, input, setDraft, onCompact }: CommandRunnerOptions) {
  return (command: Command) => {
    // A skill goes into the box, for the user to add their request to.
    if (!commands().includes(command)) {
      setDraft(`${command.name} `);
      input.current?.focus();

      return;
    }

    setDraft('');
    if (command.name === '/compact') {
      onCompact();
    } else if (command.name === chatSlots.mode?.command) {
      chatSlots.mode.toggle(thread);
    } else {
      togglePlan(thread);
    }
  };
}

interface SubmitOptions {
  id: string | null;
  composerKey: string;
  draft: string;
  setDraft: (text: string) => void;
  clearSentDraft: (threadId: string | null, submitted: string) => void;
  input: Input;
  /** Whether the user is still in this split pane. */
  isInUse: () => boolean;
  /** True while a message is on its way to the main process: a second Enter must not send it twice. */
  isSubmitting: { current: boolean };
  isBusy: boolean;
  modes: ModeAvailability;
  needsFolder: boolean;
  needsModel: boolean;
  onNeedModel: () => void;
  runCommand: (command: Command) => void;
}

function createSubmit({
  id,
  composerKey,
  draft,
  setDraft,
  clearSentDraft,
  input,
  isInUse,
  isSubmitting,
  isBusy,
  modes,
  needsFolder,
  needsModel,
  onNeedModel,
  runCommand
}: SubmitOptions) {
  return () => {
    if (isSubmitting.current || (!draft.trim() && !pendingOf(composerKey).length)) {
      return;
    }

    if (needsFolder) {
      return void (notice.value = copy.chat.errors.needFolder);
    }

    const cmd = commands().find((command) => command.name === draft.trim());
    if (cmd && isCommandOffered(cmd, modes)) {
      return isCommandUsable(cmd, modes, isBusy) ? runCommand(cmd) : undefined;
    }

    if (needsModel) {
      onNeedModel();

      return;
    }

    isSubmitting.current = true;
    const submittedDraft = draft;
    const onImmediateClear = () => {
      clearSentDraft(null, submittedDraft);
      if (isInUse()) {
        focusFitted(input);
      }
    };

    const onRestoreDraft = () => {
      setDraft(submittedDraft);
      if (isInUse()) {
        focusFitted(input);
      }
    };

    const onHandedOff = (threadId: string) => {
      isSubmitting.current = false;
      clearSentDraft(threadId, submittedDraft);
      if (isInUse()) {
        focusFitted(input);
      }
    };

    void submitDraft(id, composerKey, submittedDraft, { onImmediateClear, onRestoreDraft, onHandedOff }).finally(() => {
      isSubmitting.current = false;
    });
  };
}

interface KeyHandlerOptions {
  draft: string;
  setDraft: (text: string) => void;
  pick: number;
  setPick: (pick: number | ((current: number) => number)) => void;
  mentionList: MentionEntry[];
  mentionOpen: boolean;
  matches: Command[];
  runCommand: (command: Command) => void;
  submit: () => void;
}

/** Plan mode is for code chats. */
const canUsePlan = (mode: ThreadMode) => mode === 'code';

/** A code chat works in a project's folder or repository: until one is chosen, nothing can be sent. */
const isMissingFolder = (mode: ThreadMode, source: string | null | undefined) => mode === 'code' && !source;

function togglePlan(thread: ThreadRow | undefined) {
  if (thread) {
    void setPlanMode(thread.id, !thread.plan);
  } else {
    changeNewChat({ isPlanned: !focusedNewChat().isPlanned });
  } // no chat yet: applied when the first message creates it
}

interface MessageBoxProps {
  input: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  setDraft: (text: string) => void;
  placeholder: string;
  setPick: (pick: number) => void;
  onKeyDown: (e: ReactKeyboardEvent) => void;
}

function MessageBox({ input, draft, setDraft, placeholder, setPick, onKeyDown }: MessageBoxProps) {
  const composerKey = useComposerKey();
  // The text is also set from outside, as by a rewind, and the box can be a new element: fit it on every change.
  useLayoutEffect(() => {
    if (input.current) {
      fitHeight(input.current);
    }
  }, [input, draft]);
  // A box measured while it was still narrow (a pane opening, a window settling) is too tall: fit it again when its width changes.
  useEffect(() => {
    const box = input.current;
    if (!box) {
      return;
    }

    let width = box.clientWidth;
    const watcher = new ResizeObserver(() => {
      if (box.clientWidth !== width) {
        width = box.clientWidth;
        fitHeight(box);
      }
    });
    watcher.observe(box);

    return () => watcher.disconnect();
  }, [input]);

  return (
    <textarea
      ref={input}
      rows={1}
      value={draft}
      placeholder={placeholder}
      className="block max-h-48 w-full resize-none overflow-hidden bg-transparent px-4 pt-3.5 caret-primary outline-none placeholder:text-muted-foreground"
      onPaste={(e) => {
        const files = [...(e.clipboardData?.files ?? [])];
        if (!files.length) {
          return;
        } // plain text pastes as usual

        e.preventDefault();
        void addFiles(composerKey, files);
      }}
      onChange={(e) => {
        const textarea = e.target as HTMLTextAreaElement;
        setDraft(textarea.value);
        setPick(0);
      }}
      onKeyDown={onKeyDown}
    />
  );
}

function createKeyHandlers({ draft, setDraft, pick, setPick, mentionList, mentionOpen, matches, runCommand, submit }: KeyHandlerOptions) {
  const pickMention = (item: MentionEntry) => {
    setDraft(item.applyTo(draft));
    setPick(0);
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const mentionKeys = {
      count: mentionList.length,
      setPick,
      onAccept: () => pickMention(mentionList[Math.min(pick, mentionList.length - 1)]),
      onDismiss: () => setDraft(draft.replace(/\s?@[A-Za-z0-9_-]*$/, ''))
    };
    if (mentionOpen && handleListKey(e, mentionKeys)) {
      return;
    }

    const commandKeys = {
      count: matches.length,
      setPick,
      onAccept: () => runCommand(matches[Math.min(pick, matches.length - 1)]),
      onDismiss: () => setDraft('')
    };
    if (matches.length > 0 && handleListKey(e, commandKeys)) {
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return { pickMention, onKeyDown };
}

function useModelSetup() {
  const [open, setOpen] = useState(false);
  const currentSettings = settings.value;
  const needsModel = !currentSettings?.activeModel;
  const canPickModel = Boolean(currentSettings?.models.length || (currentPlace.value && hostCapabilities.value?.includes('byok')));
  const openModelSetup = () => {
    if (!currentSettings) {
      return;
    }

    if (canPickModel) {
      setOpen(true);

      return;
    }

    settingsTab.value = 'providers';
    settingsOpen.value = true;
  };

  const modelPrompt = currentSettings && needsModel && (
    <div className="enter flex items-center justify-between gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
      <span>{canPickModel ? copy.chat.composer.chooseModelPrompt : copy.chat.composer.connectProviderPrompt}</span>
      <button type="button" className="shrink-0 font-medium text-primary hover:underline" onClick={openModelSetup}>
        {canPickModel ? copy.chat.composer.chooseModelAction : copy.chat.composer.connectProviderAction}
      </button>
    </div>
  );

  return { needsModel, openModelSetup, modelPrompt, modelPicker: { open, onOpenChange: setOpen } };
}

/** The message box, with what is attached to the message and the choices for how it runs. */
export function Composer({ id, thread, st, empty, draft, setDraft, clearSentDraft, input, onCompact }: ComposerProps) {
  const [pick, setPick] = useState(0);
  const isSubmitting = useRef(false);
  const { isOver, dropHandlers } = useComposerDrop();
  const running = st.status === 'running';
  const blocked = st.status === 'approval';
  const isStarting = isPreparingSession(id);
  const isBusy = running || blocked || isStarting;
  const asking = st.blocks.some((block) => block.kind === 'ask' && block.status === 'pending');
  const wholeQueue = queueOf(id);
  const hiddenQueueIds = pendingQueueIdsOf(id);
  // Messages for a sub-agent are shown in its tab; items promoted into transcript bubbles while starting are hidden here.
  const queue = { ...wholeQueue, items: forChat(wholeQueue).filter((item) => !hiddenQueueIds.has(item.id)) };
  const mode = usePaneMode();
  const modes = { hasFeatureMode: chatSlots.mode?.isOffered(thread, mode) ?? false, canPlan: canUsePlan(mode) };
  const isUsable = (command: Command) => isCommandUsable(command, modes, isBusy);
  const runCommand = createCommandRunner({ thread, input, setDraft, onCompact });
  const { slashing, matches } = useCommandMatches(id, draft, isUsable);
  const menuOpen = matches.length > 0;
  // An @ word at the end of the draft offers whoever a feature lets the user name.
  const mentionList = useComposerMentions(draft, slashing, menuOpen);
  const mentionOpen = !menuOpen && mentionList.length > 0;
  const pickedFolder = usePaneNewChat().folderPath;
  const needsFolder = isMissingFolder(mode, sourceOf(usePaneProject()) ?? (id === null ? pickedFolder : null));
  const { needsModel, openModelSetup, modelPrompt, modelPicker } = useModelSetup();
  const composerKey = useComposerKey();
  const pane = usePaneContext();
  const isInUse = () => !pane || focusedPaneId.value === pane.paneId;
  const submit = createSubmit({
    id,
    composerKey,
    draft,
    setDraft,
    clearSentDraft,
    input,
    isInUse,
    isSubmitting,
    isBusy,
    modes,
    needsFolder,
    needsModel,
    onNeedModel: openModelSetup,
    runCommand
  });
  const { pickMention, onKeyDown } = createKeyHandlers({ draft, setDraft, pick, setPick, mentionList, mentionOpen, matches, runCommand, submit });

  useWindowFileDrop();

  return (
    <div
      data-attach-zone
      className={cn(
        '@container relative mx-auto w-full rounded-2xl border bg-card shadow-composer transition-[border-color,box-shadow] duration-200 focus-within:border-foreground/20 focus-within:shadow-composer-focus dark:focus-within:border-highlight/20',
        empty ? 'max-w-2xl' : 'max-w-3xl',
        isOver && 'border-primary ring-2 ring-primary/30'
      )}
      {...dropHandlers}
    >
      {isOver && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl bg-card/90 text-[13px] font-medium text-primary">
          {copy.chat.composer.dropFiles}
        </div>
      )}
      {modelPrompt}
      {queue.items.length > 0 && <QueuedMessages queue={queue} busy={isBusy} />}
      <ComposerAttachments threadId={thread?.id} />
      {mentionOpen && <MentionMenu items={mentionList} pick={pick} onHover={setPick} onPick={pickMention} />}
      <CommandMenu matches={matches} pick={pick} onHover={setPick} onRun={runCommand} />
      <MessageBox
        input={input}
        draft={draft}
        setDraft={setDraft}
        placeholder={composerPlaceholder({ mode, blocked, asking, running, hasJobs: runningJobs(id) > 0 })}
        setPick={setPick}
        onKeyDown={onKeyDown}
      />
      <ComposerToolbar draft={draft} isBusy={isBusy} needsFolder={needsFolder} needsModel={needsModel} modelPicker={modelPicker} onSubmit={submit} />
    </div>
  );
}
