import { computed, signal } from '@preact/signals';
import { Check, MessageSquarePlus, Quote, Send, Sparkles, Trash2, Undo2, X } from 'lucide-preact';
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { createSideChat, sendMessage, stateOf } from '@/agent';
import { notice } from '@/state';
import { docList } from '@/docs';
import { addQuote } from '@/quotes';
import { cn } from '@/lib/utils';
import type { Comment } from '../../../shared/ipc';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { api } from '@/api';
import { useAnimatedPresence } from './ui/motion';
import { actorName, personaName } from '../state';
import { mentionMembersInComment } from '../huddle/mention';
import { memberLook } from '../huddle/components/huddle-messages';
import { MemberAvatar } from '../huddle/components/MemberAvatar';
import { copy } from '../../../themes/active';

/** Id of the document shown in the editor; comments belong to it. */
export const currentDoc = signal<number | null>(null);
export const comments = signal<Comment[]>([]);
export const commentsOpen = signal(false);
export const focusedComment = signal<number | null>(null);
export const openCount = computed(() => comments.value.filter((c) => c.parentId === null && !c.resolved).length);

export async function loadComments(threadId: string | null, docId: number | null) {
  comments.value = threadId && docId ? await api.comments.list(threadId, docId) : [];
}

/** Find `quote` inside root's text nodes, one Range per line of the quote. */
function rangesFor(root: HTMLElement, quote: string): Range[] {
  const nodes: { n: Text; start: number }[] = [];
  let all = '';
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    nodes.push({ n, start: all.length });
    all += n.data;
  }

  const at = (o: number) => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (o >= nodes[i].start) {
        return { n: nodes[i].n, off: o - nodes[i].start };
      }
    }

    return null;
  };

  const out: Range[] = [];
  for (const piece of quote
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    const i = all.indexOf(piece);
    if (i < 0) {
      continue;
    }

    const a = at(i);
    const b = at(i + piece.length - 1);
    if (!a || !b) {
      continue;
    }

    const r = document.createRange();
    r.setStart(a.n, a.off);
    r.setEnd(b.n, b.off + 1);
    out.push(r);
  }

  return out;
}

/** How much room there is under and over the bar, for the menus that hang off it. */
export interface Room {
  below: number;
  above: number;
}

/** The passage the bar is about. The range is kept so the bar can follow it as the document scrolls. */
interface Picked {
  quote: string;
  range: Range;
}

