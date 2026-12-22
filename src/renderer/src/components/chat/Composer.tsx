import { ArrowUp, ListPlus, Paperclip, Square, X } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { addFiles, pending, releasePending, removePending } from '@/attachments';
import { clearQuotes, quotes, removeQuote, withQuotes } from '@/quotes';
import { queueMessage, queueOf, sendMessage, stopRun } from '@/agent';
import { activeProject, appMode, draftFolderPath, draftHuddle, notice, personaName, setHuddleMode, settings } from '@/state';
import type { SkillInfo, ThreadRow } from '../../../../shared/ipc';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { api } from '@/api';
import { AttachChip } from './attachment-chips';
import { HuddleToggle, ModelPicker, PermissionPicker, PlanToggle, ProviderUsageMeter } from './composer-parts';
import { actOnMentions, clearFocus, consultExpert, directMembers, mayBeSolo, sayToMembers } from '../../huddle/mention';
import { focus } from '../../huddle/state';
import { applyItem } from '../../../../shared/huddle/mentions';
import { MentionMenu, useMentionList } from '../../huddle/components/MentionMenu';
import { copy } from '../../../../themes/active';
import type { TState } from '../../../../shared/transcript';
import type { RefObject } from 'preact';
import { CommandMenu } from './CommandMenu';
import { COMMANDS, skillCommands, type Command } from './commands';
import { fitHeight } from './fit-height';
import { QueuedMessages } from './QueuedMessages';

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
  input: RefObject<HTMLTextAreaElement | null>;
  /** Scrolls to the newest message and stays there. */
  follow: () => void;
  onCompact: () => void;
}

