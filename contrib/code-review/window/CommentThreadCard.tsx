import { Lock, MessageSquareShare, Sparkles, Trash2 } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { cn, ipcErrorMessage, notice, personaName } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { hasPersonaMention, stripPersonaMention } from '../common/mention-guard';
import type { CommentThread, PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import {
  appendPrivateNote,
  closePendingDraftBox,
  openPendingDraftBox,
  pendingDraftBoxes,
  removeCommentFromState,
  removePrivateNote,
  replaceThread,
  reviewApi,
  streamingNoteDeltas,
  type PendingDraftBox
} from './state';

function remoteLabelOf(source: ReviewSource): string {
  return source === 'github' ? copy.sources.github : source === 'gitlab' ? copy.sources.gitlab : copy.sources.git;
}

export function CommentThreadCard({
  sessionId,
  source,
  thread,
  privateNotes,
  showPrivateNotes
}: {
  sessionId: string;
  source: ReviewSource;
  thread: CommentThread;
  privateNotes: PrivateNote[];
  showPrivateNotes: boolean;
}) {
  const isRemote = source !== 'git';
  const remoteName = remoteLabelOf(source);
  const persona = personaName();
  const [composerMode, setComposerMode] = useState<'public' | 'private'>('public');
  const [draftPublic, setDraftPublic] = useState('');
  const [draftPrivate, setDraftPrivate] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  if (thread.isResolved) {
    return (
      <div class="flex items-center justify-between border-y bg-muted/50 px-4 py-2 font-sans text-xs">
        <span class="text-muted-foreground">
          <strong class="text-success">{copy.thread.resolved}</strong> · {copy.thread.line(thread.lineStart)}
        </span>
        <button
          type="button"
          onClick={() =>
            void reviewApi
              .setThreadResolved({ sessionId, threadId: thread.id, resolved: false })
              .then(replaceThread)
              .catch((e) => (notice.value = ipcErrorMessage(e)))
          }
          class="text-primary hover:underline"
        >
          {copy.thread.reopen}
        </button>
      </div>
    );
  }

  const isPublicMode = !isRemote || composerMode === 'public';
  const currentValue = isPublicMode ? draftPublic : draftPrivate;
  const hasLeak = isPublicMode && isRemote && hasPersonaMention(draftPublic, persona);
  const deltas = streamingNoteDeltas.value;

  const moveToPrivate = () => {
    setDraftPrivate(stripPersonaMention(draftPublic, persona));
    setDraftPublic('');
    setComposerMode('private');
  };

  const handleSubmit = async () => {
    const trimmed = currentValue.trim();
    if (!trimmed || hasLeak) {
      return;
    }

    setIsBusy(true);
    try {
      if (isPublicMode) {
        const updated = await reviewApi.replyComment({ sessionId, threadId: thread.id, body: trimmed });
        replaceThread(updated);
        setDraftPublic('');
      } else {
        const { userNote } = await reviewApi.askPrivateNote({
          sessionId,
          remoteThreadId: thread.id,
          filePath: thread.filePath,
          side: thread.side,
          line: thread.lineStart,
          question: trimmed
        });
        appendPrivateNote(userNote);
        setDraftPrivate('');
      }
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDelete = async (commentId: string) => {
    setIsBusy(true);
    try {
      const result = await reviewApi.deleteComment({ sessionId, threadId: thread.id, commentId });
      removeCommentFromState(thread.id, commentId, result.threadDeleted);
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div class="border-y bg-background px-4 py-3 font-sans">
      <div class="max-w-3xl overflow-hidden rounded-xl border bg-card shadow-card">
        {/* Header */}
        <div class="flex items-center justify-between border-b bg-muted/40 px-3 py-1.5 text-xs">
          <div class="flex items-center gap-2">
            <span class="rounded border bg-card px-1.5 py-0.5 font-medium">{isRemote ? copy.thread.onRemote(remoteName) : copy.thread.localComment}</span>
            <span class="text-muted-foreground">{copy.thread.line(thread.lineStart)}</span>
          </div>
          <Button
            variant="outline"
            size="sm"
            class="h-6 px-2 text-xs"
            disabled={isBusy}
            onClick={() =>
              void reviewApi
                .setThreadResolved({ sessionId, threadId: thread.id, resolved: true })
                .then(replaceThread)
                .catch((e) => (notice.value = ipcErrorMessage(e)))
            }
          >
            {copy.thread.resolve}
          </Button>
        </div>

        {/* Comments */}
        <div class="divide-y">
          {thread.comments.map((comment) => (
            <div key={comment.id} class={cn('p-3', comment.isAssistant && 'bg-primary/5')}>
              <div class="mb-1 flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 text-xs">
                  <span class="grid size-5 place-items-center rounded-full bg-secondary font-semibold">{comment.author[0]?.toUpperCase() ?? '?'}</span>
                  <span class="font-semibold">{comment.author}</span>
                  {comment.role && <span class="rounded border px-1.5 text-[11px] text-muted-foreground">{comment.role}</span>}
                </div>
                {(comment.isOwn || !isRemote) && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleDelete(comment.id)}
                    class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-danger"
                  >
                    <Trash2 size={12} />
                    {copy.thread.delete}
                  </button>
                )}
              </div>
              <div class="whitespace-pre-wrap pl-7 text-xs leading-relaxed">{comment.body}</div>
            </div>
          ))}
        </div>

        {/* Private AI Chat Pocket (dashed warm card — never synced to GitHub/GitLab) */}
        {isRemote && showPrivateNotes && privateNotes.length > 0 && (
          <div class="mx-3 mb-3 overflow-hidden rounded-lg border border-dashed border-primary/50 border-l-[3px] border-l-primary bg-primary/5">
            <div class="flex items-center justify-between border-b border-dashed border-primary/30 px-3 py-1.5 text-xs">
              <div class="flex items-center gap-1.5 font-semibold text-primary">
                <Sparkles size={13} />
                <span>{copy.thread.privateAiChat}</span>
                <span class="font-normal text-muted-foreground">{`· ${copy.thread.privateSubtitle(remoteName)}`}</span>
              </div>
            </div>
            <div class="divide-y divide-border/60">
              {privateNotes.map((note) => {
                const liveText = deltas[note.id] ?? note.body;

                return (
                  <div key={note.id} class="space-y-2 p-3">
                    <div class="flex items-center justify-between text-xs">
                      <span class={cn('font-semibold', note.role === 'assistant' && 'text-primary')}>
                        {note.role === 'user' ? copy.thread.you : copy.thread.ai}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void reviewApi.dismissPrivateNote({ sessionId, noteId: note.id });
                          removePrivateNote(note.id);
                        }}
                        class="text-xs text-muted-foreground hover:text-foreground"
                      >
                        {copy.thread.dismiss}
                      </button>
                    </div>
                    <div class="whitespace-pre-wrap text-xs leading-relaxed">{liveText || copy.thread.thinking}</div>
                    {note.role === 'assistant' && liveText && (
                      <div class="flex items-center gap-2 pt-0.5">
                        <Button
                          variant="outline"
                          size="sm"
                          class="h-7 text-xs"
                          onClick={() => {
                            setDraftPublic(note.suggestedReply || liveText);
                            setComposerMode('public');
                          }}
                        >
                          {copy.thread.useAsReply(remoteName)}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Explicit Destination Composer */}
        <div class={cn('space-y-2.5 border-t p-3', isPublicMode ? 'bg-muted/20' : 'border-t-primary/40 bg-primary/5')}>
          {isRemote && (
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div class="inline-flex rounded-md border bg-background p-0.5">
                <button
                  type="button"
                  onClick={() => setComposerMode('public')}
                  class={cn(
                    'rounded px-2.5 py-1 font-medium transition-colors',
                    isPublicMode ? 'bg-card text-foreground shadow-card' : 'text-muted-foreground'
                  )}
                >
                  {copy.thread.replyOnRemote(remoteName)}
                </button>
                <button
                  type="button"
                  onClick={() => setComposerMode('private')}
                  class={cn('rounded px-2.5 py-1 font-medium transition-colors', !isPublicMode ? 'bg-primary/15 text-primary' : 'text-muted-foreground')}
                >
                  {copy.thread.askAiPrivate}
                </button>
              </div>
              <span class="text-muted-foreground">{isPublicMode ? copy.thread.visibleOnRemote(remoteName) : copy.thread.onlyYouSee}</span>
            </div>
          )}

          {hasLeak && (
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/60 bg-warning/15 px-3 py-2 text-xs">
              <span>{copy.thread.mentionWarning(persona, remoteName)}</span>
              <Button size="sm" class="h-7 text-xs" onClick={moveToPrivate}>
                {copy.thread.askAiInstead}
              </Button>
            </div>
          )}

          <Textarea
            rows={2}
            value={currentValue}
            onInput={(e) => {
              const next = (e.target as HTMLTextAreaElement).value;
              if (isPublicMode) {
                setDraftPublic(next);
              } else {
                setDraftPrivate(next);
              }
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={
              isPublicMode ? (isRemote ? copy.thread.replyPlaceholder(remoteName) : copy.thread.localPlaceholder(persona)) : copy.thread.askAiPlaceholder
            }
            class="min-h-14 text-xs"
          />

          <div class="flex items-center justify-end gap-2">
            {currentValue.trim() && (
              <Button
                variant="outline"
                size="sm"
                class="h-7 text-xs"
                onClick={() => {
                  if (isPublicMode) {
                    setDraftPublic('');
                  } else {
                    setDraftPrivate('');
                  }
                }}
              >
                {copy.thread.clear}
              </Button>
            )}
            <Button size="sm" class="h-7 text-xs" disabled={isBusy || !currentValue.trim() || hasLeak} onClick={() => void handleSubmit()}>
              {isPublicMode ? (isRemote ? copy.thread.postToRemote(remoteName) : copy.thread.saveComment) : copy.thread.askAi}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Standalone AI review finding card: private to the user, with an undoable 'Edit & post to GitHub/GitLab'. */
export function StandaloneNoteCard({ sessionId, source, note }: { sessionId: string; source: ReviewSource; note: PrivateNote }) {
  const isRemote = source !== 'git';
  const remoteName = remoteLabelOf(source);
  const openDraft = pendingDraftBoxes.value.find((box) => box.fromNoteId === note.id);
  const [isExpanded, setIsExpanded] = useState(false);
  const isBug = note.severity === 'bug';
  const isLong = note.body.length > 280;

  const dismiss = () => {
    void reviewApi.dismissPrivateNote({ sessionId, noteId: note.id });
    removePrivateNote(note.id);
    if (openDraft) {
      closePendingDraftBox(openDraft.id);
    }
  };

  return (
    <div id={`note-${note.id}`} class="scroll-mt-16 border-y bg-background px-4 py-3 font-sans">
      <div class={cn('max-w-3xl overflow-hidden rounded-r-xl border border-l-[3px] bg-card shadow-card', isBug ? 'border-l-danger' : 'border-l-warning')}>
        <div class="flex items-center gap-2 px-3 pt-2.5 text-xs">
          <span class="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <Sparkles size={11} />
          </span>
          <span class="min-w-0 truncate text-[13px] font-semibold">{note.shortTitle ?? copy.thread.aiReviewNote}</span>
          {note.severity && <Badge variant={isBug ? 'danger' : 'warning'}>{isBug ? copy.thread.bug : copy.thread.idea}</Badge>}
          <span class="shrink-0 text-muted-foreground">{copy.diff.findingLines(note.line)}</span>
          <span class="flex-1" />
          <span class="flex shrink-0 items-center gap-1 text-muted-foreground">
            <Lock size={11} />
            {copy.thread.onlyYouSee}
          </span>
        </div>

        <div class="px-3 pb-1 pl-10 pt-1.5">
          <div class={cn('whitespace-pre-wrap text-xs leading-relaxed text-foreground/90', isLong && !isExpanded && 'line-clamp-4')}>{note.body}</div>
          {isLong && (
            <button type="button" onClick={() => setIsExpanded((previous) => !previous)} class="mt-1 text-xs text-muted-foreground hover:text-foreground">
              {isExpanded ? copy.diff.showLess : copy.diff.showMore}
            </button>
          )}
        </div>

        <div class="flex flex-wrap items-center gap-2 px-3 pb-2.5 pl-10 pt-1.5">
          {isRemote &&
            (openDraft ? (
              <Button variant="outline" size="sm" onClick={() => closePendingDraftBox(openDraft.id)}>
                {copy.thread.cancelDraft(remoteName)}
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  openPendingDraftBox({
                    id: `draft-${note.id}`,
                    filePath: note.filePath,
                    side: note.side,
                    line: note.line,
                    fromNoteId: note.id,
                    initialBody: note.suggestedReply || note.body,
                    initialMode: 'public'
                  })
                }
              >
                <MessageSquareShare size={12} />
                {copy.thread.editAndPost(remoteName)}
              </Button>
            ))}
          <span class="flex-1" />
          <Button variant="ghost" size="sm" onClick={dismiss}>
            {copy.thread.dismiss}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Undoable draft composer opened by clicking '+' on a diff line OR clicking 'Edit & post to GitHub/GitLab'. */
export function PendingDraftCard({ sessionId, source, box }: { sessionId: string; source: ReviewSource; box: PendingDraftBox }) {
  const isRemote = source !== 'git';
  const remoteName = remoteLabelOf(source);
  const persona = personaName();
  const [mode, setMode] = useState<'public' | 'private'>(box.initialMode);
  const [body, setBody] = useState(box.initialBody);
  const [isBusy, setIsBusy] = useState(false);

  const isPublicMode = !isRemote || mode === 'public';
  const hasLeak = isPublicMode && isRemote && hasPersonaMention(body, persona);

  const handleSubmit = async () => {
    const trimmed = body.trim();
    if (!trimmed || hasLeak) {
      return;
    }

    setIsBusy(true);
    try {
      if (isPublicMode) {
        const created = await reviewApi.createComment({
          sessionId,
          filePath: box.filePath,
          side: box.side,
          lineStart: box.line,
          body: trimmed
        });
        replaceThread(created);
        closePendingDraftBox(box.id);
      } else {
        const { userNote } = await reviewApi.askPrivateNote({
          sessionId,
          filePath: box.filePath,
          side: box.side,
          line: box.line,
          question: trimmed
        });
        appendPrivateNote(userNote);
        closePendingDraftBox(box.id);
      }
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div class="border-y bg-background px-4 py-3 font-sans">
      <div class={cn('max-w-3xl space-y-2.5 rounded-xl border p-3 shadow-card', isPublicMode ? 'bg-card' : 'border-dashed border-primary/50 bg-primary/5')}>
        {isRemote && (
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="inline-flex rounded-md border bg-background p-0.5">
              <button
                type="button"
                onClick={() => setMode('public')}
                class={cn('rounded px-2.5 py-1 font-medium', isPublicMode ? 'bg-card text-foreground shadow-card' : 'text-muted-foreground')}
              >
                {copy.thread.replyOnRemote(remoteName)}
              </button>
              <button
                type="button"
                onClick={() => setMode('private')}
                class={cn('rounded px-2.5 py-1 font-medium', !isPublicMode ? 'bg-primary/15 text-primary' : 'text-muted-foreground')}
              >
                {copy.thread.askAiPrivate}
              </button>
            </div>
            <span class="text-muted-foreground">{copy.thread.line(box.line)}</span>
          </div>
        )}

        {hasLeak && (
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/60 bg-warning/15 px-3 py-2 text-xs">
            <span>{copy.thread.mentionWarning(persona, remoteName)}</span>
            <Button
              size="sm"
              class="h-7 text-xs"
              onClick={() => {
                setBody(stripPersonaMention(body, persona));
                setMode('private');
              }}
            >
              {copy.thread.askAiInstead}
            </Button>
          </div>
        )}

        <Textarea
          rows={3}
          value={body}
          onInput={(e) => setBody((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmit();
            } else if (e.key === 'Escape') {
              closePendingDraftBox(box.id);
            }
          }}
          placeholder={
            isPublicMode ? (isRemote ? copy.thread.replyPlaceholder(remoteName) : copy.thread.localPlaceholder(persona)) : copy.thread.askAiPlaceholder
          }
          class="min-h-16 text-xs"
        />

        <div class="flex items-center justify-end gap-2">
          <Button variant="outline" size="sm" class="h-7 text-xs" onClick={() => closePendingDraftBox(box.id)}>
            {copy.thread.cancel}
          </Button>
          <Button size="sm" class="h-7 text-xs" disabled={isBusy || !body.trim() || hasLeak} onClick={() => void handleSubmit()}>
            {isPublicMode ? (isRemote ? copy.thread.postToRemote(remoteName) : copy.thread.saveComment) : copy.thread.askAi}
          </Button>
        </div>
      </div>
    </div>
  );
}