/** The bar on a text selection (formatting, then Comment, Quote and Side chat), a composer, and highlights for open threads. */
export function CommentsLayer({
  id,
  doc,
  root,
  wrap,
  format
}: {
  id: string | null;
  doc: number | null;
  root: RefObject<HTMLElement | null>;
  wrap: RefObject<HTMLElement | null>;
  format?: (hold: (held: boolean) => void, room: Room) => ComponentChildren;
}) {
  const [sel, setSel] = useState<Picked | null>(null);
  const [held, setHeld] = useState(false); // a field in the bar has focus, so the text selection is elsewhere for now
  const card = useRef<HTMLDivElement>(null);
  const draftField = useRef<HTMLTextAreaElement>(null);
  const [composing, setComposing] = useState(false);
  const [text, setText] = useState('');
  const [ask, setAsk] = useState(true); // on by default: Mempengy responds and adjusts the document
  const [, setMoved] = useState(0);
  const dragging = useRef(false);
  const lastRect = useRef<DOMRect | null>(null);
  const parentBusy = !!id && ['running', 'approval'].includes(stateOf(id).status);

  // Highlights follow the document as it is edited and as threads open or resolve.
  useEffect(() => {
    const css = (CSS as any).highlights as Map<string, any> | undefined;
    const el = root.current;
    if (!css || !el) {
      return;
    }

    let t: number | undefined;
    const paint = () => {
      const open = comments.value.filter((c) => c.parentId === null && !c.resolved);
      const norm = open.filter((c) => c.id !== focusedComment.value).flatMap((c) => rangesFor(el, c.quote));
      const foc = open.filter((c) => c.id === focusedComment.value).flatMap((c) => rangesFor(el, c.quote));
      css.set('comment', new (window as any).Highlight(...norm));
      css.set('comment-focus', new (window as any).Highlight(...foc));
    };

    paint();
    const mo = new MutationObserver(() => {
      clearTimeout(t);
      t = window.setTimeout(paint, 150);
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });

    return () => {
      mo.disconnect();
      clearTimeout(t);
      css.delete('comment');
      css.delete('comment-focus');
    };
  }, [comments.value, focusedComment.value, id]);

  // Track the selection inside the editor. The bar waits for the pointer to be let go, so it never chases a drag.
  useEffect(() => {
    const read = () => {
      if (composing || held || dragging.current) {
        return;
      }

      const s = window.getSelection();
      const el = root.current;
      if (!s || s.isCollapsed || !el || !el.contains(s.anchorNode) || !el.contains(s.focusNode)) {
        return setSel(null);
      }

      const quote = s.toString().trim();
      setSel(quote ? { quote, range: s.getRangeAt(0).cloneRange() } : null);
    };

    const down = (e: Event) => {
      const at = e.target as Node;
      if (card.current?.contains(at)) {
        return;
      }

      // A started comment is not thrown away by a stray press; an empty one is.
      if (composing) {
        return void (text.trim() || close());
      }

      if (root.current?.contains(at)) {
        dragging.current = true;
        setSel(null);
      } else if (!wrap.current?.contains(at)) {
        setSel(null);
      } // the header or the chat: the user has moved on
    };

    const up = () => {
      if (!dragging.current) {
        return;
      }

      dragging.current = false;
      requestAnimationFrame(read); // after the browser has settled a click inside the old selection
    };

    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && sel && !composing && !held) {
        setSel(null);
      }
    };

    document.addEventListener('selectionchange', read);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    document.addEventListener('keydown', key, true);

    return () => {
      document.removeEventListener('selectionchange', read);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [composing, held, id, text, sel]);

  // Back from the link field: the selection may be gone.
  const wasHeld = useRef(false);
  useEffect(() => {
    if (wasHeld.current && !held) {
      const s = window.getSelection();
      if (!s || s.isCollapsed || !root.current?.contains(s.anchorNode)) {
        setSel(null);
      }
    }

    wasHeld.current = held;
  }, [held]);

  // The bar stays with its passage as the document scrolls or the pane is resized.
  useEffect(() => {
    const el = wrap.current;
    if (!el || !sel) {
      return;
    }

    const moved = () => setMoved((n) => n + 1);
    el.addEventListener('scroll', moved, true);
    const ro = new ResizeObserver(moved);
    ro.observe(el);

    return () => {
      el.removeEventListener('scroll', moved, true);
      ro.disconnect();
    };
  }, [sel]);

  // The passage stays marked while focus is in the bar's own fields.
  useEffect(() => {
    if (!CSS.highlights || !sel || !(composing || held)) {
      return;
    }

    CSS.highlights.set('pending', new Highlight(sel.range));

    return () => void CSS.highlights.delete('pending');
  }, [composing, held, sel]);

  // autoFocus does nothing for a field added after the page loaded, and typing would then replace the selected text.
  useEffect(() => {
    if (composing) {
      draftField.current?.focus();
    }
  }, [composing]);

  // Nothing carries over to another document.
  useEffect(() => close, [id, doc]);

  const close = () => {
    setComposing(false);
    setHeld(false);
    setText('');
    setSel(null);
  };

  const add = async () => {
    if (!id || !doc || !sel || !text.trim()) {
      return;
    }

    const c = await api.comments.add(id, doc, sel.quote, text.trim());
    mentionMembersInComment(id, c.id, text.trim());
    await loadComments(id, doc);
    commentsOpen.value = true;
    focusedComment.value = c.id;
    close();
    if (ask && (stateOf(id).status === 'running' || stateOf(id).status === 'approval')) {
      notice.value = copy.editor.comments.busy(personaName());
    } else if (ask) {
      void sendMessage(copy.editor.comments.ask(c.id, sel.quote.slice(0, 200), c.body));
    }
  };

  const selPresence = useAnimatedPresence(!!sel);
  const lastSel = useRef(sel);
  if (sel) {
    lastSel.current = sel;
  }

  const shownSel = sel ?? lastSel.current;

  // The bar's own size, which its menus do not change: they hang off it.
  const [size, setSize] = useState({ w: 300, h: 80 });
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) {
      return;
    }

    const measure = () => setSize((cur) => (cur.w === el.offsetWidth && cur.h === el.offsetHeight ? cur : { w: el.offsetWidth, h: el.offsetHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);

    return () => ro.disconnect();
  }, [selPresence.mounted, composing]);

  const view = wrap.current?.getBoundingClientRect();
  if (!selPresence.mounted || !shownSel || !view) {
    return null;
  }

  // A range whose text was just redrawn measures as nothing for a moment: keep the last place.
  const now = shownSel.range.getBoundingClientRect();
  if (now.width || now.height) {
    lastRect.current = now;
  }

  const at = lastRect.current ?? now;
  const half = size.w / 2 + 4;
  const x = Math.min(Math.max(at.left + at.width / 2 - view.left, half), Math.max(view.width - half, half));
  // Under the passage, or over it when there is no room under.
  const under = at.bottom - view.top + 8;
  const below = under + size.h <= view.height - 8;
  const y = Math.min(Math.max(below ? under : at.top - view.top - size.h - 8, 8), Math.max(view.height - size.h - 8, 8));
  // Scrolled out of sight, the bar goes too and comes back with its passage. A comment being written stays.
  const gone = !composing && !held && (at.bottom < view.top + 4 || at.top > view.bottom - 4);
  const side = below ? 'bottom' : 'top';
  const room = { below: view.height - y - size.h - 8, above: y - 8 };

  return (
    <div class={cn('pointer-events-none absolute inset-x-0 top-0 z-30', gone && 'invisible')} style={{ transform: `translateY(${y}px)` }}>
      <div class="absolute" style={{ left: x, transform: 'translateX(-50%)' }}>
        {!composing ? (
          <div
            ref={card}
            data-state={selPresence.state}
            data-side={side}
            onAnimationEnd={selPresence.onAnimationEnd}
            class="popover-motion pointer-events-auto relative flex w-max flex-col rounded-lg border bg-popover p-1 text-xs font-medium shadow-popover"
          >
            {format?.(setHeld, room)}
            <div class={'flex items-center justify-center whitespace-nowrap'}>
              <button
                class="flex items-center gap-1.5 h-7 rounded-md px-2 transition-colors hover:bg-accent"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setComposing(true)}
              >
                <MessageSquarePlus size={13} />
                {copy.editor.comments.commentInline}
              </button>
              <span class="mx-1 h-4 w-px bg-border" />
              <button
                class="flex items-center gap-1.5 h-7 rounded-md px-2 transition-colors hover:bg-accent"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  addQuote(shownSel.quote, docList.value.find((d) => d.id === doc)?.title);
                  window.getSelection()?.removeAllRanges();
                  setSel(null);
                }}
              >
                <Quote size={13} />
                {copy.editor.comments.quote}
              </button>
              <span class="mx-1 h-4 w-px bg-border" />
              <button
                disabled={parentBusy}
                title={parentBusy ? copy.editor.comments.waitFirst : copy.editor.comments.sideTitle}
                class="flex items-center gap-1.5 h-7 rounded-md px-2 transition-colors hover:bg-accent disabled:opacity-40"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const title = docList.value.find((d) => d.id === doc)?.title ?? copy.editor.comments.document;
                  if (id) {
                    void createSideChat(id, { type: 'doc', label: title, quote: shownSel.quote });
                  }

                  window.getSelection()?.removeAllRanges();
                  setSel(null);
                }}
              >
                <MessageSquarePlus size={13} />
                {copy.editor.comments.sideChat}
              </button>
            </div>
          </div>
        ) : (
          <div
            ref={card}
            data-state={selPresence.state}
            data-side={side}
            onAnimationEnd={selPresence.onAnimationEnd}
            class="popover-motion pointer-events-auto w-80 rounded-lg border bg-popover p-2 shadow-popover"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div class="mb-1.5 line-clamp-2 border-l-2 border-primary/50 pl-2 text-[11px] text-muted-foreground">{shownSel.quote}</div>
            <textarea
              ref={draftField}
              rows={3}
              value={text}
              placeholder={copy.editor.comments.placeholder}
              class="w-full resize-none rounded-md border bg-background p-2 text-[13px] caret-primary outline-none transition-colors focus:border-foreground/30 dark:focus:border-highlight/25"
              onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  close();
                }

                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  void add();
                }
              }}
            />
            <div class="mt-1.5 flex items-center gap-1.5">
              <label class="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 text-[11px] text-muted-foreground">
                <Checkbox checked={ask} onChange={(e) => setAsk((e.target as HTMLInputElement).checked)} />
                <Sparkles size={11} class="shrink-0" />
                <span class="truncate">{copy.editor.comments.askRespond(personaName())}</span>
              </label>
              <Button variant="ghost" size="sm" onClick={close}>
                {copy.common.cancel}
              </Button>
              <Button size="sm" disabled={!text.trim()} onClick={() => void add()}>
                {copy.editor.comments.comment}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Slide-over list of threads. Click one to jump to and emphasise its passage. */
