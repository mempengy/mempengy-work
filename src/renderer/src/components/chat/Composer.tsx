import { useEffect, useRef, useState } from 'preact/hooks';
import { addFiles, pending } from '@/attachments';
import { queueOf } from '@/agent';
import { activeProject, appMode, draftFolderPath, draftHuddle, draftPlan, notice, personaName, setHuddleMode, setPlanMode, settings } from '@/state';
import type { SkillInfo, ThreadRow } from '../../../../shared/ipc';
import { cn } from '@/lib/utils';
import { api } from '@/api';
import { applyItem } from '../../../../shared/huddle/mentions';
import { MentionMenu, useMentionList } from '../../huddle/components/MentionMenu';
import { copy } from '../../../../themes/active';
import type { TState } from '../../../../shared/transcript';
import type { RefObject } from 'preact';
import { CommandMenu } from './CommandMenu';
import { COMMANDS, skillCommands, type Command } from './commands';
import { ComposerAttachments } from './ComposerAttachments';
import { ComposerToolbar } from './ComposerToolbar';
import { handleListKey } from './composer-keys';
import { focusFitted } from './chat-hooks';
import { fitHeight } from './fit-height';
import { QueuedMessages } from './QueuedMessages';
import { submitDraft } from './submit-message';
import { useComposerDrop, useWindowFileDrop } from './use-file-drop';

interface ComposerProps {
  /** Null on the new-chat page. */
  id: string | null;
  thread: ThreadRow | undefined;
  st: TState;
  /** The chat has no messages yet. */
  empty: boolean;
  huddleLive: boolean;
  draft: string;
  setDraft: (text: string) => void;
  /** Called with a message handed over, and whether it was taken. */
  settleDraft: (submitted: string, wasTaken: boolean) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  /** Scrolls to the newest message and stays there. */
  follow: () => void;
  onCompact: () => void;
}

function composerPlaceholder({ blocked, asking, running }: { blocked: boolean; asking: boolean; running: boolean }): string {
  if (blocked) {
    return asking ? copy.chat.composer.waitingAnswer : copy.chat.composer.waitingApproval;
  }

  if (running) {
    return copy.chat.composer.busy(personaName());
  }

  return appMode.value === 'code' ? copy.chat.composer.placeholderCode : copy.chat.composer.placeholderWork;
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
  const available = [...COMMANDS.filter(isUsable), ...skillCommands(skills)];
  const matches = typed ? available.filter((command) => command.name.startsWith(typed)) : [];

  return { slashing, matches };
}

/** Which of the mode commands this chat offers. */
interface ModeAvailability {
  canHuddle: boolean;
  canPlan: boolean;
}

/** Where a mode cannot be used, typing its command sends an ordinary message. */
function isCommandOffered(command: Command, { canHuddle, canPlan }: ModeAvailability) {
  if (command.name === '/huddle') {
    return canHuddle;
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
    if (!COMMANDS.includes(command)) {
      setDraft(`${command.name} `);
      input.current?.focus();

      return;
    }

    setDraft('');
    clearHeight(input);
    if (command.name === '/compact') {
      onCompact();
    } else if (command.name === '/huddle') {
      toggleHuddle(thread);
    } else {
      togglePlan(thread);
    }
  };
}

interface SubmitOptions {
  id: string | null;
  draft: string;
  settleDraft: (submitted: string, wasTaken: boolean) => void;
  input: Input;
  /** True while a message is on its way to the main process: a second Enter must not send it twice. */
  isSubmitting: { current: boolean };
  follow: () => void;
  isBusy: boolean;
  modes: ModeAvailability;
  needsFolder: boolean;
  runCommand: (command: Command) => void;
}

function createSubmit({ id, draft, settleDraft, input, isSubmitting, follow, isBusy, modes, needsFolder, runCommand }: SubmitOptions) {
  return () => {
    if (isSubmitting.current || (!draft.trim() && !pending.value.length)) {
      return;
    }

    if (needsFolder) {
      return void (notice.value = copy.chat.errors.needFolder);
    }

    const cmd = COMMANDS.find((command) => command.name === draft.trim());
    if (cmd && isCommandOffered(cmd, modes)) {
      return isCommandUsable(cmd, modes, isBusy) ? runCommand(cmd) : undefined;
    }

    follow(); // glide down to the new message and keep following the reply
    isSubmitting.current = true;
    void submitDraft(id, draft).then((wasTaken) => {
      isSubmitting.current = false;
      settleDraft(draft, wasTaken);
      if (wasTaken) {
        focusFitted(input);
      }
    });
  };
}

type MentionItem = ReturnType<typeof useMentionList>[number];

interface KeyHandlerOptions {
  draft: string;
  setDraft: (text: string) => void;
  pick: number;
  setPick: (pick: number | ((current: number) => number)) => void;
  mentionList: MentionItem[];
  mentionOpen: boolean;
  matches: Command[];
  runCommand: (command: Command) => void;
  submit: () => void;
}

/** Huddle mode is for work chats, with the feature on in Settings and no huddle already running. */
function canStartHuddle(thread: ThreadRow | undefined, huddleLive: boolean) {
  return !!settings.value?.huddleEnabled && (thread?.mode ?? appMode.value) === 'work' && !huddleLive;
}

/** Plan mode is for code chats. */
function canUsePlan(thread: ThreadRow | undefined) {
  return (thread?.mode ?? appMode.value) === 'code';
}

