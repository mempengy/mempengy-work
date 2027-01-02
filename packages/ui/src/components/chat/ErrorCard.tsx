import { TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useEnter } from './enter';

export function ErrorCard({ id, message }: { id: number; message: string }) {
  return (
    <div className={cn(useEnter(id), 'flex items-start gap-2.5 rounded-lg border border-danger/35 bg-danger/5 p-3.5 shadow-card')}>
      <TriangleAlert size={15} className="mt-0.5 shrink-0 text-danger" />
      <span className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words text-[13px] [overflow-wrap:anywhere]">{message}</span>
    </div>
  );
}
