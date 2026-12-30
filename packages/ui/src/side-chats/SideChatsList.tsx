import { MessageSquare, MessageSquarePlus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { removeThread, threads } from '@/state';
import { createSideChat, statusOf } from '@/agent';
import type { SideChatInfo } from '@mempengy/shared/ipc';
import { forgetTab, openTab, updateSideChatTitle } from '@/tabs';
import { Button } from '../components/ui/button';
import { api } from '@/api';
import { copy } from '@mempengy/themes/active';

export function SideChatsList({ parentId }: { parentId: string }) {
  const [items, setItems] = useState<SideChatInfo[]>([]);
  const busy = ['running', 'approval'].includes(statusOf(parentId));
  useEffect(() => {
    let live = true;
    void api.sideChats.list(parentId).then((rows) => {
      if (!live) {
        return;
      }

      setItems(rows);
      for (const { thread } of rows) {
        updateSideChatTitle(parentId, thread.id, thread.title);
      }
    });

    return () => {
      live = false;
    };
    // `threads.value` is a signal read, listed so renames and deletions are picked up.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [parentId, threads.value]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <div>
          <div className="text-sm font-medium">{copy.pane.tabs.sideChats}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{copy.sideChats.detail}</div>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void createSideChat(parentId, { type: 'general', label: copy.sideChats.new, quote: '' })}
        >
          <MessageSquarePlus size={13} />
          {copy.common.newInline}
        </Button>
      </div>
      <div className="scroll-y flex-1 p-3">
        {items.length === 0 ? (
          <div className="grid h-full place-items-center px-6 text-center">
            <div>
              <MessageSquarePlus size={20} className="mx-auto mb-2 text-muted-foreground" />
              <div className="text-sm font-medium">{copy.sideChats.none}</div>
              <div className="mt-1 max-w-56 text-xs text-muted-foreground">{copy.sideChats.noneDetail}</div>
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            {items.map((item) => (
              <SideChatRow key={item.thread.id} parentId={parentId} detail={item} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SideChatRow({ parentId, detail: { thread, source } }: { parentId: string; detail: SideChatInfo }) {
  return (
    <div className="group/side-chat flex items-stretch gap-1 rounded-lg border bg-card p-1 transition-colors hover:bg-accent">
      <button
        className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1.5 text-left"
        onClick={() => openTab(parentId, { kind: 'sideChat', id: thread.id, title: thread.title })}
      >
        <MessageSquare size={14} className="mt-0.5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{thread.title}</span>
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{copy.sideChats.from(source.label)}</span>
          {source.quote && <span className="mt-1 block line-clamp-2 text-xs text-muted-foreground">“{source.quote}”</span>}
        </span>
      </button>
      <Button
        size="icon"
        variant="ghost"
        aria-label={copy.sideChats.delete}
        title={copy.sideChats.delete}
        className="self-center opacity-0 transition-opacity group-hover/side-chat:opacity-100 focus-visible:opacity-100"
        onClick={(e) => {
          e.stopPropagation();
          void removeThread(thread.id).then(() => forgetTab(parentId, `sideChat:${thread.id}`));
        }}
      >
        <Trash2 size={13} />
      </Button>
    </div>
  );
}