export function CommentsPanel({
  id,
  doc,
  root,
  onJump,
  empty = copy.editor.comments.selectHint
}: {
  id: string | null;
  doc: number | null;
  root?: RefObject<HTMLElement | null>;
  onJump?: (c: Comment) => void;
  empty?: string;
}) {
  const [showResolved, setShowResolved] = useState(false);
  const all = comments.value;
  const { threads, resolvedN, repliesByParent } = useMemo(() => {
    const replies = new Map<number, Comment[]>();
    const top: Comment[] = [];
    let resolved = 0;
    for (const c of all) {
      if (c.parentId === null) {
        if (c.resolved) {
          resolved++;
        }

        if (showResolved || !c.resolved) {
          top.push(c);
        }
      } else {
        const list = replies.get(c.parentId) ?? [];
        list.push(c);
        replies.set(c.parentId, list);
      }
    }

    return { threads: top, resolvedN: resolved, repliesByParent: replies };
  }, [all, showResolved]);
  const foundById = useMemo(() => {
    const map = new Map<number, boolean>();
    if (!root) {
      return map;
    }

    const el = root.current;
    for (const t of threads) {
      map.set(t.id, !!el && rangesFor(el, t.quote).length > 0);
    }

    return map;
  }, [threads, root?.current]);
  const reload = () => loadComments(id, doc);

  const jump = (c: Comment) => {
    focusedComment.value = c.id;
    if (onJump) {
      return onJump(c);
    }

    const el = root?.current;
    const r = el && rangesFor(el, c.quote)[0];
    (r?.startContainer.parentElement as HTMLElement | undefined)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const presence = useAnimatedPresence(commentsOpen.value);
  useEffect(() => {
    if (!commentsOpen.value) {
      return;
    }

    const key = (e: KeyboardEvent) => {
      // A reply being typed keeps the panel.
      if (e.key === 'Escape' && !(e.target as HTMLInputElement).value) {
        commentsOpen.value = false;
      }
    };

    document.addEventListener('keydown', key);

    return () => document.removeEventListener('keydown', key);
  }, [commentsOpen.value]);

  if (!presence.mounted) {
    return null;
  }

  return (
    <div
      data-state={presence.state}
      onAnimationEnd={presence.onAnimationEnd}
      class="side-panel absolute inset-y-0 right-0 z-[45] flex w-72 flex-col border-l bg-popover shadow-popover"
    >
      <div class="flex h-10 shrink-0 items-center justify-between border-b px-3">
        <span class="text-xs font-medium">{copy.editor.comments.title}</span>
        <Button variant="ghost" size="icon" onClick={() => (commentsOpen.value = false)}>
          <X size={14} />
        </Button>
      </div>
      <div class="scroll-y min-h-0 flex-1 space-y-2 p-2">
        {threads.length === 0 && <div class="px-2 py-6 text-center text-xs text-muted-foreground">{empty}</div>}
        {threads.map((t) => {
          const replies = repliesByParent.get(t.id) ?? [];
          const found = !root || (foundById.get(t.id) ?? false);

          return (
            <div
              key={t.id}
              class={cn('rounded-lg border bg-card p-2 transition-colors', focusedComment.value === t.id && 'border-primary/60', t.resolved && 'opacity-60')}
              onClick={() => jump(t)}
            >
              <div class={cn('mb-1.5 line-clamp-2 border-l-2 pl-2 text-[11px] text-muted-foreground', found ? 'border-warning' : 'border-border line-through')}>
                {t.quote}
              </div>
              {[t, ...replies].map((c) => (
                <div key={c.id} class="mb-1.5">
                  <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span
                      class={cn('flex items-center gap-1 font-medium', c.author !== 'user' && c.author === 'persona' ? 'text-primary' : 'text-foreground')}
                      style={c.author.startsWith('member:') ? { color: memberLook(c.author).color } : undefined}
                    >
                      {c.author === 'persona' && <Sparkles size={11} aria-hidden />}
                      {c.author.startsWith('member:') && (
                        <MemberAvatar
                          initials={memberLook(c.author).initials}
                          color={memberLook(c.author).color}
                          size={16}
                          avatar={memberLook(c.author).avatar}
                        />
                      )}
                      {actorName(c.author)}
                    </span>
                    <span>{when(c.createdAt)}</span>
                  </div>
                  <div class="select-text whitespace-pre-wrap text-[13px]">{c.body}</div>
                </div>
              ))}
              <Reply id={id} parent={t.id} onDone={reload} />
              <div class="mt-1 flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    await api.comments.resolve(id!, t.id, !t.resolved);

                    return reload();
                  }}
                >
                  {t.resolved ? (
                    <>
                      <Undo2 size={12} />
                      {copy.editor.comments.reopen}
                    </>
                  ) : (
                    <>
                      <Check size={12} />
                      {copy.editor.comments.resolve}
                    </>
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={async () => {
                    await api.comments.delete(id!, t.id);

                    return reload();
                  }}
                >
                  <Trash2 size={12} />
                </Button>
              </div>
            </div>
          );
        })}
        {resolvedN > 0 && (
          <button class="w-full py-1 text-center text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setShowResolved(!showResolved)}>
            {copy.editor.comments.resolvedToggle(showResolved ? copy.common.hide : copy.common.show, resolvedN)}
          </button>
        )}
      </div>
    </div>
  );
}

function Reply({ id, parent, onDone }: { id: string | null; parent: number; onDone: () => void }) {
  const [v, setV] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const go = async () => {
    if (!id || !v.trim()) {
      return;
    }

    await api.comments.reply(id, parent, v.trim());
    mentionMembersInComment(id, parent, v.trim());
    setV('');
    onDone();
  };

  return (
    <div class="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <Input
        ref={ref}
        value={v}
        placeholder={copy.editor.comments.reply}
        class="h-7 min-w-0 flex-1 bg-background px-2 text-xs"
        onInput={(e) => setV((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && void go()}
      />
      <Button variant="ghost" size="icon" disabled={!v.trim()} onClick={() => void go()}>
        <Send size={12} />
      </Button>
    </div>
  );
}