/** A code chat works in a project folder: until one is chosen, nothing can be sent. */
function isMissingFolder(id: string | null) {
  return appMode.value === 'code' && !activeProject()?.folderPath && !(id === null && draftFolderPath.value);
}

function toggleHuddle(thread: ThreadRow | undefined) {
  if (thread) {
    void setHuddleMode(thread.id, !thread.huddle);
  } else {
    draftHuddle.value = !draftHuddle.value;
  } // no chat yet: applied when the first message creates it
}

function togglePlan(thread: ThreadRow | undefined) {
  if (thread) {
    void setPlanMode(thread.id, !thread.plan);
  } else {
    draftPlan.value = !draftPlan.value;
  } // no chat yet: applied when the first message creates it
}

function clearHeight(input: RefObject<HTMLTextAreaElement | null>) {
  if (input.current) {
    input.current.style.height = '';
  }
}

interface MessageBoxProps {
  input: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  setDraft: (text: string) => void;
  placeholder: string;
  setPick: (pick: number) => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

function MessageBox({ input, draft, setDraft, placeholder, setPick, onKeyDown }: MessageBoxProps) {
  return (
    <textarea
      ref={input}
      rows={1}
      value={draft}
      placeholder={placeholder}
      class="block max-h-48 w-full resize-none overflow-hidden bg-transparent px-4 pt-3.5 caret-primary outline-none placeholder:text-muted-foreground"
      onPaste={(e) => {
        const files = [...(e.clipboardData?.files ?? [])];
        if (!files.length) {
          return;
        } // plain text pastes as usual

        e.preventDefault();
        void addFiles(files);
      }}
      onInput={(e) => {
        const textarea = e.target as HTMLTextAreaElement;
        setDraft(textarea.value);
        setPick(0);
        fitHeight(textarea);
      }}
      onKeyDown={onKeyDown}
    />
  );
}

function createKeyHandlers({ draft, setDraft, pick, setPick, mentionList, mentionOpen, matches, runCommand, submit }: KeyHandlerOptions) {
  const pickMention = (item: MentionItem) => {
    setDraft(applyItem(draft, item));
    setPick(0);
  };

  const onKeyDown = (e: KeyboardEvent) => {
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

    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return { pickMention, onKeyDown };
}

/** The message box, with what is attached to the message and the choices for how it runs. */
export function Composer({ id, thread, st, empty, huddleLive, draft, setDraft, settleDraft, input, follow, onCompact }: ComposerProps) {
  const [pick, setPick] = useState(0);
  const isSubmitting = useRef(false);
  const { isOver, dropHandlers } = useComposerDrop();
  const running = st.status === 'running';
  const blocked = st.status === 'approval';
  const isBusy = running || blocked;
  const asking = st.blocks.some((block) => block.kind === 'ask' && block.status === 'pending');
  const queue = queueOf(id);
  const modes = { canHuddle: canStartHuddle(thread, huddleLive), canPlan: canUsePlan(thread) };
  const isUsable = (command: Command) => isCommandUsable(command, modes, isBusy);
  const runCommand = createCommandRunner({ thread, input, setDraft, onCompact });
  const { slashing, matches } = useCommandMatches(id, draft, isUsable);
  const menuOpen = matches.length > 0;
  // An @ word at the end of the draft offers the huddle's members, the experts it had, and the experts not yet in it.
  const mentionList = useMentionList(draft, slashing, menuOpen);
  const mentionOpen = !menuOpen && mentionList.length > 0;
  const needsFolder = isMissingFolder(id);
  const submit = createSubmit({ id, draft, settleDraft, input, isSubmitting, follow, isBusy, modes, needsFolder, runCommand });
  const { pickMention, onKeyDown } = createKeyHandlers({ draft, setDraft, pick, setPick, mentionList, mentionOpen, matches, runCommand, submit });

  useWindowFileDrop();

  return (
    <div
      data-attach-zone
      class={cn(
        '@container relative mx-auto w-full rounded-2xl border bg-card shadow-composer transition-[border-color,box-shadow] duration-200 focus-within:border-foreground/20 focus-within:shadow-composer-focus dark:focus-within:border-highlight/20',
        empty ? 'max-w-2xl' : 'max-w-3xl',
        isOver && 'border-primary ring-2 ring-primary/30'
      )}
      {...dropHandlers}
    >
      {isOver && (
        <div class="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl bg-card/90 text-[13px] font-medium text-primary">
          {copy.chat.composer.dropFiles}
        </div>
      )}
      {queue.items.length > 0 && <QueuedMessages queue={queue} busy={isBusy} onSend={follow} />}
      <ComposerAttachments thread={thread} huddleLive={huddleLive} />
      {mentionOpen && <MentionMenu items={mentionList} pick={pick} onHover={setPick} onPick={pickMention} />}
      <CommandMenu matches={matches} pick={pick} onHover={setPick} onRun={runCommand} />
      <MessageBox
        input={input}
        draft={draft}
        setDraft={setDraft}
        placeholder={composerPlaceholder({ blocked, asking, running })}
        setPick={setPick}
        onKeyDown={onKeyDown}
      />
      <ComposerToolbar draft={draft} isBusy={isBusy} needsFolder={needsFolder} onSubmit={submit} />
    </div>
  );
}
