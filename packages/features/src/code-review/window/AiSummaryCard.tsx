import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { cn, personaName } from '@mempengy/feature-api/renderer';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mempengy/ui/components/ui/collapsible';
import type { PrivateNote, ReviewRun } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { CollapsibleMarkdown } from './CollapsibleMarkdown';
import { PengyMarkAvatar } from './PengyMarkAvatar';
import { liveProgress } from './state';

/** What the last Pengy review found, with a row per finding that jumps to it. Hidden while a review is running. */
export function AiSummaryCard({ run, findings, onSelectFinding }: { run: ReviewRun; findings: PrivateNote[]; onSelectFinding: (note: PrivateNote) => void }) {
  const [isOpen, setIsOpen] = useState(true);
  if (liveProgress.value !== null || run.status === 'running') {
    return null;
  }

  const bugCount = findings.filter((note) => note.severity === 'bug').length;

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen} className="overflow-clip rounded-xl border bg-card shadow-card">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <PengyMarkAvatar size="sm" />
        <span className="text-[13.5px] font-semibold">{copy.diff.aiSummary(personaName())}</span>
        {run.status === 'cancelled' && <Badge variant="muted">{copy.diff.runStopped}</Badge>}
        {run.status === 'error' && <Badge variant="danger">{copy.diff.runFailed}</Badge>}
        {findings.length > 0 && <Badge variant={bugCount > 0 ? 'danger' : 'warning'}>{copy.diff.findingCount(bugCount, findings.length - bugCount)}</Badge>}
        <span className="flex-1" />
        <Badge variant="muted" shape="pill">
          {copy.diff.privateToYou}
        </Badge>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={isOpen ? copy.diff.collapse : copy.diff.expand}>
            <ChevronDown size={14} className={cn('transition-transform duration-200 ease-[var(--ease)]', !isOpen && '-rotate-90')} />
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className="px-3 pb-3 pl-10">
          <CollapsibleMarkdown text={run.summary || copy.progress.noIssues(personaName())} collapsedHeight={160} />
        </div>
        {findings.map((note) => (
          <button
            key={note.id}
            type="button"
            onClick={() => onSelectFinding(note)}
            className="flex w-full items-center gap-2 border-t px-3 py-2 pl-10 text-left text-[13px] transition-colors hover:bg-accent/50"
          >
            <Badge variant={note.severity === 'bug' ? 'danger' : 'warning'}>{note.severity === 'bug' ? copy.thread.bug : copy.thread.idea}</Badge>
            <span className="min-w-0 flex-1 truncate font-medium">{note.shortTitle ?? note.body}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{`${note.filePath.split('/').pop()}:${note.line}`}</span>
          </button>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