/** The message box, with what is attached to the message and the choices for how it runs. */
export function Composer({ id, thread, st, empty, huddleLive, draft, setDraft, input, follow, onCompact }: ComposerProps) {
  const [pick, setPick] = useState(0);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const running = st.status === 'running';
  const blocked = st.status === 'approval';
  const asking = st.blocks.some((b) => b.kind === 'ask' && b.status === 'pending');
  const queue = queueOf(id);
  // Huddle mode is for work chats, with the feature on in Settings and no huddle already running.
  const canHuddle = !!settings.value?.huddleEnabled && (thread?.mode ?? appMode.value) === 'work' && !huddleLive;
  // Compacting cannot happen during a run; Huddle mode can be switched on at any time.
  const usable = (c: Command) => (c.name === '/huddle' ? canHuddle : !(running || blocked));
  const runCommand = (c: Command) => {
    // A skill goes into the box, for the user to add their request to.
    if (!COMMANDS.includes(c)) {
      setDraft(`${c.name} `);
      input.current?.focus();

      return;
    }

    setDraft('');
    if (input.current) {
      input.current.style.height = '';
    }

    if (c.name === '/compact') {
      onCompact();
    } else if (thread) {
      void setHuddleMode(thread.id, !thread.huddle);
    } else {
      draftHuddle.value = !draftHuddle.value;
    } // no chat yet: applied when the first message creates it
  };

  // Typing "/" at the start offers the commands and skills that match so far.
  const typed = draft.startsWith('/') && !/\s/.test(draft) ? draft.toLowerCase() : null;
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const slashing = typed !== null;
  useEffect(() => {
    if (slashing) {
      void api.skills.list(id ?? undefined).then(setSkills, () => setSkills([]));
    }
  }, [slashing, id]);
  // Skills can be queued while a run is going.
  const available = [...COMMANDS.filter(usable), ...skillCommands(skills)];
  const matches = typed ? available.filter((c) => c.name.startsWith(typed)) : [];
  const menuOpen = matches.length > 0;
  // An @ word at the end of the draft offers the huddle's members, the experts it had, and the experts not yet in it.
  const mentionList = useMentionList(draft, slashing, menuOpen);
  const mentionOpen = mentionList.length > 0;
  // A code chat works in a project folder: until one is chosen, nothing can be sent.
  const needsFolder = appMode.value === 'code' && !activeProject()?.folderPath && !(id === null && draftFolderPath.value);
  const submit = () => {
    if (!draft.trim() && !pending.value.length) {
      return;
    }

    if (needsFolder) {
      return void (notice.value = copy.chat.errors.needFolder);
    }

    const cmd = COMMANDS.find((c) => c.name === draft.trim());
    // Where Huddle cannot be used, "/huddle" is an ordinary message.
    if (cmd && (cmd.name !== '/huddle' || canHuddle)) {
      return usable(cmd) ? runCommand(cmd) : undefined;
    }

    follow(); // glide down to the new message and keep following the reply
    const text = withQuotes(draft.trim(), quotes.value);
    const atts = pending.value.map((p) => p.att);
    // A message that names experts of a running huddle goes to them alone: they answer the user themselves, not through the facilitator.
    const direct = id ? directMembers(text, atts.length > 0) : [];
    // An attachment goes to the facilitator, so it ends a conversation with an expert.
    if (id && atts.length && focus.value) {
      clearFocus(id);
    }

    // With no huddle running, a message that names one expert of an earlier huddle is a follow-up to it alone: no new huddle, no facilitator.
    const solo = !!id && !direct.length && mayBeSolo(text, atts.length > 0);
    const deliver = () => {
      if (id) {
        void actOnMentions(id, text);
      }

      // While the agent works, or waits on the user, the message joins the queue: the run picks it up after its next step.
      if (running || blocked) {
        if (!queueMessage(text, atts)) {
          return void (notice.value = copy.chat.errors.queueFull);
        }
      } else {
        void sendMessage(text, atts);
      }
    };

    if (id && direct.length) {
      sayToMembers(id, direct, text);
    } else if (id && solo) {
      void consultExpert(id, text, deliver);
    } else {
      deliver();
    }

    releasePending();
    clearQuotes();
    setDraft('');
    if (input.current) {
      input.current.style.height = '';
    }
  };

  // A file dropped anywhere in the window attaches to the message, rather than navigating the window to it.
  useEffect(() => {
    const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const over = (e: DragEvent) => isFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) {
        return;
      }

      e.preventDefault();
      if (!e.dataTransfer?.files.length) {
        return;
      }

      if ((e.target as HTMLElement).closest?.('[data-attach-zone]')) {
        return;
      }

      void addFiles([...e.dataTransfer.files]);
    };

    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);

    return () => {
      window.removeEventListener('dragover', over);

      return window.removeEventListener('drop', drop);
    };
  }, []);

  return (
    <div
      data-attach-zone
      class={cn(
        '@container relative mx-auto w-full rounded-2xl border bg-card shadow-composer transition-[border-color,box-shadow] duration-200 focus-within:border-foreground/20 focus-within:shadow-composer-focus dark:focus-within:border-highlight/20',
        empty ? 'max-w-2xl' : 'max-w-3xl',
        over && 'border-primary ring-2 ring-primary/30'
      )}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types.includes('Files')) {
          return;
        }

        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) {
          setOver(false);
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer?.files.length) {
          return;
        }

        e.preventDefault();
        setOver(false);
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      {over && (
        <div class="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl bg-card/90 text-[13px] font-medium text-primary">
          {copy.chat.composer.dropFiles}
        </div>
      )}
      {queue.items.length > 0 && <QueuedMessages queue={queue} busy={running || blocked} onSend={follow} />}
      {focus.value && !huddleLive && thread && (
        <div class="flex px-3 pt-3">
          <span class="enter-soft inline-flex items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs text-primary">
            {copy.chat.focus.talkingTo(focus.value.name)}
            <Button
              variant="ghost"
              size="icon-xs"
              class="size-4 text-primary"
              aria-label={copy.chat.focus.stop(focus.value.name)}
              onClick={() => clearFocus(thread.id)}
            >
              <X size={10} />
            </Button>
          </span>
        </div>
      )}
      {pending.value.length > 0 && (
        <div class="flex flex-wrap gap-1.5 px-3 pt-3">
          {pending.value.map((p) => (
            <AttachChip key={p.att.id} a={p.att} preview={p.preview} onRemove={() => removePending(p.att.id)} />
          ))}
        </div>
      )}
      {quotes.value.length > 0 && (
        <div class="flex flex-col gap-1.5 px-3 pt-3">
          {quotes.value.map((q, i) => (
            <div
              key={q.text + i}
              class="enter-soft group/q flex items-start gap-2 rounded-md border-l-2 border-primary/50 bg-muted/60 py-1.5 pl-2.5 pr-1.5 text-xs text-muted-foreground"
            >
              <div class="min-w-0 flex-1">
                {q.from && <div class="mb-0.5 text-[11px] font-medium uppercase tracking-wide opacity-70">{q.from}</div>}
                <div class="line-clamp-2 whitespace-pre-wrap">{q.text}</div>
              </div>
              <Button
                variant="ghost"
                size="icon-xs"
                class="text-foreground shrink-0"
                aria-label={copy.chat.composer.removeQuote}
                onClick={() => removeQuote(i)}
              >
                <X size={12} />
              </Button>
            </div>
          ))}
        </div>
      )}
      {!menuOpen && mentionOpen && (
        <MentionMenu
          items={mentionList}
          pick={pick}
          onHover={setPick}
          onPick={(c) => {
            setDraft(applyItem(draft, c));
            setPick(0);
          }}
        />
      )}
      <CommandMenu matches={matches} pick={pick} onHover={setPick} onRun={runCommand} />
      <textarea
        ref={input}
        rows={1}
        value={draft}
        placeholder={
          blocked
            ? asking
              ? copy.chat.composer.waitingAnswer
              : copy.chat.composer.waitingApproval
            : running
              ? copy.chat.composer.busy(personaName())
              : appMode.value === 'code'
                ? copy.chat.composer.placeholderCode
                : copy.chat.composer.placeholderWork
        }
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
          const t = e.target as HTMLTextAreaElement;
          setDraft(t.value);
          setPick(0);
          fitHeight(t);
        }}
        onKeyDown={(e) => {
          if (!menuOpen && mentionOpen) {
            const n = mentionList.length;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);

              return;
            }

            if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') {
              e.preventDefault();
              setDraft(applyItem(draft, mentionList[Math.min(pick, n - 1)]));
              setPick(0);

              return;
            }

            if (e.key === 'Escape') {
              e.preventDefault();
              setDraft(draft.replace(/\s?@[A-Za-z0-9_-]*$/, ''));

              return;
            }
          }

          if (menuOpen) {
            const n = matches.length;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);

              return;
            }

            if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') {
              e.preventDefault();
              runCommand(matches[Math.min(pick, n - 1)]);

              return;
            }

            if (e.key === 'Escape') {
              e.preventDefault();
              setDraft('');

              return;
            }
          }

          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div class="mt-3 flex min-w-0 items-center gap-1.5 px-2.5 pb-2.5">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const el = e.target as HTMLInputElement;
            void addFiles([...(el.files ?? [])]);
            el.value = '';
          }}
        />
        <Tip label={copy.chat.composer.attachTitle}>
          <Button variant="ghost" size="icon" class="shrink-0" aria-label={copy.chat.composer.attach} onClick={() => picker.current?.click()}>
            <Paperclip size={14} />
          </Button>
        </Tip>
        <ModelPicker />
        <PermissionPicker />
        <HuddleToggle />
        <PlanToggle />
        <div class="ml-auto flex shrink-0 items-center gap-1.5">
          <ProviderUsageMeter />
          {(running || blocked) && (draft.trim() || pending.value.length > 0) && (
            <Button size="icon" class="size-8 rounded-full" onClick={submit} aria-label={copy.chat.composer.queue} title={copy.chat.composer.queueTitle}>
              <ListPlus size={15} />
            </Button>
          )}
          {running || blocked ? (
            <Button
              size="icon"
              variant="outline"
              class="pop size-8 rounded-full"
              onClick={() => void stopRun()}
              aria-label={copy.chat.composer.stop}
              title={copy.chat.composer.stopTitle}
            >
              <Square size={11} fill="currentColor" />
            </Button>
          ) : (
            <Button
              size="icon"
              class={cn(
                'size-8 rounded-full transition-[background-color,color,transform] duration-200 ease-[var(--ease)]',
                (draft.trim() || pending.value.length) && !needsFolder ? 'scale-100' : 'scale-95'
              )}
              disabled={(!draft.trim() && !pending.value.length) || needsFolder}
              onClick={submit}
              aria-label={copy.chat.composer.send}
              title={needsFolder ? copy.chat.composer.needFolderTitle : draft.trim() || pending.value.length ? undefined : copy.chat.composer.emptyTitle}
            >
              <ArrowUp size={15} />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
