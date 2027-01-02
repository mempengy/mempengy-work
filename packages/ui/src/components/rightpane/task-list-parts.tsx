import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** The name over one group of the task list, with what can be done to the whole group. */
export const TaskGroup = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <div className="pb-1">
    <div className="flex h-7 items-center justify-between pr-1.5 pl-3 text-[11px] text-muted-foreground">
      <span>{title}</span>
      {action}
    </div>
    {children}
  </div>
);

interface TaskListRowProps {
  icon: ReactNode;
  name: string;
  detail?: ReactNode;
  title?: string;
  isSelected?: boolean;
  onSelect: () => void;
}

/** One task in the list: full width and flat, tinted when it is the one shown. */
export const TaskListRow = ({ icon, name, detail, title, isSelected, onSelect }: TaskListRowProps) => (
  <button
    className={cn('flex h-7 w-full shrink-0 items-center gap-2 px-3 text-left transition-colors hover:bg-accent', isSelected && 'bg-accent')}
    aria-current={isSelected}
    title={title}
    onClick={onSelect}
  >
    {icon}
    <span className="min-w-0 flex-1 truncate">{name}</span>
    {detail}
  </button>
);
