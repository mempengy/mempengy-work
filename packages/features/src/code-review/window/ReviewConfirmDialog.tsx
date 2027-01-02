import { Lock } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Mark, ModelSelect, openPlugins, pluginSection } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { Modal } from '@mempengy/ui/components/ui/dialog';
import { Kbd } from '@mempengy/ui/components/ui/kbd';
import { Collapse } from '@mempengy/ui/components/ui/motion';
import { Textarea } from '@mempengy/ui/components/ui/textarea';
import type { LoadedReview } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { SkillPicker } from './SkillPicker';
import { availableSkills, loadReviewSkills, reviewConfig, updateReviewPreferences } from './state';

export interface ReviewConfirmDialogProps {
  open: boolean;
  review: LoadedReview;
  onClose: () => void;
  onConfirm: (options: { modelRef: string | null; skillIds: string[]; instructions: string }) => void;
}

function remoteNameOf(review: LoadedReview): string | null {
  if (review.session.source === 'git') {
    return null;
  }

  const server = review.session.hostId ? reviewConfig.value?.servers.find((entry) => entry.server.id === review.session.hostId)?.server : undefined;

  return server?.label ?? copy.sources.remote;
}

/** Asks what to review with before a Pengy review starts: the model, the skills, a note, and a reminder that nothing leaves the computer. */
export function ReviewConfirmDialog({ open, review, onClose, onConfirm }: ReviewConfirmDialogProps) {
  const config = reviewConfig.value;
  const [modelRef, setModelRef] = useState<string | null>(config?.reviewModel ?? null);
  const [selectedIds, setSelectedIds] = useState<string[]>(config?.reviewSkillIds ?? []);
  const [instructions, setInstructions] = useState('');
  const skills = availableSkills.value;

  useEffect(() => {
    if (!open) {
      return;
    }

    setModelRef(reviewConfig.value?.reviewModel ?? null);
    setSelectedIds(reviewConfig.value?.reviewSkillIds ?? []);
    void loadReviewSkills(review.session.repoPath);
  }, [open, review.session.repoPath]);

  const totals = useMemo(() => {
    const additions = review.files.reduce((sum, file) => sum + file.additions, 0);
    const deletions = review.files.reduce((sum, file) => sum + file.deletions, 0);
    const skillTokens = skills.filter((skill) => selectedIds.includes(skill.id)).reduce((sum, skill) => sum + skill.estimatedTokens, 0);

    return { additions, deletions, tokens: review.estimatedTokens + skillTokens };
  }, [review.files, review.estimatedTokens, skills, selectedIds]);

  const toggleSkill = (id: string) => setSelectedIds((previous) => (previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]));

  const handleConfirm = () => {
    void updateReviewPreferences({ reviewModel: modelRef, reviewSkillIds: selectedIds });
    onConfirm({ modelRef, skillIds: selectedIds, instructions: instructions.trim() });
  };

  const remoteName = remoteNameOf(review);

  const footer = (
    <>
      <Lock size={13} className="shrink-0 text-muted-foreground" />
      <span className="flex-1 text-xs text-muted-foreground">
        {remoteName ? copy.confirmReview.reassuranceRemote(remoteName) : copy.confirmReview.reassuranceLocal}
      </span>
      <Button variant="outline" onClick={onClose}>
        {copy.thread.cancel}
      </Button>
      <Button onClick={handleConfirm}>
        <Mark size={14} blink={false} />
        {copy.confirmReview.startReview}
        <Kbd className="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground">⌘↵</Kbd>
      </Button>
    </>
  );

  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()} title={copy.confirmReview.title} footer={footer} className="w-[520px]">
      <div
        className="space-y-5 text-[13px]"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            handleConfirm();
          }
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/35 px-3 py-2 text-[13px] tabular-nums text-muted-foreground">
          <span className="font-medium text-foreground">{review.session.title}</span>
          <span>·</span>
          <span>{copy.confirmReview.filesCount(review.files.length)}</span>
          <span>·</span>
          <span className="text-success">{`+${totals.additions}`}</span>
          <span className="text-danger">{`−${totals.deletions}`}</span>
          <span>·</span>
          <span>{copy.confirmReview.estimate((totals.tokens / 1000).toFixed(1))}</span>
        </div>

        <div className="space-y-1.5">
          <div className="font-medium text-muted-foreground">{copy.confirmReview.model}</div>
          <ModelSelect variant="field" value={modelRef} onChange={setModelRef} emptyLabel={copy.confirmReview.useAppDefault} />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center">
            <span className="flex-1 font-medium text-muted-foreground">
              {copy.confirmReview.skills} <span className="font-normal">{copy.confirmReview.optional}</span>
            </span>
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => {
                onClose();
                pluginSection.value = 'skills';
                openPlugins();
              }}
            >
              {copy.confirmReview.manageSkills}
            </button>
          </div>
          <SkillPicker skills={skills} selectedIds={selectedIds} onToggle={toggleSkill} />
          <Collapse open={selectedIds.length === 0}>
            <div className="pt-1 text-muted-foreground">{skills.length > 0 ? copy.confirmReview.noSkillsHint : copy.confirmReview.searchSkills(0)}</div>
          </Collapse>
        </div>

        <div className="space-y-1.5">
          <div className="font-medium text-muted-foreground">
            {copy.confirmReview.extraNoteLabel} <span className="font-normal">{copy.confirmReview.optional}</span>
          </div>
          <Textarea
            rows={2}
            value={instructions}
            onChange={(e) => setInstructions((e.target as HTMLTextAreaElement).value)}
            placeholder={copy.confirmReview.extraNotePlaceholder}
            className="resize-none text-xs"
          />
        </div>
      </div>
    </Modal>
  );
}
