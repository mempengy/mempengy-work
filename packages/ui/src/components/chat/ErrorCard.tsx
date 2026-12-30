import { TriangleAlert } from 'lucide-preact';
import { cn } from '@/lib/utils';
import { useEnter } from './enter';

export function ErrorCard({ id, message }: { id: number; message: string }) {
  return (
    <div class={cn(useEnter(id), 'flex items-start gap-2.5 rounded-lg border border-danger/35 bg-danger/5 p-3.5 shadow-card')}>
      <TriangleAlert size={15} class="mt-0.5 shrink-0 text-danger" />
      <span class="min-w-0 flex-1 select-text whitespace-pre-wrap break-words text-[13px] [overflow-wrap:anywhere]">{message}</span>
    </div>
  );
}
