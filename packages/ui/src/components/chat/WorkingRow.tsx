import { Loader2 } from 'lucide-react';
import { copy } from '@mempengy/themes/active';
import { GroupLine } from './GroupLine';
import { ElapsedTime } from './ElapsedTime';

/** At work with nothing to open yet. Laid out like the line of an activity group, which takes its place once there is a step to show. */
export function WorkingRow({ label = copy.chat.status.working, peek, startedAt, from }: { label?: string; peek?: string; startedAt?: number; from?: number }) {
  return (
    <div className="activity-row enter flex items-center gap-2 px-1 py-1 text-muted-foreground">
      <span className="activity-icon shrink-0 opacity-70">
        <Loader2 size={14} className="animate-spin text-primary" />
      </span>
      <GroupLine label={label} peek={peek} />
      <ElapsedTime startedAt={startedAt} from={from} />
      {/* As wide as the arrow of a group, so the time does not move. */}
      <span className="w-3 shrink-0" />
    </div>
  );
}
