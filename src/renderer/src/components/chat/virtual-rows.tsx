import { useVirtualizer } from '@tanstack/react-virtual';
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type { Item } from '@/groups';
import { chatSlots } from '../../chat-slots';
import type { Block } from '../../../../shared/transcript';
import type { PreparedRow } from './block-rows';
import { REVEAL_ROW } from './reveal-row';

/** The rows of a long transcript, drawn only near the viewport. */

const ITEM_GAP = 12; // matches gap-3

/** A first guess at each kind's height, before the row is measured. Text and shown content are sized from what they hold. */
const ROW_HEIGHT: Record<Exclude<Block['kind'], 'text' | 'show'>, number> = {
  user: 64,
  tool: 36,
  thought: 36,
  model_change: 36,
  build_fallback: 36,
  wake: 36,
  compacted: 36,
  feature: 64,
  changes: 120,
  plan: 140,
  approval: 140,
  ask: 140,
  error: 140,
  chat_view: 220
};

const estimateRowHeight = (it: Item): number => {
  if (it.kind === 'group') {
    return 36;
  }

  if (it.b.kind === 'text') {
    return Math.min(480, Math.max(48, Math.ceil(it.b.text.length / 72) * 24));
  }

  if (it.b.kind === 'feature') {
    return chatSlots.transcript?.rowHeight?.(it.b) ?? ROW_HEIGHT.feature;
  }

  return it.b.kind === 'show' ? (it.b.shown.height ?? 360) : ROW_HEIGHT[it.b.kind];
};

/**
 * The heights rows had when a transcript was last drawn, by transcript and row key. A chat opened again starts from these, not
 * from guesses, so the scrollbar does not jump as rows above are measured. Only the latest few transcripts are kept.
 */
const measuredHeights = new Map<string, ReadonlyMap<unknown, number>>();
const MEASURED_TRANSCRIPTS = 20;

function keepHeights(transcriptKey: string, heights: ReadonlyMap<unknown, number>) {
  measuredHeights.delete(transcriptKey);
  measuredHeights.set(transcriptKey, new Map(heights));
  if (measuredHeights.size > MEASURED_TRANSCRIPTS) {
    measuredHeights.delete(measuredHeights.keys().next().value!);
  }
}

/** Draws only the rows near the viewport of `scrollRef`. */
export function VirtualRows({
  rows,
  scrollRef,
  renderRow,
  transcriptKey
}: {
  rows: PreparedRow[];
  scrollRef: RefObject<HTMLElement | null>;
  renderRow: (row: PreparedRow) => ComponentChildren;
  /** Which transcript this is, to keep its row heights for the next time it is drawn. */
  transcriptKey?: string;
}) {
  const heights = transcriptKey ? measuredHeights.get(transcriptKey) : undefined;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (i) => rows[i].key,
    estimateSize: (i) => heights?.get(rows[i].key) ?? estimateRowHeight(rows[i].it),
    gap: ITEM_GAP,
    overscan: 8
  });
  useEffect(() => {
    if (!transcriptKey) {
      return;
    }

    return () => keepHeights(transcriptKey, virtualizer.itemSizeCache);
  }, [transcriptKey, virtualizer]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = list.current;
    const reveal = (e: Event) => {
      const index = rows.findIndex((row) => row.it.kind === 'block' && row.it.b.id === (e as CustomEvent<number>).detail);
      if (index >= 0) {
        virtualizer.scrollToIndex(index, { align: 'center' });
      }
    };

    element?.addEventListener(REVEAL_ROW, reveal);

    return () => element?.removeEventListener(REVEAL_ROW, reveal);
  }, [rows, virtualizer]);

  return (
    <div ref={list} data-drawn-rows class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const row = rows[virtualRow.index];

        return (
          <div
            key={row.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            class="absolute inset-x-0 top-0 flex flex-col gap-3"
            style={{ transform: `translateY(${virtualRow.start}px)` }}
            data-side-chat-index={row.sideChatIndex}
            data-side-chat-label={row.sideChatLabel}
          >
            {renderRow(row)}
          </div>
        );
      })}
    </div>
  );
}
