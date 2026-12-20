import { TriangleAlert } from 'lucide-preact'
import { cn } from '@/lib/utils'
import { useEnter } from './enter'

export function ErrorCard({ id, message }: { id: number; message: string }) {
  return (
    <div class={cn(useEnter(id), 'flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/5 p-3')}>
      <TriangleAlert size={15} class="mt-0.5 shrink-0 text-danger" />
      <span class="select-text whitespace-pre-wrap text-[13px]">{message}</span>
    </div>
  )
}
