import { Lock } from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { ModelSelect, openPlugins, pluginSection } from '../../../src/feature-api/renderer';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Modal } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { LoadedReview } from '../common/types';
import { copy } from '../copy';
import { SkillPicker } from './SkillPicker';
import { availableSkills, loadReviewSkills, reviewConfig, updateReviewPreferences } from './state';

export interface ReviewConfirmDialogProps {
  open: boolean;
  review: LoadedReview;
  onClose: () => void;
  onConfirm: (options: { modelRef: string | null; skillIds: string[]; instructions: string }) => void;
}

function remoteNameOf(review: LoadedReview): string | null {
  if (review.session.source === 'github') {
    return copy.sources.github;
  }

  return review.session.source === 'gitlab' ? copy.sources.gitlab : null;
}

/** Asks what to review with before an AI review starts: the model, the skills, a note, and a reminder that nothing leaves the computer. */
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
  const description = [
    review.session.title,
    copy.confirmReview.filesCount(review.files.length),
    `+${totals.additions} −${totals.deletions}`,
    copy.confirmReview.estimate((totals.tokens / 1000).toFixed(1))
  ].join(' · ');

  const footer = (
    <>
      <Lock size={13} class="shrink-0 text-muted-foreground" />
      <span class="flex-1 text-xs text-muted-foreground">
        {remoteName ? copy.confirmReview.reassuranceRemote(remoteName) : copy.confirmReview.reassuranceLocal}
      </span>
      <Button variant="outline" onClick={onClose}>
        {copy.thread.cancel}
      </Button>
      <Button onClick={handleConfirm}>
        {copy.confirmReview.startReview}
        <Kbd class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground">⌘↵</Kbd>
      </Button>
    </>
  );

  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()} title={copy.confirmReview.title} description={description} footer={footer} class="w-[520px]">
      <div
        class="space-y-5 text-xs"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            handleConfirm();
          }
        }}
      >
        <div class="space-y-1.5">
          <div class="font-medium text-muted-foreground">{copy.confirmReview.model}</div>
          <ModelSelect variant="field" value={modelRef} onChange={setModelRef} emptyLabel={copy.confirmReview.useAppDefault} />
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center">
            <span class="flex-1 font-medium text-muted-foreground">
              {copy.confirmReview.skills} <span class="font-normal">{copy.confirmReview.optional}</span>
            </span>
            <button
              type="button"
              class="text-primary hover:underline"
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
          {selectedIds.length === 0 && (
            <div class="text-muted-foreground">{skills.length > 0 ? copy.confirmReview.noSkillsHint : copy.confirmReview.searchSkills(0)}</div>
          )}
        </div>

        <div class="space-y-1.5">
          <div class="font-medium text-muted-foreground">
            {copy.confirmReview.extraNoteLabel} <span class="font-normal">{copy.confirmReview.optional}</span>
          </div>
          <Textarea
            rows={2}
            value={instructions}
            onInput={(e) => setInstructions((e.target as HTMLTextAreaElement).value)}
            placeholder={copy.confirmReview.extraNotePlaceholder}
            class="resize-none text-xs"
          />
        </div>
      </div>
    </Modal>
  );
}
